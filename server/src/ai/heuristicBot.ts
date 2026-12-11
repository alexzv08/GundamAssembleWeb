/**
 * heuristicBot.ts — Fase 1 del sistema de IA (ver CLAUDE.md > "Sistema de IA").
 *
 * Bot de búsqueda a 1 ply: para la unidad/ventana activa, genera TODOS los
 * candidatos de acción plausibles, le pide al motor autoritativo
 * (`applyAction`) que los simule, y se queda con el que produzca el mejor
 * `evaluate()` del estado resultante. Las acciones con dados (ATTACK,
 * ATTACK_GARRISON) se promedian sobre varias simulaciones (`ROLLOUTS`) para
 * estimar su valor esperado en vez de fiarse de una sola tirada.
 *
 * Deliberadamente NO reimplementa ninguna regla de rango/LoS/energía/
 * cooldown: genera candidatos "optimistas" (más de los que en realidad son
 * legales) y deja que `applyAction` sea el único árbitro de legalidad — si
 * `result.success` es false, se descarta sin más. Esto es más lento que
 * filtrar candidatos a mano, pero es imposible que el bot sugiera una
 * jugada ilegal o que se desincronice de una regla que cambie en el motor.
 *
 * Alcance de la Fase 1 (no es la Fase 2): búsqueda a 1 ply, sin modelar la
 * respuesta del rival ni turnos futuros. Tampoco genera candidatos de
 * Carriers/Remote Weapon Systems — ningún contenido real los usa todavía
 * (ver auditoría de reglas del 2026-08-31 en el Changelog), así que no hay
 * nada que optimizar ahí por ahora.
 *
 * `chooseAction(state, playerId, actedThisTurn)` tiene la misma forma que
 * `botAction` de scripts/lib/simpleBot.ts a propósito: son intercambiables
 * en self-play.ts/verify-replay.ts para comparar fuerza de juego.
 */

import type { GameState, PlayerId, GameAction } from '../types'
import { applyAction } from '../game/actions'
import { resolveObjectiveControl } from '../game/victory'
import { getReachableHexes, hexKey, gridDistance } from '../game/hexGrid'

export interface BotAction {
    action: GameAction
    rolls?: number[]
    label: string
}

// ─── Evaluación de estado ──────────────────────────────────────────────────────
// Cuanto más alto, mejor para `playerId`. El VP real domina la puntuación
// (es literalmente la condición de victoria); el control de objetivos pesa
// menos porque es VP en potencia, no VP ya ganado (puede perderse antes de
// que llegue el fin de fase que lo convierte en puntos — ver victory.ts).
// HP y unidades vivas son un proxy de "cómo de bien va la partida" para
// desempatar entre candidatos que no cambian VP/objetivos todavía.

const VP_WEIGHT = 100
const OBJECTIVE_POTENTIAL_WEIGHT = 15
const HP_WEIGHT = 2
const ALIVE_UNIT_WEIGHT = 8
// Sin este término, ningún candidato de movimiento cambia VP/HP/objetivos
// mientras el enemigo esté fuera de rango — todos empatan y el bot elige
// básicamente al azar en vez de cerrar distancia. Es deliberadamente pequeño
// (cerrar 3 hexes ≈ +3) para que nunca compita con una jugada que sí cambia
// VP/HP reales, solo para desempatar movimientos hacia el combate.
const PROXIMITY_WEIGHT = 1

export function evaluate(state: GameState, playerId: PlayerId): number {
    const opp: PlayerId = playerId === 'player1' ? 'player2' : 'player1'
    let score = (state.players[playerId].vp - state.players[opp].vp) * VP_WEIGHT

    for (const hex of Object.values(state.board)) {
        const obj = hex.objectiveToken
        if (!obj) continue
        if (obj.controlledBy === playerId) score += obj.vpValue * OBJECTIVE_POTENTIAL_WEIGHT
        else if (obj.controlledBy === opp) score -= obj.vpValue * OBJECTIVE_POTENTIAL_WEIGHT
    }

    let myHp = 0, oppHp = 0, myAlive = 0, oppAlive = 0
    const myUnits: typeof state.units[string][] = []
    const enemyUnits: typeof state.units[string][] = []
    for (const u of Object.values(state.units)) {
        if (u.currentHp <= 0) continue
        if (u.playerId === playerId) { myHp += u.currentHp; myAlive++; myUnits.push(u) }
        else { oppHp += u.currentHp; oppAlive++; enemyUnits.push(u) }
    }
    score += (myHp - oppHp) * HP_WEIGHT
    score += (myAlive - oppAlive) * ALIVE_UNIT_WEIGHT

    if (enemyUnits.length > 0) {
        for (const u of myUnits) {
            if (!u.position) continue
            let minDist = Infinity
            for (const e of enemyUnits) {
                if (!e.position) continue
                const d = gridDistance(u.position, e.position)
                if (d < minDist) minDist = d
            }
            if (minDist !== Infinity) score -= minDist * PROXIMITY_WEIGHT
        }
    }

    return score
}

// ─── Simulación de candidatos ──────────────────────────────────────────────────

const ROLLOUTS = 4 // nº de simulaciones para promediar acciones con dados
const DICE_ACTION_TYPES = new Set(['ATTACK', 'ATTACK_GARRISON'])

function rollD10s(count: number): number[] {
    return Array.from({ length: count }, () => Math.floor(Math.random() * 10) + 1)
}

// null = candidato ilegal (applyAction lo rechazó) — se descarta sin más.
// La legalidad nunca depende de los dados, así que basta con un fallo para
// saber que todas las tiradas fallarían igual.
// Exportada: la reutiliza mctsBot.ts (Fase 2) como filtro rápido de 1 ply
// antes de profundizar solo en los candidatos más prometedores.
export function scoreCandidate(state: GameState, playerId: PlayerId, action: GameAction): number | null {
    const needsDice = DICE_ACTION_TYPES.has(action.type)
    let total = 0
    for (let i = 0; i < ROLLOUTS; i++) {
        const diceRolls = needsDice ? rollD10s(20) : undefined // 20: cota generosa, applyAttack recorta al total real
        const result = applyAction(state, action, playerId, diceRolls, Math.random)
        if (!result.success || !result.newState) return null
        // applyAction no recalcula el control de objetivos por sí solo (eso lo
        // hace el loop de juego real tras cada acción, vía resolveObjectiveControl)
        // — sin esto el bot no vería el beneficio de mover una unidad ENCIMA de
        // un objetivo, porque `controlledBy` seguiría reflejando el estado previo.
        const evaluated = resolveObjectiveControl(result.newState).newState
        total += evaluate(evaluated, playerId)
    }
    return total / ROLLOUTS
}

// ─── Generación de candidatos ───────────────────────────────────────────────────

function getLiveEnemies(state: GameState, playerId: PlayerId) {
    return Object.values(state.units).filter(
        u => u.playerId !== playerId && u.currentHp > 0 && u.position !== null
    )
}

// Exportada: mctsBot.ts (Fase 2) genera los mismos candidatos para el ply
// raíz — mismo repertorio de jugadas, solo cambia cuánto se profundiza.
export function buildCandidates(state: GameState, playerId: PlayerId, actedThisTurn: boolean): BotAction[] {
    const unitId = state.activeUnitId
    if (!unitId) return []
    const unit = state.units[unitId]
    if (!unit || unit.currentHp <= 0) return []

    const candidates: BotAction[] = []
    const enemies = getLiveEnemies(state, playerId)
    const hand = state.players[playerId].tactics.hand

    if (state.hasUsedPrimaryAction) {
        candidates.push({ action: { type: 'END_ACTIVATION', unitId }, label: 'END' })
        return candidates
    }

    // ── Movimiento (libre, no consume la acción primaria) ───────────────────
    if (!actedThisTurn && unit.position) {
        const obstacles = new Set<string>()
        for (const u of Object.values(state.units)) {
            if (u.id === unitId || !u.position || u.currentHp <= 0) continue
            if (u.playerId !== playerId) obstacles.add(hexKey(u.position))
        }
        for (const hex of Object.values(state.board)) {
            if (hex.garrisonToken && hex.garrisonToken.owner !== playerId) obstacles.add(hexKey(hex.coord))
        }
        // Cota superior generosa del rango de movimiento (3 base + upgrades
        // posibles) — applyAdvance es quien valida el rango real; esto solo
        // acota qué hexes vale la pena probar.
        const reachable = getReachableHexes(unit.position, state.board, obstacles, 5)
        for (const coord of reachable) {
            const hk = hexKey(coord)
            if (hk === hexKey(unit.position)) continue
            candidates.push({ action: { type: 'ADVANCE', unitId, to: coord }, label: `MOVE ${hk}` })
        }
    }

    // ── Acción primaria ──────────────────────────────────────────────────────
    candidates.push({ action: { type: 'ENERGIZE', unitId }, label: 'ENERGIZE' })

    if (unit.position) {
        for (let wi = 0; wi < unit.weapons.length; wi++) {
            for (const enemy of enemies) {
                candidates.push({
                    action: { type: 'ATTACK', unitId, weaponIndex: wi, targetId: enemy.id },
                    label: `ATK ${enemy.id} w${wi}`,
                })
            }
            for (const hex of Object.values(state.board)) {
                if (!hex.garrisonToken || hex.garrisonToken.owner === playerId) continue
                candidates.push({
                    action: { type: 'ATTACK_GARRISON', unitId, weaponIndex: wi, garrisonId: hex.garrisonToken.id },
                    label: `ATK_GARRISON ${hex.garrisonToken.id}`,
                })
            }
        }
        for (const hex of Object.values(state.board)) {
            if (!hex.garrisonToken || hex.garrisonToken.owner !== playerId) continue
            candidates.push({
                action: { type: 'RESCUE', unitId, garrisonId: hex.garrisonToken.id },
                label: `RESCUE ${hex.garrisonToken.id}`,
            })
        }
    }

    unit.abilities.forEach((ability, ai) => {
        if (ability.type !== 'CMD') return
        candidates.push({ action: { type: 'USE_ABILITY', unitId, abilityIndex: ai }, label: `ABILITY[${ai}]` })
        for (const enemy of enemies) {
            candidates.push({
                action: { type: 'USE_ABILITY', unitId, abilityIndex: ai, targetId: enemy.id },
                label: `ABILITY[${ai}]→${enemy.id}`,
            })
        }
    })

    for (const card of hand) {
        if (card.type !== 'command') continue
        candidates.push({ action: { type: 'PLAY_CARD', unitId, cardId: card.id }, label: `CMD ${card.id}` })
        for (const enemy of enemies) {
            candidates.push({
                action: { type: 'PLAY_CARD', unitId, cardId: card.id, targetId: enemy.id },
                label: `CMD ${card.id}→${enemy.id}`,
            })
        }
    }

    return candidates
}

export function buildResponseCandidates(state: GameState, playerId: PlayerId): BotAction[] {
    const pending = state.pendingResponse!
    const candidates: BotAction[] = [{ action: { type: 'PASS_RESPONSE' }, label: 'PASS_RSP' }]
    const hand = state.players[playerId].tactics.hand
    for (const card of hand) {
        if (card.type !== 'response') continue
        if ((card.effectData as any)?.trigger !== pending.trigger) continue
        candidates.push({ action: { type: 'PLAY_RESPONSE', cardId: card.id }, label: `RSP ${card.id}` })
    }
    return candidates
}

// ─── API pública ────────────────────────────────────────────────────────────────

/**
 * Elige la mejor acción disponible para `playerId` en el estado actual,
 * evaluando cada candidato legal con `evaluate()` (promediado sobre
 * `ROLLOUTS` simulaciones si la acción tira dados). Devuelve `null` si no le
 * toca actuar a `playerId` (ni turno activo ni ventana de respuesta suya) o
 * si no hay ningún candidato legal (no debería pasar — ENERGIZE siempre es
 * legal como acción primaria de reserva).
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

    let best: BotAction | null = null
    let bestScore = -Infinity
    for (const candidate of candidates) {
        const score = scoreCandidate(state, playerId, candidate.action)
        if (score === null) continue // ilegal
        if (score > bestScore) { bestScore = score; best = candidate }
    }
    return best
}
