/**
 * learnedBot.ts — Fase 5 del sistema de IA (ver CLAUDE.md > "Sistema de IA").
 *
 * Misma búsqueda que heuristicBot.ts (genera candidatos, le pide al motor
 * que los simule, descarta los ilegales) pero puntuando cada estado
 * resultante con la red de valor entrenada (`encodeState` + `model.predict`)
 * en vez de la fórmula manual `evaluate()`. Es la pieza que hace que el
 * criterio del bot sea APRENDIDO de datos de self-play, no escrito a mano.
 *
 * `makeLearnedChooseAction(modelDir)` es async porque cargar el modelo de
 * disco lo es — construye y devuelve la función `chooseAction` una sola vez
 * (el modelo se carga una vez, no en cada llamada).
 */

import * as tf from '@tensorflow/tfjs'
import type { GameState, PlayerId, GameAction } from '../types'
import { applyAction } from '../game/actions'
import { resolveObjectiveControl } from '../game/victory'
import { buildCandidates, buildResponseCandidates, type BotAction } from './heuristicBot'
import { encodeState } from './encode'
import { loadModelFromDisk } from './modelIO'

const ROLLOUTS = 4
const DICE_ACTION_TYPES = new Set(['ATTACK', 'ATTACK_GARRISON'])

function rollD10s(count: number): number[] {
    return Array.from({ length: count }, () => Math.floor(Math.random() * 10) + 1)
}

export type ChooseActionFn = (state: GameState, playerId: PlayerId, actedThisTurn: boolean) => BotAction | null

export async function makeLearnedChooseAction(modelDir: string): Promise<ChooseActionFn> {
    const model = await loadModelFromDisk(modelDir)

    // Predicción síncrona para un solo estado — tf.tidy libera los tensores
    // intermedios automáticamente (si no, cada llamada dejaría basura en la
    // GPU/heap de tfjs, y esto se llama muchísimas veces por decisión).
    function predict(state: GameState, playerId: PlayerId): number {
        return tf.tidy(() => {
            const features = encodeState(state, playerId)
            const input = tf.tensor2d([features])
            const output = model.predict(input) as tf.Tensor
            return output.dataSync()[0]
        })
    }

    function scoreCandidate(state: GameState, playerId: PlayerId, action: GameAction): number | null {
        const needsDice = DICE_ACTION_TYPES.has(action.type)
        let total = 0
        for (let i = 0; i < ROLLOUTS; i++) {
            const diceRolls = needsDice ? rollD10s(20) : undefined
            const result = applyAction(state, action, playerId, diceRolls, Math.random)
            if (!result.success || !result.newState) return null
            const evaluated = resolveObjectiveControl(result.newState).newState
            total += predict(evaluated, playerId)
        }
        return total / ROLLOUTS
    }

    return function chooseAction(state: GameState, playerId: PlayerId, actedThisTurn: boolean): BotAction | null {
        let candidates: BotAction[]
        if (state.pendingResponse !== null) {
            if (state.pendingResponse.forPlayerId !== playerId) return null
            candidates = buildResponseCandidates(state, playerId)
        } else {
            if (state.activePlayerId !== playerId) return null
            candidates = buildCandidates(state, playerId, actedThisTurn)
        }

        let best: BotAction | null = null
        let bestScore = -Infinity
        for (const candidate of candidates) {
            const score = scoreCandidate(state, playerId, candidate.action)
            if (score === null) continue
            if (score > bestScore) { bestScore = score; best = candidate }
        }
        return best
    }
}
