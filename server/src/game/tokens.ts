// Fichas del tablero que no son unidades (Deluxe Set 01) y lo que ocurre cuando una
// unidad termina un movimiento:
//  • recoge el Upgrade / Energy del hex (Core Rulebook);
//  • Azure Fang: recoge la caja de suministros del hex (si no lleva ya una);
//  • Operation Gravedigger: en un Punto de Interacción recoge 2 Fusion Charges;
//  • si es enemiga de una Space Mine o Fusion Charge que tenga en su hex o al lado, la detona;
//  • si es un movimiento propio del jugador activo, apunta la unidad para la ventana de
//    Response del rival ("After an enemy ends its movement…", engine.openEnemyMoveWindow).
// MUTA el estado que recibe.
import type { GameState, HexCoord, PlayerId, FieldToken } from '../types'
import { hexKey, getNeighbors, gridDistance } from './hexGrid'
import { collectAt, damageUnit, destroyGarrison, pushLog } from './damage'
import { addStatus } from './effects'

export function tokensAt(state: GameState, key: string): FieldToken[] {
    return Object.values(state.tokens ?? {}).filter(t => hexKey(t.position) === key)
}

// Hex vacío para colocar una ficha: sin unidad, Garrison, RWS ni otra ficha
export function emptyForToken(state: GameState, key: string): boolean {
    const hex = state.board[key]
    if (!hex || hex.occupiedBy || hex.garrisonToken || hex.terrain === 'impassable') return false
    if (Object.values(state.rws ?? {}).some(r => r.position && hexKey(r.position) === key)) return false
    return tokensAt(state, key).length === 0
}

export function placeToken(state: GameState, kind: FieldToken['kind'], owner: PlayerId, sourceUnitId: string, at: HexCoord): FieldToken {
    state.tokens ??= {}
    let n = Object.keys(state.tokens).length + 1
    while (state.tokens[`${kind}_${n}`]) n++
    const token: FieldToken = { id: `${kind}_${n}`, kind, owner, sourceUnitId, position: at }
    state.tokens[token.id] = token
    return token
}

// Detona una Space Mine o una Fusion Charge: daño (no de combate) de la unidad que la
// colocó a cada enemigo en su hex o al lado. La mina vuelve a la reserva del Zaku
// Minelayer; la Fusion Charge sale de la partida (y además aplica Fracture).
export function detonate(state: GameState, tokenId: string): void {
    const t = state.tokens?.[tokenId]
    if (!t || (t.kind !== 'space_mine' && t.kind !== 'fusion_charge')) return
    delete state.tokens![tokenId]
    const owner = t.owner!
    const area = [hexKey(t.position), ...getNeighbors(t.position).map(hexKey)]
    const amount = t.kind === 'space_mine' ? 2 : 1
    const name = t.kind === 'space_mine' ? 'Space Mine' : 'Fusion Charge'
    pushLog(state, owner, `¡Detona una ${name}!`, 'ability', area.filter(k => state.board[k]))
    for (const k of area) {
        const hex = state.board[k]
        if (!hex) continue
        const occ = hex.occupiedBy ? state.units[hex.occupiedBy] : null
        if (occ && occ.playerId !== owner) {
            damageUnit(state, occ.id, amount, { source: t.sourceUnitId ?? undefined })
            if (t.kind === 'fusion_charge') addStatus(state, occ.id, 'fracture')
        } else if (!occ && hex.garrisonToken && hex.garrisonToken.owner !== owner) {
            destroyGarrison(state, k, owner)
        }
    }
    if (t.kind === 'space_mine' && t.sourceUnitId) {
        const src = state.units[t.sourceUnitId]
        if (src) src.supply = { ...src.supply, space_mine: (src.supply?.space_mine ?? 0) + 1 }
    }
}

export function unitEndedMovement(state: GameState, unitId: string, opts: { forced?: boolean } = {}): void {
    const unit = state.units[unitId]
    if (!unit?.position) return
    collectAt(state, unitId)
    pickCrate(state, unitId)
    const key = hexKey(unit.position)
    // Operation Gravedigger: Punto de Interacción → 2 Fusion Charges
    for (const t of tokensAt(state, key)) {
        if (t.kind !== 'interaction_point') continue
        delete state.tokens![t.id]
        unit.supply = { ...unit.supply, fusion_charge: (unit.supply?.fusion_charge ?? 0) + 2 }
        pushLog(state, unit.playerId, `${unit.name} recoge 2 Fusion Charges`, 'objective', [key])
    }
    // Space Mines y Fusion Charges enemigas en su hex o al lado
    const near = new Set([key, ...getNeighbors(unit.position).map(hexKey)])
    for (const t of Object.values(state.tokens ?? {})) {
        if ((t.kind === 'space_mine' || t.kind === 'fusion_charge') && t.owner !== unit.playerId && near.has(hexKey(t.position))) detonate(state, t.id)
    }
    if (!opts.forced && state.units[unitId].position && unit.playerId === state.activePlayerId) state.pendingEnemyMove = unitId
}

// ─── CAJAS DE SUMINISTROS (Azure Fang) ────────────────────────────────────────
// Los Objetivos son cajas: una unidad que acaba su acción en el hex la recoge (una
// como mucho), la suelta cuando quiere (DROP_CRATE), al hacer Dash, al ser empujada
// o atraída y al caer. Cada caja que lleva vale VP al final de cada fase.

export function pickCrate(state: GameState, unitId: string): void {
    const unit = state.units[unitId]
    if (!state.scenarioRules?.supplyCrates || !unit?.position || unit.carrying) return
    const hex = state.board[hexKey(unit.position)]
    const crate = hex?.objectiveToken
    if (!crate) return
    hex.objectiveToken = null
    unit.carrying = crate.id
    pushLog(state, unit.playerId, `${unit.name} recoge una caja de suministros`, 'objective', [hexKey(unit.position)])
}

export function dropCrate(state: GameState, unitId: string): void {
    const unit = state.units[unitId]
    if (!unit?.carrying || !unit.position) return
    const hex = state.board[hexKey(unit.position)]
    if (hex && !hex.objectiveToken) hex.objectiveToken = { id: unit.carrying, vpValue: state.scenarioRules?.supplyCrates?.vp ?? 5, controlledBy: null }
    pushLog(state, unit.playerId, `${unit.name} suelta su caja de suministros`, 'objective', [hexKey(unit.position)])
    unit.carrying = undefined
}

// Hexes vacíos a [Range N] con línea de visión donde `unitId` puede colocar una ficha
export function tokenDeployHexes(state: GameState, unitId: string, range: number, withinRange: (a: HexCoord, b: HexCoord) => boolean): string[] {
    const unit = state.units[unitId]
    if (!unit?.position) return []
    return Object.entries(state.board)
        .filter(([k, h]) => gridDistance(unit.position!, h.coord) <= range && emptyForToken(state, k) && withinRange(unit.position!, h.coord))
        .map(([k]) => k)
}
