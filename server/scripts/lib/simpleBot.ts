/**
 * simpleBot.ts
 *
 * Bot simple compartido entre self-play.ts y verify-replay.ts: estrategia
 * básica (atacar > jugar carta > mover > energizar > finalizar) que cubre
 * todos los caminos de código relevantes del motor. NO es el bot heurístico
 * de la Fase 1 del roadmap de IA (ver CLAUDE.md) — es solo un generador de
 * partidas legales para pruebas y simulación masiva.
 */

import type { GameState, PlayerId } from '../../src/types'
import {
    getReachableHexes, checkLineOfSight, gridDistance, hexKey, getNeighbors,
} from '../../src/game/hexGrid'

// ─── RNG determinista (mulberry32), inyectable para que cada caller controle su propia semilla ──

export interface Rng {
    rand: () => number
    randInt: (min: number, max: number) => number
    shuffle: <T>(arr: T[]) => T[]
    rollDice: (count: number) => number[]
}

export function createRng(seed: number): Rng {
    let s = seed
    function rand(): number {
        s ^= s << 13; s ^= s >> 17; s ^= s << 5
        return ((s >>> 0) / 0xFFFFFFFF)
    }
    function randInt(min: number, max: number): number {
        return Math.floor(rand() * (max - min + 1)) + min
    }
    function shuffle<T>(arr: T[]): T[] {
        const a = [...arr]
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]]
        }
        return a
    }
    function rollDice(count: number): number[] {
        return Array.from({ length: Math.max(1, count) }, () => randInt(1, 10))
    }
    return { rand, randInt, shuffle, rollDice }
}

// ─── Lógica del bot ───────────────────────────────────────────────────────────

export interface BotAction {
    action: Record<string, unknown>
    rolls?: number[]
    label: string
}

function getLiveEnemies(state: GameState, playerId: PlayerId) {
    return Object.values(state.units).filter(
        u => u.playerId !== playerId && u.currentHp > 0 && u.position !== null
    )
}

function enemyPositionSet(state: GameState, playerId: PlayerId): Set<string> {
    const s = new Set<string>()
    for (const u of getLiveEnemies(state, playerId)) {
        if (u.position) s.add(hexKey(u.position))
    }
    return s
}

export function botAction(
    state: GameState, playerId: PlayerId, actedThisTurn: boolean, rng: Rng
): BotAction | null {
    const { rand, rollDice } = rng

    // ── RSP window ──────────────────────────────────────────────────────────
    if (state.pendingResponse !== null) {
        if (state.pendingResponse.forPlayerId !== playerId) return null

        const hand    = state.players[playerId].tactics.hand
        const trigger = state.pendingResponse.trigger
        const rsps    = hand.filter(c =>
            c.type === 'response' && (c.effectData as any)?.trigger === trigger
        )

        if (rsps.length > 0 && rand() < 0.35) {
            const card = rsps[Math.floor(rand() * rsps.length)]
            return { action: { type: 'PLAY_RESPONSE', cardId: card.id }, label: `RSP ${card.id}` }
        }
        return { action: { type: 'PASS_RESPONSE' }, label: 'PASS_RSP' }
    }

    if (state.activePlayerId !== playerId) return null
    const unitId = state.activeUnitId
    if (!unitId) return null
    const unit = state.units[unitId]
    if (!unit || unit.currentHp <= 0) return null

    const hand     = state.players[playerId].tactics.hand
    const enemies  = getLiveEnemies(state, playerId)
    const epSet    = enemyPositionSet(state, playerId)

    // ── Jugar carta de command (25 % si hay cartas y no hemos actuado) ──────
    if (!actedThisTurn && !state.hasUsedPrimaryAction) {
        const commands = hand.filter(c => c.type === 'command')
        if (commands.length > 0 && rand() < 0.25) {
            const card = commands[Math.floor(rand() * commands.length)]
            const targetId = enemies.length > 0 ? enemies[0].id : undefined
            return {
                action: { type: 'PLAY_CARD', unitId, cardId: card.id, ...(targetId ? { targetId } : {}) },
                label: `CMD ${card.id}`,
            }
        }
    }

    // ── Usar habilidad BURST (15 % si hay energía y no hemos actuado) ───────
    if (!actedThisTurn && !state.hasUsedPrimaryAction && unit.energy > 0) {
        const burstAbilities = unit.abilities
            .map((a, i) => ({ a, i }))
            .filter(({ a }) => a.type === 'CMD')
        if (burstAbilities.length > 0 && rand() < 0.15) {
            const { i } = burstAbilities[Math.floor(rand() * burstAbilities.length)]
            const targetId = enemies.length > 0 ? enemies[0].id : undefined
            return {
                action: { type: 'USE_ABILITY', unitId, abilityIndex: i, ...(targetId ? { targetId } : {}) },
                label: `ABILITY[${i}]`,
            }
        }
    }

    // ── Atacar al primer enemigo en rango + LoS ──────────────────────────────
    if (!state.hasUsedPrimaryAction && unit.position) {
        for (let wi = 0; wi < unit.weapons.length; wi++) {
            const weapon = unit.weapons[wi]
            for (const enemy of enemies) {
                if (!enemy.position) continue
                if (gridDistance(unit.position, enemy.position) > weapon.range) continue
                const otherEnemyPos = new Set([...epSet].filter(k => k !== hexKey(enemy.position!)))
                const los = checkLineOfSight(
                    unit.position, enemy.position, state.board, playerId, otherEnemyPos
                )
                if (los.clear) {
                    return {
                        action: { type: 'ATTACK', unitId, weaponIndex: wi, targetId: enemy.id },
                        rolls: rollDice(weapon.strength),
                        label: `ATK ${enemy.id} w${wi}`,
                    }
                }
            }
        }
    }

    // ── Atacar garrison enemiga (si adyacente) ───────────────────────────────
    if (!state.hasUsedPrimaryAction && unit.position) {
        const neighbors = getNeighbors(unit.position)
        for (const nb of neighbors) {
            const nbHex = state.board[hexKey(nb)]
            if (nbHex?.garrisonToken && nbHex.garrisonToken.owner !== playerId) {
                const weapon = unit.weapons[0]
                return {
                    action: { type: 'ATTACK_GARRISON', unitId, weaponIndex: 0, garrisonId: nbHex.garrisonToken.id },
                    rolls: rollDice(weapon.strength),
                    label: `ATK_GARRISON ${nbHex.garrisonToken.id}`,
                }
            }
        }
    }

    // ── Rescatar garrison aliada (si adyacente) ──────────────────────────────
    if (!state.hasUsedPrimaryAction && unit.position) {
        const neighbors = getNeighbors(unit.position)
        for (const nb of neighbors) {
            const nbHex = state.board[hexKey(nb)]
            if (nbHex?.garrisonToken && nbHex.garrisonToken.owner === playerId) {
                return {
                    action: { type: 'RESCUE', unitId, garrisonId: nbHex.garrisonToken.id },
                    label: `RESCUE ${nbHex.garrisonToken.id}`,
                }
            }
        }
    }

    // ── Mover hacia el enemigo más cercano (solo si aún no se hizo ninguna acción) ──
    if (!actedThisTurn && unit.position && enemies.length > 0) {
        const obstacles = new Set<string>()
        for (const u of Object.values(state.units)) {
            if (u.id === unitId || !u.position || u.currentHp <= 0) continue
            if (u.playerId !== playerId) obstacles.add(hexKey(u.position))
        }
        for (const hex of Object.values(state.board)) {
            if (hex.garrisonToken && hex.garrisonToken.owner !== playerId) {
                obstacles.add(hexKey(hex.coord))
            }
        }

        const moveRange = 3 + (unit.upgrades.includes('movement') ? 1 : 0)
        const reachable = getReachableHexes(unit.position, state.board, obstacles, moveRange)

        let bestHex: string | null = null
        let bestDist = Infinity
        for (const coord of reachable) {
            const hk = hexKey(coord)
            const occ = state.board[hk]?.occupiedBy
            if (occ && occ !== unitId) continue
            for (const enemy of enemies) {
                if (!enemy.position) continue
                const d = gridDistance(coord, enemy.position)
                if (d < bestDist) { bestDist = d; bestHex = hk }
            }
        }

        if (bestHex && bestHex !== hexKey(unit.position)) {
            const toCoord = state.board[bestHex].coord
            return { action: { type: 'ADVANCE', unitId, to: toCoord }, label: `MOVE ${bestHex}` }
        }
    }

    // ── Garantizar acción primaria antes de END_ACTIVATION ──────────────────
    if (!state.hasUsedPrimaryAction) {
        return { action: { type: 'ENERGIZE', unitId }, label: 'ENERGIZE' }
    }

    // ── Energizar (25 % de probabilidad extra) ───────────────────────────────
    if (rand() < 0.25) {
        return { action: { type: 'ENERGIZE', unitId }, label: 'ENERGIZE' }
    }

    // ── Finalizar activación ─────────────────────────────────────────────────
    return { action: { type: 'END_ACTIVATION', unitId }, label: 'END' }
}
