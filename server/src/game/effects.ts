// Habilidades de unidad (Ongoing / Command / Response automáticas) y cartas de
// Tactics. Las funciones que reciben `state` lo MUTAN (el llamador clona).
import type { AreaAim } from '../types'
import type { GameState, PlayerId, HexCoord, AbilityEffect } from '../types'
import { rollMany, type Rng } from './dice'
import type { CardEffect, PendingResponse, TacticsCard } from '../types/tactics'
import { hexKey, keyToHex, getNeighbors, gridDistance, checkLineOfSight, findPath } from './hexGrid'
import { upgradeCount, enemyHexes, moveOptionsFor, rwsDeployHexes, alliedRws, rwsAdjacentTo, isEmptyHex, targetAt, withinRange, isEntrenched, enemyMoveResponders, noncombatVictims } from './queries'
import { damageUnit, damageAt, destroyGarrison, forceMove, pushLog, drawTactics } from './damage'
import { unitEndedMovement } from './tokens'
import { advanceToken, retreatToken, placeInitialToken, getCurrentRound } from './timeline'
import { captureObjective, contestObjectives } from './victory'
import { placeToken, emptyForToken, detonate } from './tokens'
import { loadUnitCatalog, buildUnit } from './catalog'

export interface EffectResult {
    success: boolean
    error?: string
}
const ok: EffectResult = { success: true }
const fail = (error: string): EffectResult => ({ success: false, error })

// ─── MODIFICADORES DE ATAQUE (habilidades Ongoing + bonos de la activación) ──

export interface AttackModifiers {
    strengthBonus: number
    accuracyBonus: number
    critThreshold: number     // valor natural del d10 que cuenta como crit (9 por defecto)
    rerollMisses: number
}

export function getAttackModifiers(
    state: GameState, unitId: string, weaponName: string, primaryTargetId: string | null,
): AttackModifiers {
    const unit = state.units[unitId]
    const target = primaryTargetId ? state.units[primaryTargetId] : null
    const act = state.activation?.unitId === unitId ? state.activation : null

    const mods: AttackModifiers = {
        strengthBonus: upgradeCount(unit, 'attack') + (act?.strengthBonus ?? 0) + (act?.weaponStrengthBonus[weaponName] ?? 0) +
            (isEntrenched(state, unitId) ? unit.abilities.find(a => a.abilityData?.type === 'entrenched')?.abilityData?.strength ?? 2 : 0),
        accuracyBonus: act?.accuracyBonus ?? 0,
        critThreshold: 9,
        rerollMisses: 0,
    }

    for (const ability of unit.abilities) {
        const d = ability.abilityData
        if (ability.type !== 'ONG' || !d) continue
        const meetsUpgrades = upgradeCount(unit, d.upgradeType ?? 'any') >= (d.requiredUpgrades ?? 0)
        switch (d.type) {
            case 'extended_crit_threshold':
                if (meetsUpgrades) mods.critThreshold = Math.min(mods.critThreshold, d.threshold ?? 7)
                break
            case 'accuracy_bonus':
                if (meetsUpgrades) mods.accuracyBonus += d.amount ?? 0
                break
            case 'strength_vs_damaged':
                if (target && target.currentHp < target.maxHp) mods.strengthBonus += d.amount ?? 0
                break
            case 'strength_vs_status':
                if (target && target.statusEffects.length > 0) mods.strengthBonus += d.amount ?? 0
                break
            case 'strength_per_damage_taken': {
                const taken = unit.maxHp - unit.currentHp
                for (const step of d.steps ?? []) if (taken >= step.damage) mods.strengthBonus += step.strength
                break
            }
            case 'firing_line':
                if (!act?.moved) {
                    mods.accuracyBonus += d.accuracy ?? 1
                    mods.strengthBonus += d.strength ?? 1
                }
                break
            case 'strength_per_ally_nearby': {
                if (!unit.position) break
                const allies = Object.values(state.units).filter(u =>
                    u.id !== unitId && u.playerId === unit.playerId && u.position &&
                    withinRange(state, unit.playerId, unit.position!, u.position, d.range ?? 3))
                mods.strengthBonus += allies.length * (d.amount ?? 2)
                break
            }
            case 'reroll_one_miss':
                mods.rerollMisses = Math.max(mods.rerollMisses, d.amount ?? 1)
                break
        }
    }
    return mods
}

// ─── RESPONSE AUTOMÁTICAS DE UNIDAD ──────────────────────────────────────────

function firstAdjacentEnemyUnit(state: GameState, unitId: string): string | null {
    const unit = state.units[unitId]
    if (!unit?.position) return null
    for (const n of getNeighbors(unit.position)) {
        const occ = state.board[hexKey(n)]?.occupiedBy
        if (occ && state.units[occ]?.playerId !== unit.playerId) return occ
    }
    return null
}

// Char Kick ("After this unit Dashes: It deals [Damage 1] to an adjacent enemy.")
// y Blitzing Slash ("After this unit ends its movement: It deals [Damage 1] to each
// enemy it moved adjacent to."): el movimiento se apunta en `pendingMoved` y, al
// acabar la acción, el jugador decide en la ventana after_move (engine.ts).
export function triggerAfterDash(state: GameState, unitId: string): void {
    const unit = state.units[unitId]
    if (!unit?.position || !unit.abilities.some(a => a.abilityData?.type === 'damage_after_dash')) return
    if (state.pendingMoved?.unitId === unitId) state.pendingMoved.dashed = true
    else state.pendingMoved = { unitId, newlyAdjacent: [], dashed: true }
}

// `before` = hexes enemigos adyacentes al empezar el movimiento.
export function triggerAfterMove(state: GameState, unitId: string, before: Set<string>): void {
    const unit = state.units[unitId]
    if (!unit.position || !unit.abilities.some(a => a.abilityData?.type === 'damage_after_move' || a.abilityData?.type === 'damage_after_dash')) return
    const newly = getNeighbors(unit.position).map(hexKey).filter(key => {
        if (before.has(key)) return false
        const hex = state.board[key]
        const isEnemyUnit = hex?.occupiedBy && state.units[hex.occupiedBy]?.playerId !== unit.playerId
        const isEnemyGarrison = hex?.garrisonToken && hex.garrisonToken.owner !== unit.playerId
        return isEnemyUnit || isEnemyGarrison
    })
    state.pendingMoved = { unitId, newlyAdjacent: newly, dashed: false }
}

// Habilidades Response automáticas: se usan cuando se cumple su condición. Si
// tienen coste de Energy, solo si la unidad puede pagarlo (y lo paga).
export function useResponseAbility(state: GameState, unitId: string, type: string): AbilityEffect | null {
    const unit = state.units[unitId]
    const ability = unit?.abilities.find(a => (a.type === 'RSP' || a.type === 'ONG') && a.abilityData?.type === type)
    if (!ability?.abilityData) return null
    const cost = ability.energyCost ?? 0
    if (unit.energy < cost) return null
    if (cost > 0 && unit.autoResponses === false) return null   // el jugador la ha desactivado
    unit.energy -= cost
    pushLog(state, unit.playerId, `${unit.name} usa "${ability.name}"${cost ? ` (−${cost} Energy)` : ''}`, 'ability')
    return ability.abilityData
}

export function adjacentEnemyKeys(state: GameState, unitId: string): Set<string> {
    const unit = state.units[unitId]
    const enemies = enemyHexes(state, unit.playerId)
    return new Set((unit.position ? getNeighbors(unit.position) : []).map(hexKey).filter(k => enemies.has(k)))
}

// Escape from Side 7 / Supply: "After this unit Rescues a Garrison: Gain ..."
export function triggerAfterRescue(state: GameState, unitId: string): void {
    const unit = state.units[unitId]
    for (const a of unit.abilities) {
        const d = a.abilityData
        if (!d) continue
        if (d.type === 'move_after_rescue' && unit.position && !state.pendingFollowUp) {
            // Attitude Control Vernier: "After this unit Rescues a Garrison: Move 2." (el jugador elige el hex)
            state.pendingFollowUp = { unitId, playerId: unit.playerId, move: d.amount ?? 2, weaponName: '', source: a.name }
        }
        if (d.type === 'gain_after_rescue') {
            gainUpgrade(state, unitId, d.upgradeType ?? 'energy', d.amount ?? 1)
            pushLog(state, unit.playerId, `${a.name}: ${unit.name} gana ${d.upgradeType ?? 'energy'}`, 'ability')
        }
        if (d.type === 'heal_ally_after_rescue') {
            const ally = Object.values(state.units).find(u =>
                u.id !== unitId && u.playerId === unit.playerId && u.position && u.currentHp < u.maxHp)
            if (ally) ally.currentHp = Math.min(ally.maxHp, ally.currentHp + (d.amount ?? 2))
        }
    }
}

// Habilidades de Setup: se aplican una vez al empezar la partida, antes de la
// primera activación. MUTA el estado.
export function applySetupAbilities(state: GameState): void {
    for (const unit of Object.values(state.units)) {
        for (const ab of unit.abilities) {
            const d = ab.type === 'SETUP' ? ab.abilityData : null
            if (!d) continue
            if (d.type === 'setup_upgrade') gainUpgrade(state, unit.id, d.upgradeType ?? 'attack', d.amount ?? 1)
            else if (d.type === 'setup_energy') unit.energy += d.amount ?? 1
            else if (d.type === 'setup_timeline') {
                const n = d.amount ?? 0
                state.timeline = n > 0 ? advanceToken(state.timeline, unit.id, n) : retreatToken(state.timeline, unit.id, -n, 1)
            } else continue
            pushLog(state, unit.playerId, `${unit.name}: ${ab.name} (Setup)`, 'ability')
        }
    }
}

export function gainUpgrade(state: GameState, unitId: string, type: string, amount = 1): void {
    const unit = state.units[unitId]
    if (!unit) return
    if (type === 'energy') { unit.energy += amount; return }
    for (let i = 0; i < amount; i++) {
        const t = type as 'attack' | 'movement' | 'shield'
        unit.upgrades.push(t === 'shield' ? { type: t, value: 1, active: true } : { type: t, value: 1 })
    }
}

export function destroyUpgrade(state: GameState, unitId: string, type: string, amount = 1): void {
    const unit = state.units[unitId]
    if (!unit) return
    let remaining = amount
    unit.upgrades = unit.upgrades.filter(u => {
        if (remaining > 0 && (type === 'any' || u.type === type)) { remaining--; return false }
        return true
    })
}

export function addStatus(state: GameState, unitId: string, status: 'slow' | 'fracture' | 'disarm'): void {
    const unit = state.units[unitId]
    if (!unit?.position) return   // en la Reserva no se reciben estados
    if (!unit.statusEffects.some(e => e.type === status)) unit.statusEffects.push({ type: status })
}

// ─── RESCATE (compartido por la acción RESCUE y efectos que rescatan) ─────────

export function rescueGarrison(state: GameState, unitId: string, garrisonKey: string): void {
    const unit = state.units[unitId]
    state.board[garrisonKey].garrisonToken = null
    state.players[unit.playerId].vp += 2
    state.players[unit.playerId].garrisonsRescued += 1
    pushLog(state, unit.playerId, `${unit.name} rescató una Garrison (+2 VP)`, 'objective',
        [unit.position ? hexKey(unit.position) : '', garrisonKey].filter(Boolean))
    triggerAfterRescue(state, unitId)
}

// ─── MOVIMIENTO POR HABILIDAD ("Move N") ─────────────────────────────────────

export function moveUnitTo(state: GameState, unitId: string, to: HexCoord, path: HexCoord[]): void {
    const unit = state.units[unitId]
    const before = adjacentEnemyKeys(state, unitId)
    const fromKey = hexKey(unit.position!)
    const toKey = hexKey(to)
    state.board[fromKey].occupiedBy = null
    state.board[toKey].occupiedBy = unitId
    unit.position = to
    if (state.activation?.unitId === unitId) state.activation.moved = true
    collectTokens(state, unitId)
    pushLog(state, unit.playerId, `${unit.name} se mueve de (${path[0].q},${path[0].r}) a (${to.q},${to.r})`, 'move', [fromKey, toKey])
    triggerAfterMove(state, unitId, before)
}

// Al terminar un movimiento: recoger Upgrades / Energy, cajas, Puntos de Interacción y
// detonar Space Mines y Fusion Charges (tokens.ts).
export function collectTokens(state: GameState, unitId: string): void {
    unitEndedMovement(state, unitId)
}

export function abilityMove(state: GameState, unitId: string, amount: number, to: HexCoord | undefined, ignoreEngagement = false, ignoreTerrain = false): EffectResult {
    const unit = state.units[unitId]
    if (!unit.position) return fail('La unidad no está en el tablero')
    if (!to) return fail('Elige el hex de destino')
    const path = findPath(unit.position, to, state.board,
        moveOptionsFor(state, unitId, { kind: 'move', base: amount, ignoreEngagement, ignoreTerrain }))
    if (!path) return fail('Destino no alcanzable')
    moveUnitTo(state, unitId, to, path)
    return ok
}

// ─── HABILIDADES COMMAND ──────────────────────────────────────────────────────

export interface Choice { choice?: string; choices?: string[]; aim?: AreaAim }

const UPGRADE_CHOICES = ['attack', 'movement', 'shield']

// Material Transfer: `choices[i]` dice quién se queda la Upgrade i de la lista
// [...upgrades de la unidad, ...upgrades del aliado]: 'self' o 'ally'.
function redistribute(state: GameState, selfId: string, allyId: string, choices: string[] | undefined): EffectResult {
    const self = state.units[selfId]
    const ally = state.units[allyId]
    const all = [...self.upgrades, ...ally.upgrades]
    if (!choices || choices.length !== all.length || choices.some(c => c !== 'self' && c !== 'ally')) {
        return fail('Indica para cada Upgrade qué unidad se la queda')
    }
    // Las Shields que cambian de unidad se reactivan (Q&A 45)
    const moved = (u: typeof all[number], toSelf: boolean, fromSelf: boolean) =>
        u.type === 'shield' && toSelf !== fromSelf ? { ...u, active: true } : u
    self.upgrades = all.map((u, i) => [u, i] as const).filter(([, i]) => choices[i] === 'self').map(([u, i]) => moved(u, true, i < self.upgrades.length))
    ally.upgrades = all.map((u, i) => [u, i] as const).filter(([, i]) => choices[i] === 'ally').map(([u, i]) => moved(u, false, i < all.length - ally.upgrades.length))
    return ok
}

export function applyCommandAbility(
    state: GameState, unitId: string, abilityIndex: number, playerId: PlayerId,
    targetId: string | undefined, targetHex: HexCoord | undefined, rng: Rng, pick: Choice = {},
): EffectResult {
    const unit = state.units[unitId]
    const ability = unit.abilities[abilityIndex]
    const d = ability.abilityData!
    const act = state.activation!

    const enemyTarget = (range: number, adjacentOnly?: boolean) => {
        if (!targetId) return fail('Elige un objetivo')
        const t = state.units[targetId]
        if (!t?.position || t.playerId === playerId) return fail('Objetivo no válido')
        const dist = gridDistance(unit.position!, t.position)
        if (adjacentOnly ? dist !== 1 : dist > range) return fail(adjacentOnly ? 'Debe ser adyacente' : `Fuera de alcance (${range})`)
        if (dist > 1) {
            const blockers = enemyHexes(state, playerId)
            blockers.delete(hexKey(t.position))
            if (!checkLineOfSight(unit.position!, t.position, state.board, blockers).clear) return fail('Sin línea de visión')
        }
        return null
    }

    switch (d.type) {
        case 'buff_activation':
            act.strengthBonus += d.strength ?? 0
            act.accuracyBonus += d.accuracy ?? 0
            if (d.destroyUpgradeOnHit) act.destroyUpgradeOnHit = true
            return ok

        case 'status_enemy': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            const err = enemyTarget(d.range ?? 1, d.adjacentOnly)
            if (err) return err
            addStatus(state, targetId!, d.status ?? 'slow')
            return ok
        }

        case 'push_and_damage': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            const err = enemyTarget(1, true)
            if (err) return err
            forceMove(state, hexKey(unit.position), targetId!, d.amount ?? 2, 'push', playerId, unitId)
            damageUnit(state, targetId!, 1, { source: unitId })
            return ok
        }

        case 'move': {
            if (d.requiresObjectives) {
                const controlled = Object.values(state.board).filter(h => h.objectiveToken?.controlledBy === playerId).length
                if (controlled < d.requiresObjectives) return fail(`Necesitas controlar ${d.requiresObjectives} Objetivos`)
            }
            const res = abilityMove(state, unitId, d.amount ?? 2, targetHex)
            if (!res.success) return res
            // Frenzied Charge: "Beam Saber gains [Strength +1] this activation for each Garrison you've Rescued."
            if (d.strength && ability.description.includes('Beam Saber')) {
                act.weaponStrengthBonus['Beam Saber'] = (act.weaponStrengthBonus['Beam Saber'] ?? 0) +
                    d.strength * state.players[playerId].garrisonsRescued
            } else if (d.strength) {
                act.strengthBonus += d.strength
            }
            return ok
        }

        case 'self_damage_move': {
            if (!targetHex) return fail('Elige el hex de destino')
            damageUnit(state, unitId, d.amount ?? 3)
            if (!state.units[unitId].position) return ok   // se ha derrotado a sí misma
            return abilityMove(state, unitId, d.range ?? 2, targetHex)
        }

        case 'rescue_at_range': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            const entry = Object.entries(state.board).find(([, h]) =>
                h.garrisonToken?.owner === playerId && withinRange(state, playerId, unit.position!, h.coord, d.range ?? 3) &&
                (!targetId || h.garrisonToken.id === targetId))
            if (!entry) return fail('No hay Garrisons aliadas a ese alcance')
            rescueGarrison(state, unitId, entry[0])
            return ok
        }

        case 'grant_free_attack': {
            const idx = unit.weapons.findIndex(w => w.name === d.weapon)
            if (idx === -1) return fail(`La unidad no tiene ${d.weapon}`)
            if (d.requiresWeapon) {
                const req = unit.weapons.findIndex(w => w.name === d.requiresWeapon)
                if (!act.attacksMade.includes(req)) return fail(`Primero debes atacar con ${d.requiresWeapon}`)
            }
            act.freeAttacks.push(idx)
            return ok
        }

        case 'saturated_fire': {
            // "Roll 5 dice. For each [Crit], deal 1 [Damage] to each enemy unit within [Range 4]."
            if (!unit.position) return fail('La unidad no está en el tablero')
            const rolls = rollMany(rng, d.dice ?? 5, ability.name, playerId)
            const crits = rolls.filter(r => r >= 9).length
            pushLog(state, playerId, `${ability.name}: [${rolls.join(', ')}] → ${crits} crit`, 'ability')
            if (crits > 0) {
                for (const enemy of Object.values(state.units)) {
                    if (enemy.playerId !== playerId && enemy.position && gridDistance(unit.position, enemy.position) <= (d.range ?? 4)) {
                        damageUnit(state, enemy.id, crits, { source: unitId })
                    }
                }
            }
            return ok
        }

        case 'upgrade_ally_choice': {
            const ally = targetId ? state.units[targetId] : null
            if (!unit.position || !ally?.position || ally.playerId !== playerId || ally.id === unitId) return fail('Elige otra unidad aliada')
            if (!withinRange(state, playerId, unit.position, ally.position, d.range ?? 3)) return fail(`Fuera de alcance o sin línea de visión (${d.range ?? 3})`)
            if (ally.upgrades.length > (d.amount ?? 1)) return fail('Ese aliado tiene demasiadas Upgrades')
            if (!pick.choice || !UPGRADE_CHOICES.includes(pick.choice)) return fail('Elige el tipo de Upgrade')
            gainUpgrade(state, ally.id, pick.choice)
            return ok
        }

        case 'redistribute_upgrades': {
            const ally = targetId ? state.units[targetId] : null
            if (!unit.position || !ally?.position || ally.playerId !== playerId || ally.id === unitId) return fail('Elige otra unidad aliada')
            if (!withinRange(state, playerId, unit.position, ally.position, d.range ?? 3)) return fail(`Fuera de alcance o sin línea de visión (${d.range ?? 3})`)
            return redistribute(state, unitId, ally.id, pick.choices)
        }

        case 'move_toward_damaged': {
            // Zeon Zealotry: "Move 5 towards a damaged enemy unit, ignoring terrain penalties."
            if (!unit.position || !targetHex) return fail('Elige el hex de destino')
            const damaged = Object.values(state.units).filter(u => u.playerId !== playerId && u.position && u.currentHp < u.maxHp)
            if (damaged.length === 0) return fail('No hay enemigos dañados')
            const path = findPath(unit.position, targetHex, state.board,
                moveOptionsFor(state, unitId, { kind: 'move', base: d.amount ?? 5, ignoreTerrain: true }))
            if (!path) return fail('Destino no alcanzable')
            const closer = damaged.some(e => gridDistance(targetHex, e.position!) < gridDistance(unit.position!, e.position!))
            if (!closer) return fail('Debes acercarte a un enemigo dañado')
            moveUnitTo(state, unitId, targetHex, path)
            return ok
        }

        case 'deploy_rws': {
            // "Deploy or reposition this unit's <RWS> on an empty hex within [Range N]."
            const rws = Object.values(state.rws ?? {}).find(r => r.ownerUnitId === unitId && r.kind === d.rws)
            if (!rws) return fail('Esta unidad no tiene ese RWS')
            if (!targetHex) return fail('Elige un hex vacío')
            const key = hexKey(targetHex)
            if (!rwsDeployHexes(state, unitId, d.range ?? 3).includes(key)) return fail('Ese hex no está vacío o está fuera de alcance')
            placeRws(state, rws.id, targetHex, targetId)
            return ok
        }

        // ── Deluxe Set 01 ──
        case 'move_ally': {
            // Federation Icon: "Another allied Earth Federation unit within 4 hexes Moves 2."
            const ally = targetId ? state.units[targetId] : null
            if (!unit.position || !ally?.position || ally.playerId !== playerId || ally.id === unitId) return fail('Elige otra unidad aliada')
            if (d.trait && !ally.traits.includes(d.trait)) return fail(`Debe ser una unidad ${d.trait}`)
            if (gridDistance(unit.position, ally.position) > (d.range ?? 4)) return fail(`Debe estar a ${d.range ?? 4} hexes o menos`)
            return abilityMove(state, ally.id, d.amount ?? 2, targetHex)
        }

        case 'weapon_buff':
            // Long Range Assault: el arma gana alcance e ignora la LoS esta activación
            if (!unit.weapons.some(w => w.name === d.weapon)) return fail(`La unidad no tiene ${d.weapon}`)
            act.weaponBuffs = { ...act.weaponBuffs, [d.weapon!]: { range: d.range ?? 0, ignoreLos: !!d.ignoreLos } }
            return ok

        case 'extra_target':
            // Saturated Fire (Oggo): el arma ataca a un enemigo más a [Range 3] esta activación
            if (!unit.weapons.some(w => w.name === d.weapon)) return fail(`La unidad no tiene ${d.weapon}`)
            act.extraTargets = { ...act.extraTargets, [d.weapon!]: { count: d.amount ?? 1, range: d.range ?? 3 } }
            return ok

        case 'repair_ally_per_rescue':
        case 'repair_ally': {
            // Emergency Repairs ([Range 3], 1 por Garrison rescatada) y Battlefield Assistance (4 hexes, 2)
            const ally = targetId ? state.units[targetId] : null
            if (!unit.position || !ally?.position || ally.playerId !== playerId || ally.id === unitId) return fail('Elige otra unidad aliada')
            const range = d.range ?? 3
            const near = d.type === 'repair_ally' ? gridDistance(unit.position, ally.position) <= range : withinRange(state, playerId, unit.position, ally.position, range)
            if (!near) return fail(d.type === 'repair_ally' ? `Debe estar a ${range} hexes o menos` : `Fuera de alcance o sin línea de visión (${range})`)
            const amount = (d.amount ?? 1) * (d.type === 'repair_ally_per_rescue' ? state.players[playerId].garrisonsRescued : 1)
            if (amount <= 0) return fail('Aún no has rescatado ninguna Garrison')
            ally.currentHp = Math.min(ally.maxHp, ally.currentHp + amount)
            return ok
        }

        case 'move_then_push': {
            // Push Through: "Move 1. Push 2 an adjacent enemy unit."
            if (targetHex) {
                const res = abilityMove(state, unitId, d.amount ?? 1, targetHex)
                if (!res.success) return res
            }
            const pos = state.units[unitId].position
            const t = targetId ? state.units[targetId] : null
            if (!pos || !t?.position || t.playerId === playerId || gridDistance(pos, t.position) !== 1) return fail('Elige un enemigo adyacente')
            forceMove(state, hexKey(pos), t.id, d.push ?? 2, 'push', playerId, unitId)
            return ok
        }

        case 'deploy_mines': {
            // Mine Cluster: "Deploy up to 2 Space Mines on empty hexes within [Range 3]." (choices = hexes "q,r")
            if (!unit.position) return fail('La unidad no está en el tablero')
            const keys = [...new Set(pick.choices ?? [])]
            const left = unit.supply?.space_mine ?? 0
            if (keys.length === 0 || keys.length > (d.amount ?? 2)) return fail(`Elige entre 1 y ${d.amount ?? 2} hexes`)
            if (keys.length > left) return fail('No quedan Space Mines en su reserva')
            for (const k of keys) {
                if (!state.board[k] || !emptyForToken(state, k)) return fail(`El hex ${k} no está vacío`)
                if (!withinRange(state, playerId, unit.position, state.board[k].coord, d.range ?? 3)) return fail(`El hex ${k} está fuera de alcance o sin línea de visión`)
            }
            for (const k of keys) placeToken(state, 'space_mine', playerId, unitId, state.board[k].coord)
            unit.supply = { ...unit.supply, space_mine: left - keys.length }
            return ok
        }

        case 'mine_thrusters': {
            // Mine Pack Thrusters: "Move 1 towards or away from an allied Space Mine within [Range 3].
            // Add any number of allied Space Mines this unit is on or adjacent to to its supply."
            if (!unit.position) return fail('La unidad no está en el tablero')
            const from = unit.position
            const mines = Object.values(state.tokens ?? {}).filter(t => t.kind === 'space_mine' && t.owner === playerId &&
                withinRange(state, playerId, from, t.position, d.range ?? 3))
            if (targetHex) {
                if (mines.length === 0) return fail('No hay Space Mines aliadas a [Range 3]')
                if (!mines.some(m => gridDistance(targetHex, m.position) !== gridDistance(from, m.position))) return fail('Debe acercarse o alejarse de una Space Mine')
                const res = abilityMove(state, unitId, d.amount ?? 1, targetHex)
                if (!res.success) return res
            }
            const pos = state.units[unitId].position!
            const picked = Object.values(state.tokens ?? {}).filter(t => t.kind === 'space_mine' && t.owner === playerId && gridDistance(pos, t.position) <= 1)
            const keep = new Set(pick.choices ?? picked.map(t => t.id))   // choices = minas que recoge (por defecto todas)
            let n = 0
            for (const t of picked) if (keep.has(t.id)) { delete state.tokens![t.id]; n++ }
            if (!targetHex && n === 0) return fail('No hay Space Mines aliadas en su hex o al lado')
            unit.supply = { ...unit.supply, space_mine: (unit.supply?.space_mine ?? 0) + n }
            return ok
        }

        case 'ally_deals_damage': {
            // Call to Arms: "Another allied unit within 4 hexes deals [Damage 2] to an enemy unit within [Range 2] of it."
            const ally = targetId ? state.units[targetId] : null
            const enemy = pick.choice ? state.units[pick.choice] : null
            if (!unit.position || !ally?.position || ally.playerId !== playerId || ally.id === unitId) return fail('Elige otra unidad aliada')
            if (gridDistance(unit.position, ally.position) > (d.range ?? 4)) return fail(`Debe estar a ${d.range ?? 4} hexes o menos`)
            if (!enemy?.position || enemy.playerId === playerId || !withinRange(state, playerId, ally.position, enemy.position, 2)) return fail('Elige un enemigo a [Range 2] de ese aliado')
            damageUnit(state, enemy.id, d.amount ?? 2, { source: ally.id })
            return ok
        }

        case 'capture_objective': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            const entry = Object.entries(state.board).find(([, h]) =>
                h.objectiveToken && gridDistance(unit.position!, h.coord) <= (d.range ?? 1))
            if (!entry) return fail('No hay objetivos a ese alcance')
            captureObjective(state, entry[0], playerId)
            return ok
        }

        default:
            return fail(`"${ability.name}" aún no está implementada`)
    }
}

// ─── CARTAS COMMAND ───────────────────────────────────────────────────────────

export function applyCardEffect(
    state: GameState, playerId: PlayerId, unitId: string, effect: CardEffect,
    targetId?: string, targetHex?: HexCoord, pick: Choice = {},
): EffectResult {
    const unit = state.units[unitId]
    if (!unit) return fail('Unidad no encontrada')

    const enemyInRange = (range: number) => {
        if (!targetId) return fail('Necesita un objetivo')
        const t = state.units[targetId]
        if (!t?.position || t.playerId === playerId) return fail('Objetivo no válido')
        if (!unit.position) return fail('La unidad no está en el tablero')
        if (!withinRange(state, playerId, unit.position, t.position, range)) return fail(`Fuera de alcance o sin línea de visión (${range})`)
        return null
    }

    switch (effect.type) {
        case 'heal_per_upgrade':
            unit.currentHp = Math.min(unit.maxHp, unit.currentHp + unit.upgrades.length)
            return ok

        case 'destroy_upgrade_and_slow':
        case 'destroy_upgrade_and_fracture': {
            const err = enemyInRange(effect.range ?? 3)
            if (err) return err
            destroyUpgrade(state, targetId!, 'any', 1)
            addStatus(state, targetId!, effect.type === 'destroy_upgrade_and_slow' ? 'slow' : 'fracture')
            return ok
        }

        case 'aoe_damage': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            const range = effect.range ?? 3
            // "deals [Damage N] to each enemy within [Range R]": unidades y Garrisons enemigas con línea de visión
            for (const enemy of Object.values(state.units)) {
                if (enemy.playerId === playerId || !enemy.position) continue
                if (withinRange(state, playerId, unit.position, enemy.position, range)) damageUnit(state, enemy.id, effect.amount ?? 2, { source: unitId })
            }
            for (const [key, hex] of Object.entries(state.board)) {
                if (hex.garrisonToken && hex.garrisonToken.owner !== playerId &&
                    withinRange(state, playerId, unit.position, hex.coord, range)) destroyGarrison(state, key, playerId)
            }
            return ok
        }

        case 'gain_shield_and_capture_objective': {
            gainUpgrade(state, unitId, 'shield')
            if (unit.position) {
                for (const [key, hex] of Object.entries(state.board)) {
                    if (hex.objectiveToken && gridDistance(unit.position, hex.coord) <= 1) captureObjective(state, key, playerId)
                }
            }
            return ok
        }

        case 'move_and_push': {
            // "Your active unit Moves 2. Then Push 1 an adjacent enemy unit and deal 1 [Damage] to it."
            if (targetHex) {
                const res = abilityMove(state, unitId, effect.range ?? 2, targetHex)
                if (!res.success) return res
            }
            const pos = state.units[unitId].position
            if (!pos) return ok
            const enemyId = targetId && state.units[targetId]?.position &&
                gridDistance(pos, state.units[targetId].position!) === 1
                ? targetId : firstAdjacentEnemyUnit(state, unitId)
            if (enemyId) {
                forceMove(state, hexKey(pos), enemyId, 1, 'push', playerId, unitId)
                damageUnit(state, enemyId, effect.amount ?? 1, { source: unitId })
            }
            return ok
        }

        // ── Cartas Command oficiales ──
        case 'gain_upgrade':
            gainUpgrade(state, unitId, effect.upgradeType ?? 'attack', effect.amount ?? 1)
            return ok

        case 'repair': {
            unit.currentHp = Math.min(unit.maxHp, unit.currentHp + (effect.amount ?? 0))
            if (effect.energyIfFull && unit.currentHp === unit.maxHp) unit.energy += effect.energyIfFull
            if (effect.clearStatus) unit.statusEffects = []   // Patch System
            return ok
        }

        case 'energy_if_rescued':
            if (state.players[playerId].garrisonsRescued < (effect.threshold ?? 3)) {
                return fail(`Necesitas haber rescatado ${effect.threshold ?? 3} Garrisons`)
            }
            unit.energy += effect.amount ?? 2
            return ok

        case 'status_adjacent':
        case 'push_adjacent': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            const t = targetId ? unitById(state, targetId) : null
            if (!t?.position || t.playerId === playerId || gridDistance(unit.position, t.position) !== 1) {
                return fail('Elige un enemigo adyacente')
            }
            if (effect.type === 'status_adjacent') addStatus(state, t.id, effect.status ?? 'fracture')
            else forceMove(state, hexKey(unit.position), t.id, effect.amount ?? 2, 'push', playerId, unitId)
            return ok
        }

        case 'free_attack': {
            const idx = unit.weapons.findIndex(w => w.name === effect.weapon)
            if (idx === -1) return fail(`La unidad no tiene ${effect.weapon}`)
            state.activation?.freeAttacks.push(idx)
            return ok
        }

        case 'damage_per_own_upgrade': {
            const t = targetId ? unitById(state, targetId) : null
            if (!unit.position || !t?.position || t.playerId === playerId) return fail('Elige un enemigo')
            if (gridDistance(unit.position, t.position) > (effect.range ?? 2)) return fail(`Fuera de alcance (${effect.range ?? 2})`)
            const blockers = enemyHexes(state, playerId)
            blockers.delete(hexKey(t.position))
            if (gridDistance(unit.position, t.position) > 1 && !checkLineOfSight(unit.position, t.position, state.board, blockers).clear) {
                return fail('Sin línea de visión')
            }
            damageUnit(state, t.id, unit.upgrades.length, { source: unitId })
            return ok
        }

        case 'aoe_status': {
            if (!unit.position) return fail('La unidad no está en el tablero')
            if (effect.requiresActiveTrait && !unit.traits.includes(effect.requiresActiveTrait)) {
                return fail(`La unidad activa debe tener el rasgo ${effect.requiresActiveTrait}`)
            }
            for (const enemy of Object.values(state.units)) {
                if (enemy.playerId !== playerId && enemy.position && withinRange(state, playerId, unit.position, enemy.position, effect.range ?? 3)) {
                    addStatus(state, enemy.id, effect.status ?? 'disarm')
                }
            }
            return ok
        }

        case 'activation_move_buff': {
            if (effect.requiresActiveTrait && !unit.traits.includes(effect.requiresActiveTrait)) {
                return fail(`La unidad activa debe tener el rasgo ${effect.requiresActiveTrait}`)
            }
            if (state.activation) {
                state.activation.speedBonus += effect.amount ?? 0
                if (effect.hover) state.activation.hover = true
            }
            return ok
        }

        case 'move': {
            const res = abilityMove(state, unitId, effect.amount ?? 2, targetHex)
            // Bulwark Siege: "Moves 2. Then, it applies [Fracture] to each enemy unit within [Range 2]."
            const pos = state.units[unitId].position
            if (res.success && effect.thenStatus && pos) {
                for (const enemy of Object.values(state.units)) {
                    if (enemy.playerId !== playerId && enemy.position && withinRange(state, playerId, pos, enemy.position, effect.thenRange ?? 2)) {
                        addStatus(state, enemy.id, effect.thenStatus)
                    }
                }
            }
            return res
        }

        case 'destroy_upgrades': {
            // Breaker Sweep: "destroys up to 2 Upgrades on an enemy unit within [Range 2]"
            const t = targetId ? unitById(state, targetId) : null
            if (!unit.position || !t?.position || t.playerId === playerId) return fail('Elige un enemigo')
            if (!withinRange(state, playerId, unit.position, t.position, effect.range ?? 2)) return fail(`Fuera de alcance o sin línea de visión (${effect.range ?? 2})`)
            destroyUpgrade(state, t.id, 'any', effect.amount ?? 2)
            return ok
        }

        case 'strength_if_garrisons_defeated': {
            // Systematic Elimination: +4 Strength si has derrotado 3 o más Garrisons
            if ((state.players[playerId].garrisonsDefeated ?? 0) < (effect.threshold ?? 3)) {
                return fail(`Necesitas haber derrotado ${effect.threshold ?? 3} Garrisons`)
            }
            // "[Before Attack Roll] ... the attacker gains [Strength +4] this attack": solo el siguiente ataque
            if (state.activation) state.activation.nextAttackStrength = (state.activation.nextAttackStrength ?? 0) + (effect.strength ?? 4)
            return ok
        }

        // ── Upgrade a elegir ──
        case 'gain_upgrade_choice':
            if (!pick.choice || !UPGRADE_CHOICES.includes(pick.choice)) return fail('Elige el tipo de Upgrade')
            gainUpgrade(state, unitId, pick.choice)
            return ok

        case 'special_ops': {
            // "Up to three of your Londo Bell units on the battlefield gain 1 different Upgrade of your choice."
            // choices = ["unitId=tipo", ...]
            const pairs = (pick.choices ?? []).map(c => c.split('='))
            if (pairs.length === 0 || pairs.length > 3) return fail('Elige hasta 3 unidades Londo Bell')
            const types = pairs.map(p => p[1])
            if (new Set(types).size !== types.length || types.some(t => !UPGRADE_CHOICES.includes(t))) return fail('Cada unidad debe recibir una Upgrade distinta')
            if (new Set(pairs.map(p => p[0])).size !== pairs.length) return fail('No repitas unidades')
            for (const [id] of pairs) {
                const u = state.units[id]
                if (!u?.position || u.playerId !== playerId || !u.traits.includes('Londo Bell')) return fail('Solo unidades Londo Bell aliadas en el tablero')
            }
            for (const [id, t] of pairs) gainUpgrade(state, id, t)
            return ok
        }

        case 'bit_assault': {
            // "Gundam Aerial repositions all ally and enemy Remote Weapon Systems onto any empty hexes
            //  on the battlefield. Each RWS deals [Damage 1] to an enemy unit adjacent to it." (Q&A 46)
            // choices = ["rwsId=q,r", ...] con todas las RWS del tablero
            const onBoard = Object.values(state.rws ?? {}).filter(r => r.position)
            if (onBoard.length === 0) return fail('No hay RWS en el tablero')
            const dest = new Map((pick.choices ?? []).filter(c => c.includes('=')).map(c => c.split('=') as [string, string]))
            const hits = new Map((pick.choices ?? []).filter(c => c.includes('>')).map(c => c.split('>') as [string, string]))
            if (dest.size !== onBoard.length || onBoard.some(r => !dest.has(r.id))) return fail('Elige un hex para cada RWS del tablero')
            if (new Set(dest.values()).size !== dest.size) return fail('Cada RWS necesita un hex distinto')
            const saved = onBoard.map(r => [r.id, r.position] as const)
            for (const r of onBoard) r.position = null          // se retiran todas y se comprueba que el destino esté vacío
            for (const [id, key] of dest) {
                if (!isEmptyHex(state, key)) {
                    for (const [rid, pos] of saved) state.rws[rid].position = pos
                    return fail(`El hex ${key} no está vacío`)
                }
                state.rws[id].position = keyToHex(key)
            }
            // Todas se mueven antes de hacer daño (Q&A 46); cada una daña a la unidad
            // enemiga adyacente elegida ("rwsId>unitId") o, sin elección, a la primera
            for (const r of onBoard) {
                const near = getNeighbors(r.position!).map(hexKey).map(k => targetAt(state, k, playerId)).filter(t => t?.kind === 'unit').map(t => t!.id)
                const chosen = hits.get(r.id)
                if (chosen && !near.includes(chosen)) {
                    for (const [rid, pos] of saved) state.rws[rid].position = pos
                    return fail(`${state.rws[r.id].name}: esa unidad no está adyacente`)
                }
                const id = chosen ?? near[0]
                if (id) damageUnit(state, id, 1, { source: unitId })
            }
            return ok
        }

        // ── Cartas de RWS ──
        case 'rws_damage': {
            // Drone Assault: "Each allied RWS deals [Damage 1] to an adjacent enemy."
            // choices = ["rwsId=hex", ...] (el enemigo puede ser unidad, Garrison o RWS);
            // sin elección, la primera unidad adyacente
            const picks = new Map((pick.choices ?? []).map(c => c.split('=') as [string, string]))
            for (const r of alliedRws(state, playerId)) {
                const near = getNeighbors(r.position!).map(hexKey).filter(k => targetAt(state, k, playerId))
                const chosen = picks.get(r.id)
                if (chosen !== undefined && chosen !== '' && !near.includes(chosen)) return fail(`${r.name}: ese hex no tiene un enemigo adyacente`)
                const key = chosen !== undefined ? chosen : near.find(k => targetAt(state, k, playerId)?.kind === 'unit') ?? near[0]
                if (key) damageAt(state, key, effect.amount ?? 1, playerId, r.ownerUnitId)
            }
            return ok
        }

        case 'dismantle': {
            // "destroys all Upgrades on an enemy unit adjacent to an allied RWS"
            const t = targetId ? unitById(state, targetId) : null
            if (!t?.position || t.playerId === playerId) return fail('Elige un enemigo')
            if (rwsAdjacentTo(state, hexKey(t.position), playerId).length === 0) return fail('El enemigo debe estar junto a una RWS aliada')
            t.upgrades = []
            return ok
        }

        case 'reposition_near_rws': {
            // Iśvara Assault: recoloca a la unidad junto a su RWS y +2 de daño esta activación
            const rws = alliedRws(state, playerId, effect.rws).find(r => r.ownerUnitId === unitId)
            if (!rws) return fail('Tu RWS no está en el tablero')
            if (!targetHex) return fail('Elige un hex junto a tu RWS')
            const key = hexKey(targetHex)
            if (gridDistance(targetHex, rws.position!) !== 1 || !isEmptyHex(state, key)) return fail('Elige un hex vacío junto a tu RWS')
            if (unit.position) state.board[hexKey(unit.position)].occupiedBy = null
            state.board[key].occupiedBy = unitId
            unit.position = targetHex
            if (state.activation) { state.activation.moved = true; state.activation.damageBonus += effect.damage ?? 2 }
            return ok
        }

        case 'rws_timeline_push': {
            // Cold Silence: los enemigos adyacentes a su Corax avanzan 1 en el Timeline
            const rws = alliedRws(state, playerId, effect.rws).find(r => r.ownerUnitId === unitId)
            if (!rws) return fail('Tu RWS no está en el tablero')
            for (const t of getNeighbors(rws.position!).map(hexKey).map(k => targetAt(state, k, playerId))) {
                if (t?.kind === 'unit') state.timeline = advanceToken(state.timeline, t.id, effect.amount ?? 1)
            }
            return ok
        }

        case 'free_dash_and_attack': {
            // Crimson Execution: Dash adicional a TL 0 y luego un ataque adicional a TL 0
            const idx = unit.weapons.findIndex(w => w.name === effect.weapon)
            if (idx === -1) return fail(`La unidad no tiene ${effect.weapon}`)
            if (state.activation) {
                state.activation.freeDashes += 1
                state.activation.freeAttacks.push(idx)
            }
            return ok
        }

        case 'move_and_rescue': {
            // "Moves 5. After it ends its movement, it Rescues each allied Garrison it moved adjacent to."
            const before = new Set(Object.entries(state.board)
                .filter(([, h]) => h.garrisonToken?.owner === playerId && unit.position && gridDistance(h.coord, unit.position) <= 1)
                .map(([k]) => k))
            const res = abilityMove(state, unitId, effect.amount ?? 5, targetHex)
            if (!res.success) return res
            const pos = state.units[unitId].position!
            for (const [k, h] of Object.entries(state.board)) {
                if (h.garrisonToken?.owner === playerId && gridDistance(h.coord, pos) <= 1 && !before.has(k)) rescueGarrison(state, unitId, k)
            }
            return ok
        }

        case 'steal_upgrade': {
            // "takes an [Energy] and 1 Upgrade from a unit within [Range 3]"
            const t = targetId ? unitById(state, targetId) : null
            if (!unit.position || !t?.position || t.id === unitId) return fail('Elige otra unidad')
            if (!withinRange(state, playerId, unit.position, t.position, effect.range ?? 3)) return fail(`Fuera de alcance o sin línea de visión (${effect.range ?? 3})`)
            // choice = tipo de Upgrade que se lleva (attack / movement / shield); sin elección, la primera
            const idx = pick.choice ? t.upgrades.findIndex(u => u.type === pick.choice) : 0
            if (pick.choice && idx === -1) return fail('Esa unidad no tiene una Upgrade de ese tipo')
            if (t.energy > 0) { t.energy -= 1; unit.energy += 1 }
            const [up] = t.upgrades.splice(idx, 1)
            if (up) unit.upgrades.push(up.type === 'shield' ? { ...up, active: true } : up)
            return ok
        }

        // ── Deluxe Set 01 ──
        case 'capture_and_attack': {
            // Dig In: captura un Objetivo en su hex o al lado y ataca con el Quadruple Bop Missile a [Timeline 1]
            if (!unit.position) return fail('La unidad no está en el tablero')
            const entry = Object.entries(state.board).find(([, h]) => h.objectiveToken && gridDistance(unit.position!, h.coord) <= 1)
            if (!entry) return fail('No hay ningún Objetivo en su hex ni al lado')
            if (!unit.weapons.some(w => w.name === effect.weapon)) return fail(`La unidad no tiene ${effect.weapon}`)
            captureObjective(state, entry[0], playerId)
            if (state.activation) state.activation.extraAttacks = [...(state.activation.extraAttacks ?? []), { unitId, tl: effect.amount ?? 1, weapon: effect.weapon, source: 'Dig In' }]
            return ok
        }

        case 'reinforcement': {
            // Ball / Oggo Reinforcements: la unidad entra en la Reserva y su ficha al final de la ronda siguiente
            const catalog = loadUnitCatalog()
            const cardData = catalog.find(c => c.cardId === effect.unit)
            if (!cardData) return fail('Unidad de refuerzo desconocida')
            let n = 1
            while (state.units[`${cardData.cardId}_${playerId}_${n}`]) n++
            const fresh = buildUnit(cardData, playerId, n)
            state.units[fresh.id] = fresh
            state.players[playerId].squadUnitIds.push(fresh.id)
            const round = Math.min(20, (getCurrentRound(state.timeline) ?? state.roundNumber) + 1)
            state.timeline = placeInitialToken(state.timeline, { unitId: fresh.id, playerId }, round)
            pushLog(state, playerId, `${fresh.name} (Reinforcement) entra en la Reserva`, 'card')
            return ok
        }

        case 'faction_move': {
            // Federation Advance: cada unidad aliada con el rasgo Moves 1 ignorando Engagement y terreno
            // (choices = "unitId=q,r", las que no aparecen no se mueven); el siguiente ataque, [Strength +2]
            const moves = (pick.choices ?? []).map(c => c.split('='))
            if (new Set(moves.map(m => m[0])).size !== moves.length) return fail('Cada unidad se mueve una vez')
            for (const [id, key] of moves) {
                const u = state.units[id]
                if (!u?.position || u.playerId !== playerId || (effect.trait && !u.traits.includes(effect.trait))) return fail(`Solo unidades ${effect.trait} aliadas`)
                const to = state.board[key]?.coord
                const res = abilityMove(state, id, effect.amount ?? 1, to, true, true)
                if (!res.success) return res
            }
            if (state.activation) state.activation.nextAttackStrength = (state.activation.nextAttackStrength ?? 0) + (effect.strength ?? 2)
            return ok
        }

        case 'slow_and_energize': {
            // Pin Down: Slow a un enemigo a [Range 2]; la unidad activa y cada aliado a [Range 2] de ella ganan 1 Energy
            const err = enemyInRange(effect.range ?? 2)
            if (err) return err
            addStatus(state, targetId!, 'slow')
            for (const u of Object.values(state.units)) {
                if (u.playerId !== playerId || !u.position) continue
                if (u.id === unitId || withinRange(state, playerId, unit.position!, u.position, effect.range ?? 2)) u.energy += effect.amount ?? 1
            }
            return ok
        }

        case 'team_attacks': {
            // Three Man Team: el (RX-78-2) Gundam, el (RX-77-2) Guncannon y el (RX-75) Guntank aliados
            // pueden hacer un ataque adicional de [Timeline 2] a [Timeline 1]
            const team = Object.values(state.units).filter(u => u.playerId === playerId && u.position && u.model && (effect.models ?? []).includes(u.model))
            if (team.length === 0) return fail('No tienes ninguna de esas unidades en el tablero')
            if (state.activation) {
                state.activation.extraAttacks = [...(state.activation.extraAttacks ?? []),
                    ...team.map(u => ({ unitId: u.id, tl: effect.amount ?? 1, maxWeaponTl: effect.threshold ?? 2, source: 'Three Man Team' }))]
            }
            return ok
        }

        case 'garrison_move_rescue':
        case 'garrison_move_damage': {
            // White Base Support / Guerrilla Tactics: una Garrison aliada Moves 2 (targetId = Garrison, targetHex = destino)
            const from = Object.entries(state.board).find(([, h]) => h.garrisonToken?.id === targetId && h.garrisonToken?.owner === playerId)
            if (!from) return fail('Elige una Garrison aliada')
            let at = from[0]
            if (targetHex && hexKey(targetHex) !== at) {
                const blocked = new Set(Object.entries(state.board).filter(([k, h]) => k !== at && (h.occupiedBy || h.garrisonToken)).map(([k]) => k))
                const path = findPath(from[1].coord, targetHex, state.board, { budget: effect.amount ?? 2, enemyHexes: new Set(), occupiedHexes: blocked, hover: false })
                if (!path) return fail('La Garrison no puede llegar a ese hex')
                state.board[hexKey(targetHex)].garrisonToken = from[1].garrisonToken
                from[1].garrisonToken = null
                at = hexKey(targetHex)
            }
            const coord = state.board[at].coord
            if (effect.type === 'garrison_move_rescue') {
                // "Then, if it is adjacent to an allied unit, that unit Rescues it." (choice = unidad que rescata)
                const rescuers = Object.values(state.units).filter(u => u.playerId === playerId && u.position && gridDistance(u.position, coord) === 1)
                const rescuer = rescuers.find(u => u.id === pick.choice) ?? rescuers[0]
                if (rescuer) rescueGarrison(state, rescuer.id, at)
                if (state.players[playerId].garrisonsRescued >= (effect.threshold ?? 3)) drawTactics(state, playerId, 1)
            } else {
                // "Then, it deals [Damage 2] to an adjacent enemy." (choice = hex del enemigo)
                const near = getNeighbors(coord).map(hexKey).filter(k => targetAt(state, k, playerId))
                const key = pick.choice && near.includes(pick.choice) ? pick.choice : near[0]
                if (pick.choice && key !== pick.choice) return fail('Ese enemigo no está junto a la Garrison')
                if (key) damageAt(state, key, effect.damage ?? 2, playerId)
            }
            return ok
        }

        case 'contest_objective': {
            // Contest Ground: disputa ya un Objetivo en su hex o al lado (choice = hex del Objetivo)
            if (!unit.position) return fail('La unidad no está en el tablero')
            const keys = Object.entries(state.board).filter(([, h]) => h.objectiveToken && gridDistance(unit.position!, h.coord) <= 1).map(([k]) => k)
            const key = pick.choice ?? keys[0]
            if (!key || !keys.includes(key)) return fail('No hay ningún Objetivo en su hex ni al lado')
            contestObjectives(state, unitId, key)
            return ok
        }

        case 'mine_cascade': {
            // Minefield Cascade: hasta dos Space Mines aliadas Move 1 ignorando el terreno ("mineId=q,r");
            // después detona las que se quiera ("!mineId")
            const mine = (id: string) => state.tokens?.[id]?.kind === 'space_mine' && state.tokens[id].owner === playerId ? state.tokens[id] : null
            const moves = (pick.choices ?? []).filter(c => c.includes('=')).map(c => c.split('='))
            const blasts = (pick.choices ?? []).filter(c => c.startsWith('!')).map(c => c.slice(1))
            if (moves.length > (effect.amount ?? 2)) return fail(`Como mucho ${effect.amount ?? 2} Space Mines se mueven`)
            for (const [id, key] of moves) {
                const m = mine(id)
                const to = state.board[key]
                if (!m || !to || gridDistance(m.position, to.coord) !== 1 || !emptyForToken(state, key)) return fail('Cada Space Mine se mueve a un hex vacío adyacente')
                m.position = to.coord
            }
            for (const id of blasts) {
                if (!mine(id)) return fail('Esa Space Mine no es tuya')
                detonate(state, id)
            }
            return ok
        }

        case 'damage_enemy': {
            // Clean Shot: 1 de daño a un enemigo a [Range 3]; si lo derrota, roba 1 carta
            const err = enemyInRange(effect.range ?? 3)
            if (err) return err
            const { defeated } = damageUnit(state, targetId!, effect.amount ?? 1, { source: unitId })
            if (defeated && effect.drawIfDefeats) drawTactics(state, playerId, effect.drawIfDefeats)
            return ok
        }

        case 'next_attack_buff':
            // Through the Debris: el siguiente ataque de la unidad Zeon activa, [Strength +2] e ignora la LoS
            if (effect.requiresActiveTrait && !unit.traits.includes(effect.requiresActiveTrait)) return fail(`La unidad activa debe tener el rasgo ${effect.requiresActiveTrait}`)
            if (state.activation) {
                state.activation.nextAttackStrength = (state.activation.nextAttackStrength ?? 0) + (effect.strength ?? 2)
                if (effect.ignoreLos) state.activation.nextAttackIgnoreLos = true
            }
            return ok

        case 'faction_damage': {
            // Zeonic Devotion: cada unidad Zeon aliada hace 1 de daño a un enemigo a [Range 2] de ella
            // (choices = "unitId>hex"; las que no aparecen no hacen nada)
            const shots = (pick.choices ?? []).map(c => c.split('>'))
            if (new Set(shots.map(s => s[0])).size !== shots.length) return fail('Cada unidad dispara una vez')
            for (const [id, key] of shots) {
                const u = state.units[id]
                if (!u?.position || u.playerId !== playerId || (effect.trait && !u.traits.includes(effect.trait))) return fail(`Solo unidades ${effect.trait} aliadas`)
                const hex = state.board[key]
                if (!hex || !targetAt(state, key, playerId) || !withinRange(state, playerId, u.position, hex.coord, effect.range ?? 2)) return fail(`${u.name}: no hay un enemigo a [Range ${effect.range ?? 2}] en ese hex`)
            }
            for (const [id, key] of shots) damageAt(state, key, effect.amount ?? 1, playerId, id)
            return ok
        }

        case 'weapon_tl_discount':
            // Hyperspeed: el arma cuesta [Timeline -3] esta activación (mín. 1)
            if (!unit.weapons.some(w => w.name === effect.weapon)) return fail(`La unidad no tiene ${effect.weapon}`)
            if (state.activation) state.activation.tlDiscount = { ...state.activation.tlDiscount, [effect.weapon!]: effect.amount ?? 3 }
            return ok

        case 'damage_near_objective': {
            // Kycilia's Final Stand: 1 de daño a hasta dos enemigos a [Range 3] de un Objetivo que controlas
            const ids = [...new Set(pick.choices ?? (targetId ? [targetId] : []))]
            if (ids.length === 0 || ids.length > (effect.max ?? 2)) return fail(`Elige entre 1 y ${effect.max ?? 2} enemigos`)
            const mine = Object.values(state.board).filter(h => h.objectiveToken?.controlledBy === playerId)
            for (const id of ids) {
                const t = state.units[id]
                if (!t?.position || t.playerId === playerId) return fail('Solo unidades enemigas')
                if (!mine.some(h => withinRange(state, playerId, h.coord, t.position!, effect.range ?? 3))) return fail(`${t.name} no está a [Range ${effect.range ?? 3}] de un Objetivo que controles`)
            }
            for (const id of ids) damageUnit(state, id, effect.amount ?? 1)
            return ok
        }

        default:
            return fail('Efecto de carta no implementado')
    }
}

function unitById(state: GameState, id: string) {
    return state.units[id] ?? null
}

// ─── CARTAS RESPONSE ──────────────────────────────────────────────────────────

export function applyResponseCardEffect(
    state: GameState, playerId: PlayerId, effect: CardEffect, context: PendingResponse,
    rng: Rng, extra: { card?: TacticsCard; targetId?: string } = {},
): EffectResult {
    switch (effect.type) {
        // ── Deluxe Set 01 ──
        case 'move_after_enemy_move': {
            // Cowardly Reflex: "Guncannon Moves 3" (el jugador elige el hex con FOLLOW_UP)
            const ids = extra.card ? enemyMoveResponders(state, playerId, extra.card) : []
            const id = ids.find(x => x === extra.targetId) ?? ids[0]
            if (!id) return fail('Ninguna unidad puede usar esta carta')
            if (state.pendingFollowUp) return fail('Ya hay un movimiento pendiente')
            state.pendingFollowUp = { unitId: id, playerId, move: effect.amount ?? 3, weaponName: '', source: extra.card!.name }
            return ok
        }

        case 'status_after_noncombat': {
            // Colony Suppression: "After an enemy unit is dealt non-combat [Damage]: [Fracture] and [Slow] it."
            const ids = noncombatVictims(state, playerId)
            const id = ids.find(x => x === extra.targetId) ?? ids[0]
            if (!id) return fail('Ninguna unidad enemiga ha recibido daño que no sea de combate')
            addStatus(state, id, 'fracture')
            addStatus(state, id, 'slow')
            return ok
        }

        case 'reduce_incoming_damage': {
            // El daño ya se aplicó: se devuelve parcialmente.
            const defender = context.defenderUnitId ? state.units[context.defenderUnitId] : null
            if (!defender?.position) return fail('La unidad defensora ya no está en el tablero')
            defender.currentHp = Math.min(defender.maxHp, defender.currentHp + (effect.amount ?? 2))
            return ok
        }

        case 'counter_attack': {
            const defender = context.defenderUnitId ? state.units[context.defenderUnitId] : null
            const attacker = context.attackerUnitId ? state.units[context.attackerUnitId] : null
            if (!defender?.position) return fail('La unidad defensora ya no está en el tablero')
            if (!attacker?.position) return fail('El atacante ya no está en el tablero')
            const weapon = defender.weapons.find(w => gridDistance(defender.position!, attacker.position!) <= w.range)
            if (!weapon) return fail('El atacante está fuera del alcance de todas sus armas')
            let hits = 0
            for (const r of rollMany(rng, weapon.strength, `${defender.name} devuelve el ataque con ${weapon.name}`, defender.playerId)) {
                if (r !== 1 && r >= 4) hits++
            }
            damageUnit(state, attacker.id, hits, { combat: true })
            return ok
        }

        case 'gain_upgrade_after_rescue': {
            if (!context.rescuerUnitId) return fail('Sin contexto de rescate')
            gainUpgrade(state, context.rescuerUnitId, effect.upgradeType ?? 'shield')
            return ok
        }

        case 'retaliate_damage': {
            const defender = context.defenderUnitId ? state.units[context.defenderUnitId] : null
            const attacker = context.attackerUnitId ? state.units[context.attackerUnitId] : null
            if (!defender?.position) return fail('La unidad defensora no sobrevivió')
            if (!attacker?.position) return fail('El atacante ya no está en el tablero')
            damageUnit(state, attacker.id, effect.amount ?? 2, { source: defender.id })
            return ok
        }

        case 'gain_energy': {
            // Sayla's Encouragement tras daño fuera de un ataque: la unidad aliada dañada gana Energy
            const id = (context.damagedUnitIds ?? []).find(d => state.units[d]?.playerId === playerId && state.units[d].position)
            if (!id) return fail('Ninguna unidad aliada ha recibido daño')
            state.units[id].energy += effect.amount ?? 2
            return ok
        }

        case 'damage_on_adjacent_enemy': {
            const moved = context.movedUnitId ? state.units[context.movedUnitId] : null
            if (!moved?.position) return fail('La unidad enemiga ya no está en el tablero')
            damageUnit(state, moved.id, effect.amount ?? 3)
            return ok
        }

        default:
            return fail('Efecto de respuesta no implementado')
    }
}

// ─── ROBAR CARTAS ─────────────────────────────────────────────────────────────

export function drawCards(state: GameState, playerId: PlayerId, count: number): GameState {
    const newState = structuredClone(state)
    drawTactics(newState, playerId, count)
    return newState
}

export function hasAbilityType(state: GameState, unitId: string, type: string): number | null {
    const a = state.units[unitId]?.abilities.find(x => x.abilityData?.type === type)
    return a ? (a.abilityData?.amount ?? 1) : null
}

// Coloca (o recoloca) una RWS. Iśvara B Type "Beam Saber Drones": al
// desplegarse o recolocarse hace [Damage 1] a una unidad enemiga adyacente.
export function placeRws(state: GameState, rwsId: string, to: HexCoord, targetId?: string): void {
    const rws = state.rws[rwsId]
    rws.position = to
    pushLog(state, rws.owner, `${rws.name} se despliega en (${to.q},${to.r})`, 'ability', [hexKey(to)])
    if (rws.kind === 'isvara') {
        // "Deal [Damage 1] to an adjacent enemy unit": la elegida (targetId) o la primera
        const near = getNeighbors(to).map(hexKey).map(k => targetAt(state, k, rws.owner)).filter(t => t?.kind === 'unit').map(t => t!.id)
        const id = targetId && near.includes(targetId) ? targetId : near[0]
        if (id) damageUnit(state, id, 1, { source: rws.ownerUnitId })
    }
}

