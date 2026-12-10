// Acciones de una activación (Core Rulebook v1.2, "Activating your Units").
// Cada apply* valida, trabaja sobre UNA copia del estado y la devuelve.
// El paso a la siguiente activación, las fases y el fin de partida los
// gestiona engine.ts.
import type { GameState, GameAction, PlayerId, HexCoord, AreaAim } from '../types'
import { hexKey, findPath, gridDistance, getNeighbors } from './hexGrid'
import { advanceToken } from './timeline'
import {
    moveOptionsFor, checkAttackTarget, checkAttackTargetWith, targetAt, baseOwnerAt, reachableFor,
    responseAbilityOptions, challengeOptions, canPlayResponseCard, responseMatches,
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

// Ventana Response del rival cuando una unidad termina un movimiento:
// Iron Grip (demo, enemigo adyacente) y Protective Shot (enemigo a 3 hexes).
export function openAdvanceResponseWindow(s: GameState, unitId: string, playerId: PlayerId): void {
    const opponent: PlayerId = playerId === 'player1' ? 'player2' : 'player1'
    const pos = s.units[unitId].position
    if (!pos || s.pendingResponse) return
    const candidate: GameState = { ...s, pendingResponse: { trigger: 'after_enemy_advance', forPlayerId: opponent, movedUnitId: unitId } }
    const adjacentToOpponent = getNeighbors(pos).some(n => {
        const occ = s.board[hexKey(n)]?.occupiedBy
        return occ && s.units[occ]?.playerId === opponent
    })
    const playable = s.players[opponent].tactics.hand.some(c => {
        if (c.type !== 'response' || c.effectData?.trigger !== 'after_enemy_advance') return false
        if (c.effectData.type === 'protective_shot') return canPlayResponseCard(candidate, opponent, c)
        return adjacentToOpponent
    })
    if (playable) s.pendingResponse = candidate.pendingResponse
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

function attackAt(
    state: GameState, unitId: string, weaponIndex: number, targetKey: string, playerId: PlayerId, rng: Rng, aim?: AreaAim,
): ActionResult {
    const err = validateTurn(state, unitId, playerId) ?? requireOnBoard(state, unitId)
    if (err) return fail(err)
    const unit = state.units[unitId]
    const weapon = unit.weapons[weaponIndex]
    if (!weapon) return fail('Arma no encontrada')
    if (weapon.energyCost && unit.energy < weapon.energyCost) return fail('No hay suficiente Energy')

    const check = checkAttackTargetWith(state, unitId, weapon, targetKey, aim)
    if (!check.ok) return fail(check.reason!)

    const s = cloneState(state)
    const act = s.activation!
    const freeIdx = act.freeAttacks.indexOf(weaponIndex)
    if (freeIdx !== -1) act.freeAttacks.splice(freeIdx, 1)
    else {
        const e = takePrimary(s)
        if (e) return fail(e)
        s.timeline = advanceToken(s.timeline, unitId, weapon.tlCost)   // el TL se paga al declarar
    }
    if (weapon.energyCost) s.units[unitId].energy -= weapon.energyCost

    const target = targetAt(s, targetKey, playerId)!
    act.attacksMade.push(weaponIndex)
    s.actionLog.push(target.kind === 'unit'
        ? { type: 'ATTACK', unitId, weaponIndex, targetId: target.id }
        : target.kind === 'rws'
            ? { type: 'ATTACK_RWS', unitId, weaponIndex, rwsId: target.id }
            : { type: 'ATTACK_GARRISON', unitId, weaponIndex, garrisonId: target.id })
    startAttack(s, unitId, weapon, targetKey, rng, { aim })
    return { success: true, newState: s }
}

export function applyAttack(
    state: GameState, unitId: string, weaponIndex: number, targetId: string, playerId: PlayerId, rng: Rng = rollD10, aim?: AreaAim,
): ActionResult {
    const target = state.units[targetId]
    if (!target) return fail('Objetivo no encontrado')
    if (!target.position) return fail('El objetivo está en la Reserva')
    if (target.playerId === playerId) return fail('No puedes atacar unidades aliadas')
    return attackAt(state, unitId, weaponIndex, hexKey(target.position), playerId, rng, aim)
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

export function applyPlayResponse(state: GameState, cardId: string, playerId: PlayerId, rng: Rng = rollD10): ActionResult {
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
        const err = applyAttackResponse(s, playerId, card, rng)
        if (err) return fail(err)
    } else {
        const res = applyResponseCardEffect(s, playerId, card.effectData, pending, rng)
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
        case 'ATTACK': return applyAttack(state, action.unitId, action.weaponIndex, action.targetId, playerId, rng, action.aim)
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
        case 'PLAY_RESPONSE': return applyPlayResponse(state, action.cardId, playerId, rng)
        case 'PASS_RESPONSE': return applyPassResponse(state, playerId, rng)
        case 'FOLLOW_UP': return applyFollowUp(state, action.to, action.targetId, playerId, rng)
        default: return fail('Acción desconocida')
    }
}
