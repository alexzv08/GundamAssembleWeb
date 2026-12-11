/**
 * generate-training-data.ts
 *
 * Fase 5 del sistema de IA (ver CLAUDE.md): genera el dataset de
 * entrenamiento para la red de valor — partidas headless completas jugadas
 * por un bot (por defecto, el heurístico de la Fase 1) contra sí mismo,
 * grabando en cada decisión el estado codificado (`encodeState`) desde el
 * punto de vista de quien decide, y al terminar la partida etiquetando TODAS
 * las decisiones de esa partida con el resultado real (1 = ganó, 0 = perdió,
 * 0.5 = empate, siempre desde el punto de vista de quien decidió en ese
 * momento).
 *
 * Uso:
 *   cd server
 *   npx tsx scripts/generate-training-data.ts [--games 300] [--bot heuristic] [--model path] [--out ai-training/datasets/gen0.jsonl]
 *
 * --bot: "heuristic" (Fase 1, generation 0) | "mcts" | "puct" (Fase 5 paso 1,
 *        generation 1) | "simple" | "learned" (requiere --model, para
 *        generar datos de la siguiente generación jugando con la red ya
 *        entrenada de la generación anterior).
 */

import 'dotenv/config'
import * as fs from 'fs'
import * as path from 'path'
import { createServerGame } from '../src/game/createServerGame'
import { applyAction } from '../src/game/actions'
import { checkGameOver, transitionToPhase2, resolveObjectiveControl } from '../src/game/victory'
import { getCurrentRound } from '../src/game/timeline'
import { drawCards } from '../src/game/effects'
import { chooseAction as heuristicChooseAction } from '../src/ai/heuristicBot'
import { chooseAction as mctsChooseAction } from '../src/ai/mctsBot'
import { chooseAction as puctChooseAction } from '../src/ai/mctsPuct'
import { encodeState } from '../src/ai/encode'
import { createRng, botAction as simpleBotAction } from './lib/simpleBot'
import type { GameState, PlayerId, GameAction } from '../src/types'

const args = process.argv.slice(2)
function argVal(name: string, def: string): string {
    const i = args.indexOf(name)
    return i === -1 ? def : args[i + 1]
}
const NUM_GAMES = parseInt(argVal('--games', '300'))
const BOT_NAME = argVal('--bot', 'heuristic')
const MODEL_PATH = args.includes('--model') ? argVal('--model', '') : null
const OUT_PATH = path.join(__dirname, '..', argVal('--out', 'ai-training/datasets/gen0.jsonl'))
const MAX_ACTIONS = 800
const MAX_ACTIONS_PER_ACTIVATION = 8

interface UnitJSON { cardId: string }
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

async function resolveBot(name: string): Promise<BotFn> {
    if (name === 'simple') return (s, p, a) => simpleBotAction(s, p, a, rng) as BotAction | null
    if (name === 'heuristic') return (s, p, a) => heuristicChooseAction(s, p, a) as BotAction | null
    if (name === 'mcts') return (s, p, a) => mctsChooseAction(s, p, a) as BotAction | null
    if (name === 'puct') return (s, p, a) => puctChooseAction(s, p, a) as BotAction | null
    if (name === 'learned') {
        if (!MODEL_PATH) throw new Error('--bot learned necesita --model <ruta al modelo>')
        const { makeLearnedChooseAction } = await import('../src/ai/learnedBot')
        const fn = await makeLearnedChooseAction(MODEL_PATH)
        return (s, p, a) => fn(s, p, a) as BotAction | null
    }
    throw new Error(`Bot desconocido: "${name}"`)
}

function rollDice(count: number): number[] {
    return Array.from({ length: Math.max(1, count) }, () => rng.randInt(1, 10))
}

interface Sample { features: number[]; label: number }

function step(state: GameState, action: GameAction, playerId: PlayerId, diceRolls?: number[]): GameState | null {
    const result = applyAction(state, action, playerId, diceRolls)
    if (!result.success || !result.newState) return null
    let s = result.newState
    const nextRound = getCurrentRound(s.timeline)
    if (s.phase === 'phase1' && nextRound !== null && nextRound > 10) {
        s = transitionToPhase2(s)
        s = drawCards(s, 'player1', 3)
        s = drawCards(s, 'player2', 3)
    }
    return resolveObjectiveControl(s).newState
}

function playOneGame(bot: BotFn): { samples: Sample[]; winner: PlayerId | null; error?: string } {
    const rawSamples: { playerId: PlayerId; features: number[] }[] = []
    let state: GameState = createServerGame('A', 'B', pickSquad(), pickSquad(), pickDeck(), pickDeck())
    state.phase = 'phase1'

    let actions = 0
    let actedThisTurn = false
    let actionsThisActivation = 0
    let prevActiveUnit = state.activeUnitId

    while (actions < MAX_ACTIONS) {
        actions++
        const over = checkGameOver(state)
        if (over.isOver) return { samples: label(rawSamples, over.winner), winner: over.winner }

        if (state.activeUnitId !== prevActiveUnit) {
            actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId
        }

        if (actionsThisActivation >= MAX_ACTIONS_PER_ACTIVATION && state.pendingResponse === null && state.activeUnitId) {
            const forced: GameAction = state.hasUsedPrimaryAction
                ? { type: 'END_ACTIVATION', unitId: state.activeUnitId }
                : { type: 'ENERGIZE', unitId: state.activeUnitId }
            const next = step(state, forced, state.activePlayerId)
            if (next) { state = next; actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId }
            continue
        }

        const movingPlayer: PlayerId = state.pendingResponse !== null ? state.pendingResponse.forPlayerId : state.activePlayerId
        rawSamples.push({ playerId: movingPlayer, features: encodeState(state, movingPlayer) })

        const decision = bot(state, movingPlayer, actedThisTurn)
        if (!decision) {
            if (state.activeUnitId && state.pendingResponse === null) {
                const next = step(state, { type: 'END_ACTIVATION', unitId: state.activeUnitId }, state.activePlayerId)
                if (next) { state = next; actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = state.activeUnitId }
            }
            continue
        }

        const needsDice = decision.action.type === 'ATTACK' || decision.action.type === 'ATTACK_GARRISON'
        const rolls = decision.rolls ?? (needsDice ? rollDice(20) : undefined)
        const result = step(state, decision.action, movingPlayer, rolls)
        actionsThisActivation++
        if (!result) continue
        state = result

        if (['ATTACK', 'ATTACK_GARRISON', 'USE_ABILITY', 'PLAY_CARD', 'ADVANCE', 'RESCUE', 'ENERGIZE'].includes(decision.action.type)) actedThisTurn = true
        if (decision.action.type === 'END_ACTIVATION') { actedThisTurn = false; actionsThisActivation = 0 }
    }

    return { samples: [], winner: null, error: `timeout tras ${MAX_ACTIONS} acciones` }
}

function label(raw: { playerId: PlayerId; features: number[] }[], winner: PlayerId | null): Sample[] {
    return raw.map(({ playerId, features }) => ({
        features,
        label: winner === null ? 0.5 : winner === playerId ? 1 : 0,
    }))
}

async function main() {
    console.log(`\nGenerando dataset: ${NUM_GAMES} partidas | bot="${BOT_NAME}"${MODEL_PATH ? ` (modelo: ${MODEL_PATH})` : ''}`)
    const bot = await resolveBot(BOT_NAME)

    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true })
    const stream = fs.createWriteStream(OUT_PATH, { flags: 'w' })

    let totalSamples = 0, errors = 0, p1Wins = 0, p2Wins = 0, draws = 0
    const start = Date.now()

    for (let i = 0; i < NUM_GAMES; i++) {
        const result = playOneGame(bot)
        if (result.error) { errors++; continue }
        for (const sample of result.samples) stream.write(JSON.stringify(sample) + '\n')
        totalSamples += result.samples.length
        if (result.winner === 'player1') p1Wins++
        else if (result.winner === 'player2') p2Wins++
        else draws++

        if ((i + 1) % 10 === 0 || i === NUM_GAMES - 1) {
            const elapsed = ((Date.now() - start) / 1000).toFixed(0)
            process.stdout.write(`\r  Progreso: ${i + 1}/${NUM_GAMES} | muestras: ${totalSamples} | errores: ${errors} | ${elapsed}s   `)
        }
    }

    stream.end()
    console.log('\n\n══════════════════════════════════════════')
    console.log(`  Dataset guardado en: ${OUT_PATH}`)
    console.log(`  Partidas válidas: ${NUM_GAMES - errors} (${errors} con error/timeout)`)
    console.log(`  Muestras totales: ${totalSamples}`)
    console.log(`  P1 ${p1Wins} | P2 ${p2Wins} | Empates ${draws}`)
    console.log('══════════════════════════════════════════\n')
}

main()
