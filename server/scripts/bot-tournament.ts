/**
 * bot-tournament.ts
 *
 * Fase 1 del sistema de IA (ver CLAUDE.md): enfrenta dos bots headless (sin
 * sockets) durante N partidas y compara winrate/VP medio — la forma más
 * directa de comprobar que el bot heurístico (`src/ai/heuristicBot.ts`)
 * juega mejor que el bot de cobertura aleatorio (`scripts/lib/simpleBot.ts`),
 * no solo que "no crashea" (eso ya lo cubre self-play.ts).
 *
 * Uso:
 *   cd server
 *   npx tsx scripts/bot-tournament.ts [--games 100] [--swap] [--a heuristic] [--b simple]
 *
 * --swap alterna qué bot juega de player1/player2 cada partida, para que el
 * resultado no dependa de una posible ventaja de jugar primero.
 * --a / --b eligen los bots a enfrentar: "simple" (cobertura aleatoria,
 * default para --b), "heuristic" (Fase 1, default para --a) o "mcts" (Fase 2).
 */

import 'dotenv/config'
import * as fs from 'fs'
import * as path from 'path'
import { createServerGame } from '../src/game/createServerGame'
import { applyAction } from '../src/game/actions'
import { checkGameOver, transitionToPhase2, resolveObjectiveControl } from '../src/game/victory'
import { getCurrentRound } from '../src/game/timeline'
import { drawCards } from '../src/game/effects'
import { createRng, botAction as simpleBotAction } from './lib/simpleBot'
import { chooseAction as heuristicChooseAction } from '../src/ai/heuristicBot'
import { chooseAction as mctsChooseAction } from '../src/ai/mctsBot'
import { chooseAction as puctChooseAction } from '../src/ai/mctsPuct'
import type { GameState, PlayerId, GameAction } from '../src/types'

const args = process.argv.slice(2)
const NUM_GAMES = parseInt(args[args.indexOf('--games') + 1]) || 100
const SWAP = args.includes('--swap')
const BOT_A = args[args.indexOf('--a') + 1] || 'heuristic'
const BOT_B = args[args.indexOf('--b') + 1] || 'simple'
const MODEL_A = args.includes('--modelA') ? args[args.indexOf('--modelA') + 1] : null
const MODEL_B = args.includes('--modelB') ? args[args.indexOf('--modelB') + 1] : null
const MAX_ACTIONS = 800
const MAX_ACTIONS_PER_ACTIVATION = 8

// ─── Datos + selección de escuadra/mazo (mismo criterio que self-play.ts) ──────

interface UnitJSON { cardId: string }
interface CardJSON { cardId: string }
const DATA_DIR = path.join(__dirname, '../data')
function loadJSON<T>(p: string): T { return JSON.parse(fs.readFileSync(p, 'utf-8')) as T }
const allUnits = loadJSON<{ cards: UnitJSON[] }>(path.join(DATA_DIR, 'units/unit_library.json')).cards
const allCards = loadJSON<{ cards: CardJSON[] }>(path.join(DATA_DIR, 'cards/card_library.json')).cards

const rng = createRng(Date.now())
const pickSquad = () => rng.shuffle(allUnits).slice(0, 3).map(u => u.cardId)
const pickDeck = () => rng.shuffle(allCards).slice(0, 9).map(c => c.cardId)

// ─── Adaptador de bots: ambos exponen (state, playerId, actedThisTurn) ─────────

interface BotAction { action: GameAction; rolls?: number[]; label: string }
type BotFn = (state: GameState, playerId: PlayerId, actedThisTurn: boolean) => BotAction | null

async function resolveBot(name: string, modelDir: string | null): Promise<BotFn> {
    if (name === 'simple') return (s, p, a) => simpleBotAction(s, p, a, rng) as BotAction | null
    if (name === 'heuristic') return (s, p, a) => heuristicChooseAction(s, p, a) as BotAction | null
    if (name === 'mcts') return (s, p, a) => mctsChooseAction(s, p, a) as BotAction | null
    if (name === 'puct') return (s, p, a) => puctChooseAction(s, p, a) as BotAction | null
    if (name === 'learned') {
        if (!modelDir) throw new Error('--a/--b learned necesita --modelA/--modelB <ruta al modelo>')
        const { makeLearnedChooseAction } = await import('../src/ai/learnedBot')
        const fn = await makeLearnedChooseAction(modelDir)
        return (s, p, a) => fn(s, p, a) as BotAction | null
    }
    throw new Error(`Bot desconocido: "${name}" (usa simple | heuristic | mcts | puct | learned)`)
}

function rollDice(count: number): number[] {
    return Array.from({ length: Math.max(1, count) }, () => rng.randInt(1, 10))
}

// ─── Una partida ────────────────────────────────────────────────────────────────

interface GameResult {
    winner: PlayerId | null
    reason: string
    turns: number
    vp1: number
    vp2: number
    error?: string
}

function runGame(botFor: Record<PlayerId, BotFn>, squad1: string[], squad2: string[], deck1: string[], deck2: string[]): GameResult {
    let state: GameState = createServerGame('BotA', 'BotB', squad1, squad2, deck1, deck2)
    state.phase = 'phase1'

    let actions = 0
    let actedThisTurn = false
    let actionsThisActivation = 0
    let prevActiveUnit = state.activeUnitId

    function afterAction(s: GameState): GameState {
        const nextRound = getCurrentRound(s.timeline)
        if (s.phase === 'phase1' && nextRound !== null && nextRound > 10) {
            s = transitionToPhase2(s)
            s = drawCards(s, 'player1', 3)
            s = drawCards(s, 'player2', 3)
        }
        return resolveObjectiveControl(s).newState
    }

    while (actions < MAX_ACTIONS) {
        actions++

        if (state.activeUnitId !== prevActiveUnit) {
            actedThisTurn = false
            actionsThisActivation = 0
            prevActiveUnit = state.activeUnitId
        }

        if (actionsThisActivation >= MAX_ACTIONS_PER_ACTIVATION && state.pendingResponse === null && state.activeUnitId) {
            const forced: GameAction = state.hasUsedPrimaryAction
                ? { type: 'END_ACTIVATION', unitId: state.activeUnitId }
                : { type: 'ENERGIZE', unitId: state.activeUnitId }
            const r = applyAction(state, forced, state.activePlayerId)
            if (r.success && r.newState) {
                state = afterAction(r.newState)
                actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId
                const over = checkGameOver(state)
                if (over.isOver) return { winner: over.winner, reason: over.reason, turns: actions, vp1: over.newState.players.player1.vp, vp2: over.newState.players.player2.vp }
            }
            continue
        }

        const movingPlayer: PlayerId = state.pendingResponse !== null ? state.pendingResponse.forPlayerId : state.activePlayerId
        const bot = botFor[movingPlayer](state, movingPlayer, actedThisTurn)
        if (!bot) {
            if (state.activeUnitId && state.pendingResponse === null) {
                const r = applyAction(state, { type: 'END_ACTIVATION', unitId: state.activeUnitId }, state.activePlayerId)
                if (r.success && r.newState) { state = afterAction(r.newState); actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId }
            }
            const over = checkGameOver(state)
            if (over.isOver) return { winner: over.winner, reason: over.reason, turns: actions, vp1: over.newState.players.player1.vp, vp2: over.newState.players.player2.vp }
            continue
        }

        const needsDice = bot.action.type === 'ATTACK' || bot.action.type === 'ATTACK_GARRISON'
        const rolls = bot.rolls ?? (needsDice ? rollDice(20) : undefined)

        let result
        try {
            result = applyAction(state, bot.action, movingPlayer, rolls)
        } catch (err) {
            return { winner: null, reason: 'crash', turns: actions, vp1: state.players.player1.vp, vp2: state.players.player2.vp, error: String(err) }
        }

        actionsThisActivation++
        if (!result.success) {
            if (!['END_ACTIVATION', 'PASS_RESPONSE', 'PLAY_RESPONSE'].includes(bot.action.type)) actedThisTurn = true
            if (bot.action.type === 'PASS_RESPONSE' || bot.action.type === 'PLAY_RESPONSE') {
                return { winner: null, reason: 'response_error', turns: actions, vp1: state.players.player1.vp, vp2: state.players.player2.vp, error: result.error }
            }
            continue
        }

        state = afterAction(result.newState!)
        if (['ATTACK', 'ATTACK_GARRISON', 'USE_ABILITY', 'PLAY_CARD', 'ADVANCE', 'RESCUE', 'ENERGIZE'].includes(bot.action.type)) actedThisTurn = true
        if (bot.action.type === 'END_ACTIVATION') { actedThisTurn = false; actionsThisActivation = 0 }

        const over = checkGameOver(state)
        if (over.isOver) return { winner: over.winner, reason: over.reason, turns: actions, vp1: over.newState.players.player1.vp, vp2: over.newState.players.player2.vp }
    }

    return { winner: null, reason: 'timeout', turns: actions, vp1: state.players.player1.vp, vp2: state.players.player2.vp, error: `sin terminar tras ${MAX_ACTIONS} acciones` }
}

// ─── Main ───────────────────────────────────────────────────────────────────────

async function main() {
    console.log(`\nTorneo: ${NUM_GAMES} partidas | ${BOT_A.toUpperCase()} vs ${BOT_B.toUpperCase()}${SWAP ? ' (posiciones alternadas)' : ''}\n`)
    const BOT_A_FN = await resolveBot(BOT_A, MODEL_A)
    const BOT_B_FN = await resolveBot(BOT_B, MODEL_B)

    let aWins = 0, bWins = 0, draws = 0, errors = 0
    let aVpTotal = 0, bVpTotal = 0

    for (let i = 0; i < NUM_GAMES; i++) {
        const aIsP1 = !SWAP || i % 2 === 0
        const botFor: Record<PlayerId, BotFn> = aIsP1
            ? { player1: BOT_A_FN, player2: BOT_B_FN }
            : { player1: BOT_B_FN, player2: BOT_A_FN }

        const result = runGame(botFor, pickSquad(), pickSquad(), pickDeck(), pickDeck())

        if (result.error) {
            errors++
            console.log(`  [partida ${i + 1}] ERROR (${result.reason}): ${result.error}`)
            continue
        }

        const aVp = aIsP1 ? result.vp1 : result.vp2
        const bVp = aIsP1 ? result.vp2 : result.vp1
        aVpTotal += aVp
        bVpTotal += bVp

        const aWon = (aIsP1 && result.winner === 'player1') || (!aIsP1 && result.winner === 'player2')
        const bWon = (aIsP1 && result.winner === 'player2') || (!aIsP1 && result.winner === 'player1')
        if (aWon) aWins++
        else if (bWon) bWins++
        else draws++

        if ((i + 1) % 10 === 0 || i === NUM_GAMES - 1) {
            process.stdout.write(`\r  Progreso: ${i + 1}/${NUM_GAMES} | errores: ${errors}   `)
        }
    }

    const total = NUM_GAMES - errors
    console.log('\n\n══════════════════════════════════════════')
    console.log('  RESULTADOS DEL TORNEO')
    console.log('══════════════════════════════════════════')
    console.log(`  Partidas válidas: ${total} (${errors} con error)`)
    console.log(`  ${BOT_A.toUpperCase()} ganó: ${aWins} (${pct(aWins, total)})`)
    console.log(`  ${BOT_B.toUpperCase()} ganó: ${bWins} (${pct(bWins, total)})`)
    console.log(`  Empates:          ${draws} (${pct(draws, total)})`)
    console.log(`  VP medio ${BOT_A.toUpperCase()}: ${(aVpTotal / total).toFixed(1)}`)
    console.log(`  VP medio ${BOT_B.toUpperCase()}: ${(bVpTotal / total).toFixed(1)}`)
    console.log('══════════════════════════════════════════\n')

    if (errors > 0) process.exit(1)
}

function pct(n: number, total: number): string {
    return total === 0 ? '0%' : `${((n / total) * 100).toFixed(1)}%`
}

main().catch(err => { console.error(err); process.exit(1) })
