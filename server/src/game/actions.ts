// Acciones de una activación (Core Rulebook v1.2, "Activating your Units").
// Cada apply* valida, trabaja sobre UNA copia del estado y la devuelve.
// El paso a la siguiente activación, las fases y el fin de partida los
// gestiona engine.ts.
import type { GameState, GameAction, PlayerId, HexCoord, AreaAim } from '../types'
import { hexKey, findPath, gridDistance, getNeighbors } from './hexGrid'
import { advanceToken } from './timeline'
import {
    moveOptionsFor, checkAttackTarget, checkAttackTargetWith, targetAt, baseOwnerAt, reachableFor,
    responseAbilityOptions, responseAbilityOptionsFor, challengeOptions, canPlayResponseCard, responseMatches, effectiveWeapon, withinRange,
} from './queries'
import { cloneState, pushLog } from './damage'
import {
    startAttack, rollD10, closeResponseWindow, isAttackResponse, canPlayAttackResponse, applyAttackResponse, applyResponseAbility, type Rng,
} from './combat'
import {
    applyCommandAbility, applyCardEffect, applyResponseCardEffect, collectTokens,
    triggerAfterDash, triggerAfterMove, adjacentEnemyKeys, rescueGarrison, abilityMove, type Choice,
} from './effects'
import { contestObjectives } from './victory'
import { dropCrate, emptyForToken, placeToken } from './tokens'
import { endActivation } from './activation'

export interface ActionResult {
    success: boolean
    newState?: GameState
    error?: string
}
const fail = (error: string): ActionResult => ({ success: false, error })

function validateTurn(state: GameState, unitId: string, playerId: PlayerId): string | null {
    if (state.phase !== 'phase1' && state.phase !== 'phase2') return 'La partida no está en juego'
    if (state.pendingResponse) return 'Esperando la respuesta del rival'
    if (state.activePlayerId !== playerId) return 'No es tu turno'
    if (state.activeUnitId !== unitId) return 'No es el turno de esta unidad'
    const unit = state.units[unitId]
    if (!unit) return 'Unidad no encontrada'
    if (unit.playerId !== playerId) return 'Esta unidad no es tuya'
    if (!state.activation || state.activation.unitId !== unitId) return 'La activación no ha empezado'
    return null
}

function requireOnBoard(state: GameState, unitId: string): string | null {
    return state.units[unitId].position ? null : 'La unidad está en la Reserva'
}

// La acción primaria (Attack, Dash, Energize, Rescue) es obligatoria y única.
function takePrimary(state: GameState): string | null {
    if (state.hasUsedPrimaryAction) return 'Ya usaste tu acción primaria en esta activación'
    state.hasUsedPrimaryAction = true
    return null
}

// ─── MOVIMIENTO ───────────────────────────────────────────────────────────────

function moveAlongPath(state: GameState, unitId: string, to: HexCoord, verb: string, playerId: PlayerId): void {
    const unit = state.units[unitId]
    const from = unit.position!
    const before = adjacentEnemyKeys(state, unitId)
    // Al salir de una Base ocupada (despliegue forzado) el hex sigue siendo de la otra unidad
    if (state.board[hexKey(from)].occupiedBy === unitId) state.board[hexKey(from)].occupiedBy = null
    state.board[hexKey(to)].occupiedBy = unitId
    unit.position = to
    state.activation!.moved = true
    collectTokens(state, unitId)
    pushLog(state, playerId, `${unit.name} ${verb} de (${from.q},${from.r}) a (${to.q},${to.r})`, 'move',
        [hexKey(from), hexKey(to)])
    triggerAfterMove(state, unitId, before)
}

export function applyAdvance(state: GameState, unitId: string, to: HexCoord, playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    if (state.activation!.advanced) return fail('Ya hiciste tu Advance en esta activación')

    const s = cloneState(state)
    const unit = s.units[unitId]
    s.activation!.advanced = true

    // Slow: el próximo Advance no mueve y se retira el estado.
    if (unit.statusEffects.some(e => e.type === 'slow')) {
        unit.statusEffects = unit.statusEffects.filter(e => e.type !== 'slow')
        pushLog(s, playerId, `${unit.name} está Slowed: su Advance no le mueve`, 'move')
        return { success: true, newState: s }
    }

    const path = findPath(unit.position!, to, s.board, moveOptionsFor(s, unitId, { kind: 'advance' }))
    if (!path) return fail('Movimiento no válido o fuera de alcance')
    s.activation!.mustAdvance = false
    moveAlongPath(s, unitId, to, 'avanzó', playerId)
    s.actionLog.push({ type: 'ADVANCE', unitId, to })
    openAdvanceResponseWindow(s, unitId, playerId)
    return { success: true, newState: s }
}

// Ventana Response del rival cuando una unidad termina un movimiento ("After an enemy
// ends its movement…"): cartas (Protective Shot, Cowardly Reflex, Zaku Ambush Tactics,
// Iron Grip de la demo) y habilidades (Reactive Fire). La lógica de qué se puede usar
// está en queries.ts (canPlayResponseCard / responseAbilityOptionsFor).
export function openAdvanceResponseWindow(s: GameState, unitId: string, playerId: PlayerId): void {
    const opponent: PlayerId = playerId === 'player1' ? 'player2' : 'player1'
    s.pendingEnemyMove = null
    if (!s.units[unitId]?.position || s.pendingResponse || s.pendingAttack) return
    const window = { trigger: 'after_enemy_advance' as const, forPlayerId: opponent, movedUnitId: unitId }
    const candidate: GameState = { ...s, pendingResponse: window }
    const playable = s.players[opponent].tactics.hand.some(c => canPlayResponseCard(candidate, opponent, c)) ||
        responseAbilityOptionsFor(s, opponent, window).length > 0
    if (playable) s.pendingResponse = window
}

export function applyDash(state: GameState, unitId: string, to: HexCoord, playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)

    const s = cloneState(state)
    // Un Dash a TL 0 concedido por un efecto es una acción adicional (no gasta la primaria).
    const free = s.activation!.freeDashes > 0
    if (free) s.activation!.freeDashes -= 1
    else {
        const e = takePrimary(s)
        if (e) return fail(e)
    }

    const unit = s.units[unitId]
    const path = findPath(unit.position!, to, s.board, moveOptionsFor(s, unitId, { kind: 'dash' }))
    if (!path) return fail('Dash no válido o fuera de alcance')
    dropCrate(s, unitId)   // Azure Fang: al hacer Dash suelta la caja donde estaba
    if (!free) s.timeline = advanceToken(s.timeline, unitId, 2)
    moveAlongPath(s, unitId, to, free ? 'hizo un Dash adicional' : 'hizo Dash', playerId)
    triggerAfterDash(s, unitId)
    s.actionLog.push({ type: 'DASH', unitId, to })
    openAdvanceResponseWindow(s, unitId, playerId)
    return { success: true, newState: s }
}

// ─── ENERGIZE ─────────────────────────────────────────────────────────────────

export function applyEnergize(state: GameState, unitId: string, playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId)
    if (err) return fail(err)
    const s = cloneState(state)
    const e = takePrimary(s)
    if (e) return fail(e)
    s.units[unitId].energy += 1
    s.timeline = advanceToken(s.timeline, unitId, 2)
    s.actionLog.push({ type: 'ENERGIZE', unitId })
    pushLog(s, playerId, `${s.units[unitId].name} se energizó (+1 Energy)`, 'ability')
    return { success: true, newState: s }
}

// ─── RESCUE ───────────────────────────────────────────────────────────────────

export function applyRescue(state: GameState, unitId: string, garrisonId: string, playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    const entry = Object.entries(state.board).find(([, h]) => h.garrisonToken?.id === garrisonId)
    if (!entry) return fail('Garrison no encontrada')
    const [key, hex] = entry
    if (hex.garrisonToken!.owner !== playerId) return fail('Solo puedes rescatar Garrisons aliadas')
    if (gridDistance(state.units[unitId].position!, hex.coord) > 1) return fail('La Garrison no está adyacente')

    const s = cloneState(state)
    const e = takePrimary(s)
    if (e) return fail(e)
    s.timeline = advanceToken(s.timeline, unitId, 2)
    rescueGarrison(s, unitId, key)
    s.actionLog.push({ type: 'RESCUE', unitId, garrisonId })

    const hasCard = s.players[playerId].tactics.hand.some(c =>
        c.type === 'response' && c.effectData?.trigger === 'after_rescue')
    if (hasCard) s.pendingResponse = { trigger: 'after_rescue', forPlayerId: playerId, rescuerUnitId: unitId }
    return { success: true, newState: s }
}

// ─── ATTACK ───────────────────────────────────────────────────────────────────

export interface AttackExtras {
    /** Arm Mega Particle Cannon: Energy que gasta antes de tirar por [Strength +2] cada una */
    spendEnergy?: number
    /** Saturated Fire (Oggo): enemigos adicionales del ataque */
    extraTargetIds?: string[]
}

// Ataque adicional concedido por una carta que puede usar esta unidad con esta arma contra ese objetivo
function extraAttackIndex(state: GameState, unitId: string, weaponTl: number, weaponName: string, targetKey: string): number {
    const targetId = state.board[targetKey]?.occupiedBy
    return (state.activation?.extraAttacks ?? []).findIndex(x => x.unitId === unitId &&
        (!x.weapon || x.weapon === weaponName) && (x.maxWeaponTl === undefined || weaponTl <= x.maxWeaponTl) &&
        (!x.targetId || x.targetId === targetId))
}

// Otra unidad aliada ataca durante esta activación (Three Man Team, Three-Pronged Assault)
function validateExtraTurn(state: GameState, unitId: string, playerId: PlayerId): string | null {
    if (state.phase !== 'phase1' && state.phase !== 'phase2') return 'La partida no está en juego'
    if (state.pendingResponse) return 'Esperando la respuesta del rival'
    if (state.activePlayerId !== playerId) return 'No es tu turno'
    const unit = state.units[unitId]
    if (!unit || unit.playerId !== playerId) return 'Esta unidad no es tuya'
    if (!state.activation?.extraAttacks?.some(x => x.unitId === unitId)) return 'No es el turno de esta unidad'
    return null
}

function attackAt(
    state: GameState, unitId: string, weaponIndex: number, targetKey: string, playerId: PlayerId, rng: Rng, aim?: AreaAim, extras: AttackExtras = {},
): ActionResult {
    const isActive = state.activeUnitId === unitId
    const err = (isActive ? validateTurn(state, unitId, playerId) : validateExtraTurn(state, unitId, playerId)) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    const unit = state.units[unitId]
    const base = unit.weapons[weaponIndex]
    if (!base) return fail('Arma no encontrada')
    const extraIdx = extraAttackIndex(state, unitId, base.tlCost, base.name, targetKey)
    if (!isActive && extraIdx === -1) return fail('Ese ataque adicional no se puede hacer con esta arma o contra ese objetivo')
    const weapon = effectiveWeapon(state, unitId, base)
    if (weapon.energyCost && unit.energy < weapon.energyCost) return fail('No hay suficiente Energy')

    const check = checkAttackTargetWith(state, unitId, weapon, targetKey, aim)
    if (!check.ok) return fail(check.reason!)

    // Arm Mega Particle Cannon: "Once per attack, this unit may spend up to [Energy 1] to gain [Strength +2]"
    const spend = extras.spendEnergy ?? 0
    const boost = weapon.effectData?.type === 'energy_for_strength' ? weapon.effectData : null
    if (spend && (!boost || !Number.isInteger(spend) || spend < 0 || spend > (boost.max ?? 1))) return fail('Esa arma no permite gastar esa Energy')
    if (spend > unit.energy) return fail('No hay suficiente Energy')
    // Saturated Fire: enemigos adicionales a [Range 3] de la unidad
    const extraKeys: string[] = []
    const extra = state.activation?.extraTargets?.[base.name]
    for (const id of extras.extraTargetIds ?? []) {
        const t = state.units[id]
        if (!extra || extraKeys.length >= extra.count) return fail('Esta arma no puede atacar a más enemigos')
        if (!t?.position || t.playerId === playerId) return fail('Objetivo adicional no válido')
        const key = hexKey(t.position)
        if (key === targetKey || extraKeys.includes(key)) return fail('Elige enemigos distintos')
        if (!withinRange(state, playerId, unit.position!, t.position, extra.range)) return fail(`El objetivo adicional debe estar a [Range ${extra.range}]`)
        extraKeys.push(key)
    }

    const s = cloneState(state)
    const act = s.activation!
    const freeIdx = isActive ? act.freeAttacks.indexOf(weaponIndex) : -1
    if (freeIdx !== -1) act.freeAttacks.splice(freeIdx, 1)
    else if (extraIdx !== -1 && (!isActive || act.extraAttacks![extraIdx].weapon || s.hasUsedPrimaryAction)) {
        // Ataque adicional de una carta: paga su propio TL y no gasta la acción primaria
        const [x] = act.extraAttacks!.splice(extraIdx, 1)
        s.timeline = advanceToken(s.timeline, unitId, x.tl)
        pushLog(s, playerId, `${unit.name} hace un ataque adicional (${x.source})`, 'attack')
    } else {
        const e = takePrimary(s)
        if (e) return fail(e)
        // el TL se paga al declarar; Hyperspeed lo rebaja (mín. 1)
        const discount = act.tlDiscount?.[base.name] ?? 0
        s.timeline = advanceToken(s.timeline, unitId, discount ? Math.max(1, weapon.tlCost - discount) : weapon.tlCost)
    }
    if (weapon.energyCost) s.units[unitId].energy -= weapon.energyCost
    if (spend) s.units[unitId].energy -= spend
    if (isActive) act.nextAttackIgnoreLos = false

    const target = targetAt(s, targetKey, playerId)!
    if (isActive) act.attacksMade.push(weaponIndex)
    s.actionLog.push(target.kind === 'unit'
        ? { type: 'ATTACK', unitId, weaponIndex, targetId: target.id }
        : target.kind === 'rws'
            ? { type: 'ATTACK_RWS', unitId, weaponIndex, rwsId: target.id }
            : { type: 'ATTACK_GARRISON', unitId, weaponIndex, garrisonId: target.id })
    startAttack(s, unitId, weapon, targetKey, rng, { aim, bonusStrength: spend * (boost?.amount ?? 2), extraKeys })
    return { success: true, newState: s }
}

export function applyAttack(
    state: GameState, unitId: string, weaponIndex: number, targetId: string, playerId: PlayerId, rng: Rng = rollD10, aim?: AreaAim, extras: AttackExtras = {},
): ActionResult {
    const target = state.units[targetId]
    if (!target) return fail('Objetivo no encontrado')
    if (!target.position) return fail('El objetivo está en la Reserva')
    if (target.playerId === playerId) return fail('No puedes atacar unidades aliadas')
    return attackAt(state, unitId, weaponIndex, hexKey(target.position), playerId, rng, aim, extras)
}

export function applyAttackRws(
    state: GameState, unitId: string, weaponIndex: number, rwsId: string, playerId: PlayerId, rng: Rng = rollD10,
): ActionResult {
    const rws = state.rws?.[rwsId]
    if (!rws?.position) return fail('RWS no encontrado')
    if (rws.owner === playerId) return fail('No puedes atacar tus propias RWS')
    return attackAt(state, unitId, weaponIndex, hexKey(rws.position), playerId, rng)
}

export function applyAttackGarrison(
    state: GameState, unitId: string, weaponIndex: number, garrisonId: string, playerId: PlayerId, rng: Rng = rollD10,
): ActionResult {
    const entry = Object.entries(state.board).find(([, h]) => h.garrisonToken?.id === garrisonId)
    if (!entry) return fail('Garrison no encontrada')
    if (entry[1].garrisonToken!.owner === playerId) return fail('No puedes atacar tus propias Garrisons')
    return attackAt(state, unitId, weaponIndex, entry[0], playerId, rng)
}

// ─── HABILIDADES COMMAND ──────────────────────────────────────────────────────
// Cada Command se usa como máximo una vez por activación. No gasta la acción
// primaria; paga Energy (y TL si la habilidad lo indica).

export function applyUseAbility(
    state: GameState, unitId: string, abilityIndex: number, playerId: PlayerId,
    targetId?: string, targetHex?: HexCoord, rng: Rng = rollD10, pick: Choice = {},
): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    const unit = state.units[unitId]
    const ability = unit.abilities[abilityIndex]
    if (!ability) return fail('Habilidad no encontrada')
    if (ability.type !== 'CMD') return fail('Solo se pueden activar habilidades Command')
    if (!ability.abilityData) return fail(`"${ability.name}" aún no está implementada`)
    if (state.activation!.usedCommands.includes(abilityIndex)) return fail('Ya usaste esa habilidad en esta activación')
    const energyCost = ability.energyCost ?? 0
    if (unit.energy < energyCost) return fail('Energy insuficiente')

    const s = cloneState(state)
    const res = applyCommandAbility(s, unitId, abilityIndex, playerId, targetId, targetHex, rng, pick)
    if (!res.success) return fail(res.error!)
    s.activation!.usedCommands.push(abilityIndex)
    s.units[unitId].energy -= energyCost
    if (ability.tlCost) s.timeline = advanceToken(s.timeline, unitId, ability.tlCost)
    s.actionLog.push({ type: 'USE_ABILITY', unitId, abilityIndex, targetId, targetHex })
    if (s.units[unitId].position && hexKey(s.units[unitId].position!) !== hexKey(unit.position!)) openAdvanceResponseWindow(s, unitId, playerId)
    pushLog(s, playerId, `${unit.name} usó "${ability.name}"`, 'ability')
    return { success: true, newState: s }
}

// ─── CARTAS DE TACTICS ────────────────────────────────────────────────────────
// Máximo una carta por activación. Las Command no gastan la acción primaria.

export function applyPlayCard(
    state: GameState, unitId: string, cardId: string, playerId: PlayerId,
    targetId?: string, targetHex?: HexCoord, rng: Rng = rollD10, pick: Choice = {},
): ActionResult {
    const err = validateTurn(state, unitId, playerId)
    if (err) return fail(err)
    if (state.activation!.cardPlayed) return fail('Solo puedes jugar una carta por activación')
    const hand = state.players[playerId].tactics.hand
    const card = hand.find(c => c.id === cardId)
    if (!card) return fail('La carta no está en tu mano')
    if (card.type === 'response') return fail('Las cartas Response se juegan cuando se cumple su condición')
    if (card.signature && card.signature !== state.units[unitId].signature) {
        return fail(`Solo la unidad "${card.signature}" puede jugar esta carta`)
    }
    if (!card.effectData && card.type !== 'attack') return fail(`"${card.name}" aún no está implementada`)

    const s = cloneState(state)
    let attackKey: string | null = null
    if (card.type === 'attack') {
        // Carta Attack: sustituye al ataque primario y ataca con el arma de la carta.
        if (!card.weapon) return fail(`"${card.name}" no tiene arma definida`)
        const e = takePrimary(s)
        if (e) return fail(e)
        const unitPos = s.units[unitId].position
        if (!unitPos) return fail('La unidad está en la Reserva')
        const target = targetId ? s.units[targetId] : null
        const rwsTarget = targetId ? s.rws?.[targetId] : undefined
        attackKey = target?.position ? hexKey(target.position)
            : rwsTarget?.position ? hexKey(rwsTarget.position)
            : Object.entries(s.board).find(([, h]) => h.garrisonToken?.id === targetId)?.[0] ?? null
        if (!attackKey) return fail('Elige un objetivo para el ataque')
        const check = checkAttackTargetWith(s, unitId, card.weapon, attackKey, pick.aim)
        if (!check.ok) return fail(check.reason!)
        s.timeline = advanceToken(s.timeline, unitId, card.weapon.tlCost)
    } else {
        const res = applyCardEffect(s, playerId, unitId, card.effectData!, targetId, targetHex, pick)
        if (!res.success) return fail(res.error!)
    }
    if (card.tlCost) s.timeline = advanceToken(s.timeline, unitId, card.tlCost)
    const tactics = s.players[playerId].tactics
    tactics.hand = tactics.hand.filter(c => c.id !== cardId)
    tactics.discarded.push(card)
    s.activation!.cardPlayed = true
    s.actionLog.push({ type: 'PLAY_CARD', unitId, cardId, targetId, targetHex })
    pushLog(s, playerId, `${s.players[playerId].name} jugó "${card.name}"`, 'card')
    if (attackKey && card.weapon) startAttack(s, unitId, card.weapon, attackKey, rng, { aim: pick.aim })
    const before = state.units[unitId].position
    const after = s.units[unitId].position
    if (before && after && hexKey(before) !== hexKey(after)) openAdvanceResponseWindow(s, unitId, playerId)
    return { success: true, newState: s }
}

// ─── DELUXE SET 01: CAJAS Y FUSION CHARGES ───────────────────────────────────

// Azure Fang: "Units may drop supply crates at any time." (la unidad activa, en su activación)
export function applyDropCrate(state: GameState, unitId: string, playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    if (!state.units[unitId].carrying) return fail('Esta unidad no lleva ninguna caja')
    const s = cloneState(state)
    dropCrate(s, unitId)
    s.actionLog.push({ type: 'DROP_CRATE', unitId })
    return { success: true, newState: s }
}

// Operation Gravedigger: una unidad con Fusion Charges gana "[Command] Place up to 2 Fusion
// Charges on empty hexes within [Range 3]." Command: una vez por activación, sin acción primaria.
export const PLACE_CHARGES_COMMAND = -1
export function applyPlaceCharges(state: GameState, unitId: string, hexes: HexCoord[], playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    const unit = state.units[unitId]
    const left = unit.supply?.fusion_charge ?? 0
    if (state.activation!.usedCommands.includes(PLACE_CHARGES_COMMAND)) return fail('Ya colocaste Fusion Charges en esta activación')
    const keys = [...new Set((Array.isArray(hexes) ? hexes : []).map(hexKey))]
    if (keys.length === 0 || keys.length > 2) return fail('Elige 1 o 2 hexes')
    if (keys.length > left) return fail('No le quedan Fusion Charges')
    for (const k of keys) {
        if (!state.board[k] || !emptyForToken(state, k)) return fail(`El hex ${k} no está vacío`)
        if (!withinRange(state, playerId, unit.position!, state.board[k].coord, 3)) return fail(`El hex ${k} está fuera de alcance o sin línea de visión`)
    }
    const s = cloneState(state)
    for (const k of keys) placeToken(s, 'fusion_charge', playerId, unitId, s.board[k].coord)
    s.units[unitId].supply = { ...s.units[unitId].supply, fusion_charge: left - keys.length }
    s.activation!.usedCommands.push(PLACE_CHARGES_COMMAND)
    s.actionLog.push({ type: 'PLACE_CHARGES', unitId, hexes })
    pushLog(s, playerId, `${unit.name} coloca ${keys.length} Fusion Charge${keys.length > 1 ? 's' : ''}`, 'ability', keys)
    return { success: true, newState: s }
}

// ─── FIN DE ACTIVACIÓN ────────────────────────────────────────────────────────

export function applyEndActivation(state: GameState, unitId: string, playerId: PlayerId): ActionResult {
    const err = validateTurn(state, unitId, playerId)
    if (err) return fail(err)
    if (!state.hasUsedPrimaryAction) {
        return fail('Debes hacer una acción primaria (Atacar, Dash, Energize o Rescue) antes de terminar')
    }
    const unit = state.units[unitId]
    // Ninguna unidad puede terminar su activación sobre una Base (si aún puede moverse).
    if (unit.position && baseOwnerAt(state, hexKey(unit.position)) !== null && !state.activation!.advanced &&
        reachableFor(state, unitId, { kind: 'advance' }).size > 0) {
        return fail('No puedes terminar la activación sobre la Base: haz Advance a otro hex')
    }

    const s = cloneState(state)
    s.actionLog.push({ type: 'END_ACTIVATION', unitId })
    pushLog(s, playerId, `${unit.name} terminó su activación`, 'end')
    contestObjectives(s, unitId)
    return { success: true, newState: endActivation(s) }
}

// ─── RESPONSE ─────────────────────────────────────────────────────────────────

export function applyPlayResponse(state: GameState, cardId: string, playerId: PlayerId, rng: Rng = rollD10, targetId?: string): ActionResult {
    const pending = state.pendingResponse
    if (!pending || pending.forPlayerId !== playerId) return fail('No hay ventana de respuesta para ti')
    const card = state.players[playerId].tactics.hand.find(c => c.id === cardId)
    if (!card) return fail('La carta no está en tu mano')
    if (card.type !== 'response') return fail('Solo puedes usar cartas Response')
    if (!card.effectData || !responseMatches(card.effectData, pending.trigger)) return fail('Esta carta no responde a lo que acaba de pasar')
    if (!canPlayResponseCard(state, playerId, card)) return fail('No cumples las condiciones de esta carta')

    const s = cloneState(state)
    if (pending.trigger !== 'after_damage' && isAttackResponse(card.effectData, s)) {
        if (!canPlayAttackResponse(s, playerId, card, pending.trigger)) return fail('No cumples las condiciones de esta carta')
        const err = applyAttackResponse(s, playerId, card, rng, targetId)
        if (err) return fail(err)
    } else {
        const res = applyResponseCardEffect(s, playerId, card.effectData, pending, rng, { card, targetId })
        if (!res.success) return fail(res.error!)
    }
    const tactics = s.players[playerId].tactics
    tactics.hand = tactics.hand.filter(c => c.id !== cardId)
    tactics.discarded.push(card)
    if (playerId === s.activePlayerId && s.activation) s.activation.cardPlayed = true
    s.actionLog.push({ type: 'PLAY_RESPONSE', cardId })
    pushLog(s, playerId, `${s.players[playerId].name} respondió con "${card.name}"`, 'card')
    // Se puede combinar con habilidades Response al mismo momento: la ventana sigue si quedan
    if (s.pendingResponse && responseAbilityOptions(s, playerId).length === 0) closeResponseWindow(s, rng)
    return { success: true, newState: s }
}

// Movimiento y ataque pendientes de Iron-Blooded Tenacity ("Moves 2 and makes a
// Rex Claws attack at [Timeline 0]"): los dos son opcionales.
export function applyFollowUp(state: GameState, to: HexCoord | null, targetId: string | null, playerId: PlayerId, rng: Rng = rollD10): ActionResult {
    const fu = state.pendingFollowUp
    if (!fu) return fail('No hay ninguna acción pendiente')
    if (fu.playerId !== playerId) return fail('Le toca elegir al rival')
    if (state.pendingAttack || state.pendingResponse) return fail('Aún se está resolviendo el ataque')
    const s = cloneState(state)
    s.pendingFollowUp = null
    const unit = s.units[fu.unitId]
    if (!unit?.position) return { success: true, newState: s }
    if (to) {
        const moved = abilityMove(s, unit.id, fu.move, to, true)
        if (!moved.success) return fail(moved.error ?? 'Destino no alcanzable')
        pushLog(s, playerId, `${unit.name} se mueve (${fu.source})`, 'move', [hexKey(to)])
    }
    if (targetId) {
        const weapon = unit.weapons.find(w => w.name === fu.weaponName)
        const target = s.units[targetId] ?? null
        const key = target?.position ? hexKey(target.position) : null
        if (!weapon || !key) return fail('Objetivo no válido')
        const check = checkAttackTargetWith(s, unit.id, weapon, key)
        if (!check.ok) return fail(check.reason ?? 'Objetivo no válido')
        pushLog(s, playerId, `${unit.name} ataca con ${weapon.name} a Timeline 0 (${fu.source})`, 'attack', [key])
        startAttack(s, unit.id, weapon, key, rng)
    }
    return { success: true, newState: s }
}

export function applyPassResponse(state: GameState, playerId: PlayerId, rng: Rng = rollD10): ActionResult {
    if (!state.pendingResponse || state.pendingResponse.forPlayerId !== playerId) return fail('No hay ventana de respuesta para ti')
    const s = cloneState(state)
    // Pasar una ventana no se registra: llenaba el registro de líneas sin información (H16)
    closeResponseWindow(s, rng)
    return { success: true, newState: s }
}

// ─── HABILIDADES RESPONSE DE UNIDAD ───────────────────────────────────────────
// Las decide el jugador en la ventana de su momento (Challenge, Toss Away,
// Inspiring Presence, Permet Burst, Psycho-Frame, Coordinated Payload, Stunning
// Shot, Lockdown, Blitzing Slash, Char Kick). Pagan su Energy al usarse.

export function applyUseResponseAbility(
    state: GameState, unitId: string, abilityIndex: number, playerId: PlayerId, rng: Rng = rollD10,
    pick: { targetId?: string; choice?: string } = {},
): ActionResult {
    if (!state.pendingResponse || state.pendingResponse.forPlayerId !== playerId) return fail('No hay ventana de respuesta para ti')
    const opt = responseAbilityOptions(state, playerId).find(o => o.unitId === unitId && o.abilityIndex === abilityIndex)
    if (!opt) return fail('Esa habilidad no se puede usar ahora')
    const s = cloneState(state)
    const unit = s.units[unitId]
    const ability = unit.abilities[abilityIndex]
    unit.energy -= ability.energyCost ?? 0
    s.pendingResponse!.used = [...(s.pendingResponse!.used ?? []), `${unitId}:${abilityIndex}`]
    const err = applyResponseAbility(s, unitId, abilityIndex, opt, pick, rng)
    if (err) return fail(err)
    pushLog(s, playerId, `${unit.name} usa "${ability.name}"${ability.energyCost ? ` (−${ability.energyCost} Energy)` : ''}`, 'ability')
    s.actionLog.push({ type: 'USE_RESPONSE_ABILITY', unitId, abilityIndex, ...pick })
    // Se puede combinar con otra respuesta al mismo momento; si ya no queda nada, se cierra
    const hand = s.players[playerId].tactics.hand
    if (responseAbilityOptions(s, playerId).length === 0 && !hand.some(c => canPlayResponseCard(s, playerId, c))) closeResponseWindow(s, rng)
    return { success: true, newState: s }
}

// ─── PREFERENCIAS ─────────────────────────────────────────────────────────────
// Activa o desactiva el uso automático de las Response con coste de Energy de
// una unidad propia. Se puede cambiar en cualquier momento.
export function applySetAutoResponses(state: GameState, unitId: string, enabled: boolean, playerId: PlayerId): ActionResult {
    const unit = state.units[unitId]
    if (!unit || unit.playerId !== playerId) return fail('Esa unidad no es tuya')
    const s = cloneState(state)
    s.units[unitId].autoResponses = enabled
    return { success: true, newState: s }
}

// ─── DISPATCHER ───────────────────────────────────────────────────────────────

const OFF_TURN_ACTIONS = new Set<GameAction['type']>(['PLAY_RESPONSE', 'PASS_RESPONSE', 'USE_RESPONSE_ABILITY', 'SET_AUTO_RESPONSES', 'FOLLOW_UP'])

export function applyAction(state: GameState, action: GameAction, playerId: PlayerId, rng: Rng = rollD10): ActionResult {
    // Desplegada en una Base ocupada: lo primero es salir con Advance
    if (state.activation?.mustAdvance && action.type !== 'ADVANCE' && !OFF_TURN_ACTIONS.has(action.type)) {
        return fail('Te has desplegado en una Base ocupada: primero haz Advance a un hex libre')
    }
    switch (action.type) {
        case 'ADVANCE': return applyAdvance(state, action.unitId, action.to, playerId)
        case 'ATTACK': return applyAttack(state, action.unitId, action.weaponIndex, action.targetId, playerId, rng, action.aim, action)
        case 'ATTACK_GARRISON': return applyAttackGarrison(state, action.unitId, action.weaponIndex, action.garrisonId, playerId, rng)
        case 'ATTACK_RWS': return applyAttackRws(state, action.unitId, action.weaponIndex, action.rwsId, playerId, rng)
        case 'DASH': return applyDash(state, action.unitId, action.to, playerId)
        case 'ENERGIZE': return applyEnergize(state, action.unitId, playerId)
        case 'RESCUE': return applyRescue(state, action.unitId, action.garrisonId, playerId)
        case 'USE_ABILITY': return applyUseAbility(state, action.unitId, action.abilityIndex, playerId, action.targetId, action.targetHex, rng, action)
        case 'PLAY_CARD': return applyPlayCard(state, action.unitId, action.cardId, playerId, action.targetId, action.targetHex, rng, action)
        case 'SET_AUTO_RESPONSES': return applySetAutoResponses(state, action.unitId, action.enabled, playerId)
        case 'USE_RESPONSE_ABILITY': return applyUseResponseAbility(state, action.unitId, action.abilityIndex, playerId, rng, { targetId: action.targetId, choice: action.choice })
        case 'END_ACTIVATION': return applyEndActivation(state, action.unitId, playerId)
        case 'PLAY_RESPONSE': return applyPlayResponse(state, action.cardId, playerId, rng, action.targetId)
        case 'PASS_RESPONSE': return applyPassResponse(state, playerId, rng)
        case 'FOLLOW_UP': return applyFollowUp(state, action.to, action.targetId, playerId, rng)
        case 'DROP_CRATE': return applyDropCrate(state, action.unitId, playerId)
        case 'PLACE_CHARGES': return applyPlaceCharges(state, action.unitId, action.hexes, playerId)
        default: return fail('Acción desconocida')
    }
}
