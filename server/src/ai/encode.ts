/**
 * encode.ts — Fase 5 del sistema de IA (ver CLAUDE.md > "Sistema de IA").
 *
 * Convierte un `GameState` en un vector numérico de tamaño fijo, siempre
 * desde el punto de vista de `playerId` ("yo" vs "el rival", nunca
 * "player1"/"player2" tal cual) — así la red generaliza sin importar de qué
 * lado juegue. Es la entrada de la red de valor entrenada en
 * `scripts/train-value-network.ts` y usada por `learnedBot.ts`.
 *
 * Deliberadamente NO incluye el CONTENIDO de la mano del rival (solo su
 * tamaño, que es información pública) — aunque el `GameState` que genera el
 * self-play sí tiene ambas manos completas, codificar el contenido real de
 * la mano rival sería enseñarle a la red a "hacer trampa" con información
 * que un jugador real nunca vería, y ese hábito hay que evitarlo desde el
 * primer generation, no arreglarlo después.
 *
 * UNITS_PER_SIDE=3 asume escuadras de 3 unidades (`SQUAD_SIZE` en
 * self-play.ts/bot-tournament.ts) — si ese número cambia algún día, hay que
 * cambiarlo aquí también y reentrenar (el tamaño del vector cambia).
 */

import type { GameState, PlayerId, Unit } from '../types'
import { gridDistance } from '../game/hexGrid'

const UNITS_PER_SIDE = 3
const FEATURES_PER_UNIT = 8
const GLOBAL_FEATURES = 14
export const FEATURE_SIZE = FEATURES_PER_UNIT * UNITS_PER_SIDE * 2 + GLOBAL_FEATURES

function encodeUnit(unit: Unit | undefined, nearestEnemyDist: number | null): number[] {
    if (!unit) return new Array(FEATURES_PER_UNIT).fill(0)
    const alive = unit.currentHp > 0 ? 1 : 0
    const spawned = unit.position !== null ? 1 : 0
    return [
        alive,
        spawned,
        unit.maxHp > 0 ? unit.currentHp / unit.maxHp : 0,
        Math.min(1, unit.energy / 5),
        Math.min(1, unit.vp / 6),
        Math.min(1, unit.upgrades.length / 4),
        Math.min(1, unit.statusEffects.length / 3),
        nearestEnemyDist !== null ? Math.min(1, nearestEnemyDist / 20) : 0,
    ]
}

function nearestEnemyDistance(unit: Unit, enemies: Unit[]): number | null {
    if (!unit.position) return null
    let best: number | null = null
    for (const e of enemies) {
        if (!e.position || e.currentHp <= 0) continue
        const d = gridDistance(unit.position, e.position)
        if (best === null || d < best) best = d
    }
    return best
}

export function encodeState(state: GameState, playerId: PlayerId): number[] {
    const opp: PlayerId = playerId === 'player1' ? 'player2' : 'player1'

    const mine = Object.values(state.units)
        .filter(u => u.playerId === playerId)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, UNITS_PER_SIDE)
    const theirs = Object.values(state.units)
        .filter(u => u.playerId === opp)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, UNITS_PER_SIDE)

    const features: number[] = []
    for (let i = 0; i < UNITS_PER_SIDE; i++) {
        const u = mine[i]
        features.push(...encodeUnit(u, u ? nearestEnemyDistance(u, theirs) : null))
    }
    for (let i = 0; i < UNITS_PER_SIDE; i++) {
        const u = theirs[i]
        features.push(...encodeUnit(u, u ? nearestEnemyDistance(u, mine) : null))
    }

    const myVp = state.players[playerId].vp
    const oppVp = state.players[opp].vp

    let myObjPotential = 0, oppObjPotential = 0, uncontrolledObjPotential = 0
    let myGarrisons = 0, oppGarrisons = 0
    for (const hex of Object.values(state.board)) {
        if (hex.objectiveToken) {
            const v = hex.objectiveToken.vpValue
            if (hex.objectiveToken.controlledBy === playerId) myObjPotential += v
            else if (hex.objectiveToken.controlledBy === opp) oppObjPotential += v
            else uncontrolledObjPotential += v
        }
        if (hex.garrisonToken) {
            if (hex.garrisonToken.owner === playerId) myGarrisons++
            else oppGarrisons++
        }
    }

    features.push(
        Math.max(-1, Math.min(1, (myVp - oppVp) / 20)),
        Math.min(1, myVp / 20),
        Math.min(1, oppVp / 20),
        Math.min(1, (state.roundNumber ?? 0) / 20),
        state.phase === 'phase1' ? 1 : 0,
        state.phase === 'phase2' ? 1 : 0,
        Math.min(1, myObjPotential / 12),
        Math.min(1, oppObjPotential / 12),
        Math.min(1, uncontrolledObjPotential / 12),
        Math.min(1, myGarrisons / 7),
        Math.min(1, oppGarrisons / 7),
        Math.min(1, state.players[playerId].tactics.hand.length / 9),
        Math.min(1, state.players[opp].tactics.hand.length / 9), // solo tamaño — nunca el contenido de la mano rival
        state.hasUsedPrimaryAction ? 1 : 0,
    )

    return features
}
