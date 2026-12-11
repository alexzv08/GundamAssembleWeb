/**
 * mctsBot.ts — Fase 2 del sistema de IA (ver CLAUDE.md > "Sistema de IA").
 *
 * Mejora sobre heuristicBot.ts (Fase 1: búsqueda a 1 ply) añadiendo
 * profundidad real: en vez de puntuar cada candidato solo por el estado
 * inmediato tras aplicarlo, simula varias jugadas más por delante (de ambos
 * jugadores, con `fastPolicy.ts` haciendo de "jugador razonable" durante esa
 * simulación) y promedia el resultado sobre varias repeticiones — así el
 * bot ve las consecuencias de una jugada, no solo su efecto inmediato.
 *
 * Es un MCTS "ligero" (rollout-based), no un MCTS/UCT completo con árbol y
 * reutilización de nodos — eso queda para si esta fase demuestra que hace
 * falta más fuerza todavía. Diseño en dos etapas para que el coste no
 * explote (probar cada uno de los ~50-100 candidatos raíz con simulación
 * profunda sería demasiado lento):
 *
 *   1. Prefiltro barato: puntúa TODOS los candidatos raíz a 1 ply, igual que
 *      heuristicBot.ts (reutiliza su `buildCandidates`/`scoreCandidate`).
 *   2. Profundización: solo a los `TOP_K` candidatos con mejor puntuación de
 *      1 ply se les aplica `ROLLOUTS` simulaciones de `LOOKAHEAD_STEPS`
 *      acciones hacia adelante, evaluando el estado final de cada una.
 *
 * Limitación conocida (documentada, no arreglada aquí): la simulación ve el
 * `GameState` completo, incluida la mano real del rival — es aceptable
 * mientras el bot solo se pruebe headless bot-contra-bot (Fase 2), pero es
 * información que un jugador real no tendría. Antes de usar este bot contra
 * un humano (Fase 3) hay que determinizar la mano rival (ISMCTS de verdad:
 * muestrear una mano plausible en vez de mirar la real) para que no “haga
 * trampa”.
 */

import type { GameState, PlayerId, GameAction } from '../types'
import { applyAction } from '../game/actions'
import { checkGameOver, transitionToPhase2, resolveObjectiveControl } from '../game/victory'
import { getCurrentRound } from '../game/timeline'
import { drawCards } from '../game/effects'
import { evaluate, buildCandidates, buildResponseCandidates, scoreCandidate, type BotAction } from './heuristicBot'
import { fastPolicyAction } from './fastPolicy'

export type { BotAction }

const TOP_K = 10            // candidatos raíz que se profundizan tras el prefiltro
const ROLLOUTS = 3          // repeticiones por candidato profundizado (promedia el azar)
const LOOKAHEAD_STEPS = 12  // acciones simuladas hacia adelante por repetición

function rollD10s(count: number): number[] {
    return Array.from({ length: count }, () => Math.floor(Math.random() * 10) + 1)
}

// Aplica una acción y deja el estado listo para la siguiente decisión (misma
// contabilidad que el loop real: transición de fase + control de objetivos).
function step(state: GameState, action: GameAction, playerId: PlayerId, diceRolls?: number[]): GameState | null {
    const result = applyAction(state, action, playerId, diceRolls, Math.random)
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

// Simula `steps` acciones más hacia adelante usando fastPolicy para ambos
// jugadores, parando antes si la partida termina. Devuelve el estado final.
function rollout(state: GameState, steps: number): GameState {
    let s = state
    let actedThisTurn = false
    let actionsThisActivation = 0
    let prevActiveUnit = s.activeUnitId

    for (let i = 0; i < steps; i++) {
        if (checkGameOver(s).isOver) break

        if (s.activeUnitId !== prevActiveUnit) {
            actedThisTurn = false
            actionsThisActivation = 0
            prevActiveUnit = s.activeUnitId
        }

        const movingPlayer: PlayerId = s.pendingResponse !== null ? s.pendingResponse.forPlayerId : s.activePlayerId

        // Salvaguarda: si una activación se alarga demasiado (p.ej. fastPolicy
        // se queda sin nada sensato que hacer), forzar el cierre.
        if (actionsThisActivation >= 6 && s.pendingResponse === null && s.activeUnitId) {
            const forced: GameAction = s.hasUsedPrimaryAction
                ? { type: 'END_ACTIVATION', unitId: s.activeUnitId }
                : { type: 'ENERGIZE', unitId: s.activeUnitId }
            const next = step(s, forced, s.activePlayerId)
            if (next) { s = next; actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = s.activeUnitId }
            continue
        }

        const fast = fastPolicyAction(s, movingPlayer, actedThisTurn)
        if (!fast) {
            if (s.activeUnitId && s.pendingResponse === null) {
                const next = step(s, { type: 'END_ACTIVATION', unitId: s.activeUnitId }, s.activePlayerId)
                if (next) { s = next; actedThisTurn = false; actionsThisActivation = 0; prevActiveUnit = s.activeUnitId }
            }
            continue
        }

        const diceRolls = fast.needsDice ? rollD10s(20) : undefined
        const next = step(s, fast.action, movingPlayer, diceRolls)
        actionsThisActivation++
        if (!next) continue // candidato de fastPolicy ilegal (raro) — probar de nuevo en la siguiente iteración
        s = next

        if (['ATTACK', 'ATTACK_GARRISON', 'USE_ABILITY', 'PLAY_CARD', 'ADVANCE', 'RESCUE', 'ENERGIZE'].includes(fast.action.type)) actedThisTurn = true
        if (fast.action.type === 'END_ACTIVATION') { actedThisTurn = false; actionsThisActivation = 0 }
    }

    return s
}

function deepScore(state: GameState, playerId: PlayerId, action: GameAction, needsDice: boolean): number | null {
    let total = 0
    for (let i = 0; i < ROLLOUTS; i++) {
        const diceRolls = needsDice ? rollD10s(20) : undefined
        const afterAction = step(state, action, playerId, diceRolls)
        if (!afterAction) return null // ilegal — no depende del azar, no hace falta reintentar
        const final = rollout(afterAction, LOOKAHEAD_STEPS)
        total += evaluate(final, playerId)
    }
    return total / ROLLOUTS
}

const DICE_ACTION_TYPES = new Set(['ATTACK', 'ATTACK_GARRISON'])

/**
 * Igual forma que `heuristicBot.chooseAction` — intercambiable en
 * self-play.ts/verify-replay.ts/bot-tournament.ts.
 */
export function chooseAction(state: GameState, playerId: PlayerId, actedThisTurn: boolean): BotAction | null {
    let candidates: BotAction[]
    if (state.pendingResponse !== null) {
        if (state.pendingResponse.forPlayerId !== playerId) return null
        candidates = buildResponseCandidates(state, playerId)
    } else {
        if (state.activePlayerId !== playerId) return null
        candidates = buildCandidates(state, playerId, actedThisTurn)
    }
    if (candidates.length === 0) return null

    // Etapa 1: prefiltro barato a 1 ply (igual que heuristicBot).
    const quickScored = candidates
        .map(c => ({ candidate: c, score: scoreCandidate(state, playerId, c.action) }))
        .filter((x): x is { candidate: BotAction; score: number } => x.score !== null)
        .sort((a, b) => b.score - a.score)

    if (quickScored.length === 0) return null

    // Etapa 2: profundizar solo los TOP_K más prometedores.
    let best: BotAction | null = null
    let bestScore = -Infinity
    for (const { candidate } of quickScored.slice(0, TOP_K)) {
        const needsDice = DICE_ACTION_TYPES.has(candidate.action.type)
        const score = deepScore(state, playerId, candidate.action, needsDice)
        if (score === null) continue
        if (score > bestScore) { bestScore = score; best = candidate }
    }

    // Fallback: si por lo que sea ningún candidato profundizado sirvió (no
    // debería pasar, ya se filtraron por legalidad en la etapa 1), usar el
    // mejor del prefiltro.
    return best ?? quickScored[0].candidate
}
