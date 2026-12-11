/**
 * watch-game.ts
 *
 * Fase 5 del sistema de IA (ver CLAUDE.md): juega UNA partida headless entre
 * dos bots y vuelca el log de acciones legible (`GameState.log`, el mismo que
 * ve un jugador humano en `ActionLog.tsx`) — a diferencia de
 * `bot-tournament.ts` (que solo mide winrate agregado), esto es para leer
 * partida a partida si las decisiones del bot tienen sentido táctico real,
 * no solo si gana más.
 *
 * Uso:
 *   cd server
 *   npx tsx scripts/watch-game.ts [--a puct] [--b heuristic] [--modelA path] [--modelB path]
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
const BOT_A = args[args.indexOf('--a') + 1] || 'puct'
const BOT_B = args[args.indexOf('--b') + 1] || 'heuristic'
const MODEL_A = args.includes('--modelA') ? args[args.indexOf('--modelA') + 1] : null
const MODEL_B = args.includes('--modelB') ? args[args.indexOf('--modelB') + 1] : null
const MAX_ACTIONS = 800
const MAX_ACTIONS_PER_ACTIVATION = 8

interface UnitJSON { cardId: string; name?: string }
interface CardJSON { cardId: string }
const DATA_DIR = path.join(__dirname, '../data')
function loadJSON<T>(p: string): T { return JSON.parse(fs.readFileSync(p, 'utf-8')) as T }
const allUnits = loadJSON<{ cards: UnitJSON[] }>(path.join(DATA_DIR, 'units/unit_library.json')).cards
const allCards = loadJSON<{ cards: CardJSON[] }>(path.join(DATA_DIR, 'cards/card_library.json')).cards

const rng = createRng(Date.now())
const pickSquad = () => rng.shuffle(allUnits).slice(0, 3).map(u => u.cardId)
const pickDeck = () => rng.shuffle(allCards).slice(0, 9).map(c => c.cardId)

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
    throw new Error(`Bot desconocido: "${name}"`)
}

function rollDice(count: number): number[] {
    return Array.from({ length: Math.max(1, count) }, () => rng.randInt(1, 10))
}

function afterAction(s: GameState): GameState {
    const nextRound = getCurrentRound(s.timeline)
    if (s.phase === 'phase1' && nextRound !== null && nextRound > 10) {
        s = transitionToPhase2(s)
        s = drawCards(s, 'player1', 3)
        s = drawCards(s, 'player2', 3)
    }
    return resolveObjectiveControl(s).newState
}

async function main() {
    console.log(`\nPartida: PLAYER1="${BOT_A}" vs PLAYER2="${BOT_B}"\n`)
    const botFor: Record<PlayerId, BotFn> = {
        player1: await resolveBot(BOT_A, MODEL_A),
        player2: await resolveBot(BOT_B, MODEL_B),
    }

    const squad1 = pickSquad(), squad2 = pickSquad(), deck1 = pickDeck(), deck2 = pickDeck()
    console.log(`  Escuadra P1: ${squad1.join(', ')}`)
    console.log(`  Escuadra P2: ${squad2.join(', ')}\n`)

    let state: GameState = createServerGame('BotA', 'BotB', squad1, squad2, deck1, deck2)
    state.phase = 'phase1'

    let actions = 0, actedThisTurn = false, actionsThisActivation = 0
    let prevActiveUnit = state.activeUnitId
    let printedLogUpTo = 0

    function flushLog(s: GameState) {
        for (; printedLogUpTo < s.log.length; printedLogUpTo++) {
            const e = s.log[printedLogUpTo]
            const tag = e.playerId === 'player1' ? '[P1]' : '[P2]'
            console.log(`  R${e.round ?? '-'} ${tag} (${e.category}) ${e.message}`)
        }
    }

    while (actions < MAX_ACTIONS) {
        actions++
        if (state.activeUnitId !== prevActiveUnit) { actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId }

        if (actionsThisActivation >= MAX_ACTIONS_PER_ACTIVATION && state.pendingResponse === null && state.activeUnitId) {
            const forced: GameAction = state.hasUsedPrimaryAction
                ? { type: 'END_ACTIVATION', unitId: state.activeUnitId }
                : { type: 'ENERGIZE', unitId: state.activeUnitId }
            const r = applyAction(state, forced, state.activePlayerId)
            if (r.success && r.newState) { state = afterAction(r.newState); flushLog(state); actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId }
            const over = checkGameOver(state)
            if (over.isOver) break
            continue
        }

        const movingPlayer: PlayerId = state.pendingResponse !== null ? state.pendingResponse.forPlayerId : state.activePlayerId
        const bot = botFor[movingPlayer](state, movingPlayer, actedThisTurn)
        if (!bot) {
            if (state.activeUnitId && state.pendingResponse === null) {
                const r = applyAction(state, { type: 'END_ACTIVATION', unitId: state.activeUnitId }, state.activePlayerId)
                if (r.success && r.newState) { state = afterAction(r.newState); flushLog(state); actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId }
            }
            const over = checkGameOver(state)
            if (over.isOver) break
            continue
        }

        const needsDice = bot.action.type === 'ATTACK' || bot.action.type === 'ATTACK_GARRISON'
        const rolls = bot.rolls ?? (needsDice ? rollDice(20) : undefined)
        const result = applyAction(state, bot.action, movingPlayer, rolls)
        actionsThisActivation++
        if (!result.success) continue

        state = afterAction(result.newState!)
        flushLog(state)
        if (['ATTACK', 'ATTACK_GARRISON', 'USE_ABILITY', 'PLAY_CARD', 'ADVANCE', 'RESCUE', 'ENERGIZE'].includes(bot.action.type)) actedThisTurn = true
        if (bot.action.type === 'END_ACTIVATION') { actedThisTurn = false; actionsThisActivation = 0 }

        const over = checkGameOver(state)
        if (over.isOver) break
    }

    const over = checkGameOver(state)
    console.log('\n══════════════════════════════════════════')
    console.log(`  Ganador: ${over.winner ?? 'empate'} (${over.reason})`)
    console.log(`  VP final: P1(${BOT_A})=${over.newState.players.player1.vp} | P2(${BOT_B})=${over.newState.players.player2.vp}`)
    console.log(`  Acciones totales: ${actions}`)
    console.log('══════════════════════════════════════════\n')
}

main().catch(err => { console.error(err); process.exit(1) })
