/**
 * fastPolicy.ts
 *
 * Política barata usada SOLO como modelo de "qué haría un jugador razonable"
 * durante las simulaciones hacia adelante de `mctsBot.ts` (Fase 2) — nunca
 * como bot jugable por sí sola. A diferencia de `heuristicBot.ts` (que evalúa
 * cada candidato simulándolo), esta solo mira el estado actual y decide con
 * una lista de prioridades fija: atacar si hay un enemigo en rango+LoS,
 * rescatar/atacar una garrison adyacente, moverse hacia el enemigo vivo más
 * cercano, o energizar/terminar. No usa cartas ni habilidades (no hace falta
 * que la simulación sea exhaustiva, solo rápida y no-terrible) — con
 * `LOOKAHEAD_STEPS × ROLLOUTS` llamadas por candidato raíz en mctsBot.ts, el
 * coste de esta función se multiplica mucho y tiene que ser barata.
 *
 * Vive en `server/src/ai/` (no en scripts/lib/simpleBot.ts) a propósito: el
 * código bajo `src/` es el que se compila a `dist/` y se despliega — algo
 * que sí se ejecuta en producción (esta política, dentro de mctsBot.ts) no
 * puede depender de scripts/, que ni se compila ni se despliega.
 */

import type { GameState, PlayerId, GameAction } from '../types'
import { getReachableHexes, checkLineOfSight, gridDistance, hexKey, getNeighbors } from '../game/hexGrid'

export interface FastAction {
    action: GameAction
    needsDice: boolean
}

function getLiveEnemies(state: GameState, playerId: PlayerId) {
    return Object.values(state.units).filter(
        u => u.playerId !== playerId && u.currentHp > 0 && u.position !== null
    )
}

export function fastPolicyAction(state: GameState, playerId: PlayerId, actedThisTurn: boolean): FastAction | null {
    if (state.pendingResponse !== null) {
        if (state.pendingResponse.forPlayerId !== playerId) return null
        return { action: { type: 'PASS_RESPONSE' }, needsDice: false }
    }

    if (state.activePlayerId !== playerId) return null
    const unitId = state.activeUnitId
    if (!unitId) return null
    const unit = state.units[unitId]
    if (!unit || unit.currentHp <= 0) return null

    const enemies = getLiveEnemies(state, playerId)

    if (!state.hasUsedPrimaryAction && unit.position) {
        // Atacar al primer enemigo en rango + LoS
        for (let wi = 0; wi < unit.weapons.length; wi++) {
            const weapon = unit.weapons[wi]
            for (const enemy of enemies) {
                if (!enemy.position) continue
                if (gridDistance(unit.position, enemy.position) > weapon.range) continue
                const otherEnemyPos = new Set(
                    enemies.filter(e => e.id !== enemy.id && e.position).map(e => hexKey(e.position!))
                )
                const los = checkLineOfSight(unit.position, enemy.position, state.board, playerId, otherEnemyPos)
                if (los.clear) return { action: { type: 'ATTACK', unitId, weaponIndex: wi, targetId: enemy.id }, needsDice: true }
            }
        }
        // Garrison enemiga adyacente
        for (const nb of getNeighbors(unit.position)) {
            const nbHex = state.board[hexKey(nb)]
            if (nbHex?.garrisonToken && nbHex.garrisonToken.owner !== playerId) {
                return { action: { type: 'ATTACK_GARRISON', unitId, weaponIndex: 0, garrisonId: nbHex.garrisonToken.id }, needsDice: true }
            }
        }
        // Garrison aliada adyacente
        for (const nb of getNeighbors(unit.position)) {
            const nbHex = state.board[hexKey(nb)]
            if (nbHex?.garrisonToken && nbHex.garrisonToken.owner === playerId) {
                return { action: { type: 'RESCUE', unitId, garrisonId: nbHex.garrisonToken.id }, needsDice: false }
            }
        }
    }

    // Moverse hacia el enemigo más cercano (solo si no se ha movido ya este turno)
    if (!actedThisTurn && unit.position && enemies.length > 0) {
        const obstacles = new Set<string>()
        for (const u of Object.values(state.units)) {
            if (u.id === unitId || !u.position || u.currentHp <= 0) continue
            if (u.playerId !== playerId) obstacles.add(hexKey(u.position))
        }
        for (const hex of Object.values(state.board)) {
            if (hex.garrisonToken && hex.garrisonToken.owner !== playerId) obstacles.add(hexKey(hex.coord))
        }
        const reachable = getReachableHexes(unit.position, state.board, obstacles, 5)
        let bestHex: string | null = null
        let bestDist = Infinity
        for (const coord of reachable) {
            const hk = hexKey(coord)
            if (state.board[hk]?.occupiedBy && state.board[hk]?.occupiedBy !== unitId) continue
            for (const enemy of enemies) {
                if (!enemy.position) continue
                const d = gridDistance(coord, enemy.position)
                if (d < bestDist) { bestDist = d; bestHex = hk }
            }
        }
        if (bestHex && bestHex !== hexKey(unit.position)) {
            return { action: { type: 'ADVANCE', unitId, to: state.board[bestHex].coord }, needsDice: false }
        }
    }

    if (!state.hasUsedPrimaryAction) return { action: { type: 'ENERGIZE', unitId }, needsDice: false }
    return { action: { type: 'END_ACTIVATION', unitId }, needsDice: false }
}
