// Sandbox de pruebas: partida en la que un jugador lleva los dos bandos y puede
// cambiar cualquier cosa (posiciones, HP, Upgrades, estados, Timeline, tablero,
// manos, dados) para probar una regla, una habilidad o una carta concreta.
// Las acciones de juego siguen pasando por el motor (processAction); aquí solo
// están los cambios del editor. Cada función trabaja sobre una copia.
import type { GameState, PlayerId, SandboxEdit, Timeline } from '../types'
import { hexKey } from './hexGrid'
import { cloneState, pushLog, reactivateShields } from './damage'
import { newActivation, beginActivation, endActivation, startGame } from './activation'
import { createServerGame, rwsForUnit } from './createServerGame'
import { loadUnitCatalog, loadTacticsCatalog, buildUnit } from './catalog'
import { contestObjectives } from './victory'

export const SANDBOX_VERSION = 1

export interface SandboxScenario {
    version: number
    state: GameState
}

// Partida nueva del sandbox: cualquier unidad (de 1 a 8 por bando, repetidas o no),
// sin setup y con las manos vacías (se llenan con set_hand).
export function createSandboxGame(p1: string[], p2: string[], mapId = 'DemoMap', names: [string, string] = ['Azul', 'Rojo']): GameState | { error: string } {
    const catalog = loadUnitCatalog()
    for (const side of [p1, p2]) {
        if (!Array.isArray(side) || side.length < 1 || side.length > 8) return { error: 'Cada bando necesita entre 1 y 8 unidades' }
        const bad = side.find(id => !catalog.some(c => c.cardId === id))
        if (bad) return { error: `Unidad desconocida: ${bad}` }
    }
    const g = createServerGame(names[0], names[1], p1, p2, [], [], { mapId })
    for (const p of ['player1', 'player2'] as const) g.players[p].tactics = { deck: [], hand: [], discarded: [], usedResponseThisTurn: false }
    g.sandbox = { dice: [], manualDice: false }
    return startGame(g)
}

const fail = (error: string) => ({ error })

function isPlayer(p: unknown): p is PlayerId {
    return p === 'player1' || p === 'player2'
}

// Hex donde se puede colocar una unidad o una RWS: existe y no tiene unidad, Garrison ni RWS
function freeForPlacement(s: GameState, key: string, exceptUnit?: string): string | null {
    const hex = s.board[key]
    if (!hex) return 'Ese hex no está en el tablero'
    if (hex.occupiedBy && hex.occupiedBy !== exceptUnit) return 'Ya hay una unidad en ese hex'
    if (hex.garrisonToken) return 'Hay una Garrison en ese hex'
    if (Object.values(s.rws ?? {}).some(r => r.position && hexKey(r.position) === key)) return 'Hay una RWS en ese hex'
    return null
}

function removeToken(t: Timeline, unitId: string): Timeline {
    return { ...t, slots: t.slots.map(sl => ({ ...sl, tokens: sl.tokens.filter(x => x.unitId !== unitId) })) }
}

function clearPending(s: GameState): void {
    s.pendingAttack = null
    s.pendingResponse = null
    s.pendingForcedMove = null
    s.pendingFollowUp = null
    s.pendingDice = null
    s.responseQueue = []
    s.pendingMoved = null
    s.pendingDamaged = []
}

export function applySandboxEdit(state: GameState, edit: SandboxEdit): { state: GameState } | { error: string } {
    if (!state.sandbox) return fail('Esta partida no es un sandbox')
    if (!edit || typeof edit !== 'object') return fail('Cambio no válido')
    const s = cloneState(state)
    const unitOf = (id: unknown) => (typeof id === 'string' ? s.units[id] : undefined)
    const log = (msg: string) => pushLog(s, s.activePlayerId, `[Sandbox] ${msg}`, 'end')

    switch (edit.op) {
        case 'move_unit': {
            const u = unitOf(edit.unitId)
            if (!u) return fail('Unidad no encontrada')
            if (u.position && s.board[hexKey(u.position)]?.occupiedBy === u.id) s.board[hexKey(u.position)].occupiedBy = null
            if (!edit.to) {
                u.position = null
                for (const r of Object.values(s.rws)) if (r.ownerUnitId === u.id) r.position = null
                log(`${u.name} pasa a la Reserva`)
                break
            }
            const key = hexKey(edit.to)
            const err = freeForPlacement(s, key, u.id)
            if (err) return fail(err)
            s.board[key].occupiedBy = u.id
            u.position = s.board[key].coord
            log(`${u.name} se coloca en ${key}`)
            break
        }
        case 'set_unit': {
            const u = unitOf(edit.unitId)
            if (!u) return fail('Unidad no encontrada')
            if (edit.hp !== undefined) {
                if (!Number.isInteger(edit.hp) || edit.hp < 1 || edit.hp > u.maxHp) return fail(`HP entre 1 y ${u.maxHp}`)
                u.currentHp = edit.hp
            }
            if (edit.energy !== undefined) {
                if (!Number.isInteger(edit.energy) || edit.energy < 0 || edit.energy > 20) return fail('Energy entre 0 y 20')
                u.energy = edit.energy
            }
            if (edit.upgrades) {
                const n = (k: 'attack' | 'movement' | 'shield') => edit.upgrades![k] ?? u.upgrades.filter(x => x.type === k).length
                const counts = { attack: n('attack'), movement: n('movement'), shield: n('shield') }
                if (Object.values(counts).some(c => !Number.isInteger(c) || c < 0 || c > 10)) return fail('Entre 0 y 10 Upgrades de cada tipo')
                u.upgrades = [
                    ...Array.from({ length: counts.attack }, () => ({ type: 'attack' as const, value: 1 })),
                    ...Array.from({ length: counts.movement }, () => ({ type: 'movement' as const, value: 1 })),
                    ...Array.from({ length: counts.shield }, () => ({ type: 'shield' as const, value: 1, active: true })),
                ]
            }
            if (edit.status) {
                const ok = ['slow', 'fracture', 'disarm']
                if (!Array.isArray(edit.status) || edit.status.some(x => !ok.includes(x))) return fail('Estado no válido')
                u.statusEffects = [...new Set(edit.status)].map(type => ({ type }))
            }
            log(`${u.name} editada`)
            break
        }
        case 'set_round': {
            const u = unitOf(edit.unitId)
            if (!u) return fail('Unidad no encontrada')
            s.timeline = removeToken(s.timeline, u.id)
            if (edit.round !== null) {
                if (!Number.isInteger(edit.round) || edit.round < 1 || edit.round > 20) return fail('Ronda entre 1 y 20')
                const token = { unitId: u.id, playerId: u.playerId }
                s.timeline.slots = s.timeline.slots.map(sl => sl.round !== edit.round ? sl
                    : { ...sl, tokens: edit.top ? [token, ...sl.tokens] : [...sl.tokens, token] })
            }
            log(edit.round === null ? `${u.name} sale del Timeline` : `${u.name} pasa a la ronda ${edit.round}`)
            break
        }
        case 'activate': {
            const u = unitOf(edit.unitId)
            if (!u) return fail('Unidad no encontrada')
            clearPending(s)
            s.activeUnitId = u.id
            s.activePlayerId = u.playerId
            log(`Empieza la activación de ${u.name}`)
            return { state: beginActivation(s) }
        }
        case 'end_activation': {
            if (!s.activeUnitId) return fail('No hay activación en curso')
            clearPending(s)
            contestObjectives(s, s.activeUnitId)
            log('Activación terminada desde el editor')
            return { state: endActivation(s) }
        }
        case 'reset_activation': {
            if (!s.activeUnitId) return fail('No hay activación en curso')
            s.activation = newActivation(s.activeUnitId)
            s.hasUsedPrimaryAction = false
            reactivateShields(s, s.activeUnitId)
            log('La unidad activa recupera todas sus acciones')
            break
        }
        case 'add_unit': {
            const card = loadUnitCatalog().find(c => c.cardId === edit.cardId)
            if (!card || !isPlayer(edit.playerId)) return fail('Unidad o bando no válidos')
            let i = 0
            while (s.units[`${card.cardId}_${edit.playerId}_${i}`]) i++
            const u = buildUnit(card, edit.playerId, i)
            if (edit.to) {
                const key = hexKey(edit.to)
                const err = freeForPlacement(s, key)
                if (err) return fail(err)
                s.board[key].occupiedBy = u.id
                u.position = s.board[key].coord
            }
            s.units[u.id] = u
            for (const r of rwsForUnit(u)) s.rws[r.id] = r
            s.players[edit.playerId].squadUnitIds.push(u.id)
            const round = Math.max(s.timeline.slots.find(sl => sl.tokens.length)?.round ?? 1, u.startingTl)
            s.timeline.slots = s.timeline.slots.map(sl => sl.round === round ? { ...sl, tokens: [...sl.tokens, { unitId: u.id, playerId: u.playerId }] } : sl)
            log(`Se añade ${u.name} (${edit.playerId === 'player1' ? s.players.player1.name : s.players.player2.name})`)
            break
        }
        case 'remove_unit': {
            const u = unitOf(edit.unitId)
            if (!u) return fail('Unidad no encontrada')
            if (u.position && s.board[hexKey(u.position)]?.occupiedBy === u.id) s.board[hexKey(u.position)].occupiedBy = null
            delete s.units[u.id]
            for (const r of Object.values(s.rws)) if (r.ownerUnitId === u.id) delete s.rws[r.id]
            s.timeline = removeToken(s.timeline, u.id)
            s.players[u.playerId].squadUnitIds = s.players[u.playerId].squadUnitIds.filter(id => id !== u.id)
            log(`Se quita ${u.name}`)
            if (s.activeUnitId === u.id) { clearPending(s); s.activation = null; return { state: endActivation(s) } }
            break
        }
        case 'set_hex': {
            const hex = s.board[edit.key]
            if (!hex) return fail('Ese hex no está en el tablero')
            const terrains = ['normal', 'water', 'debris', 'impassable', 'minovsky']
            if (edit.terrain !== undefined) {
                if (!terrains.includes(edit.terrain)) return fail('Terreno no válido')
                hex.terrain = edit.terrain
            }
            if (edit.elevation !== undefined) {
                if (!Number.isInteger(edit.elevation) || edit.elevation < 0 || edit.elevation > 3) return fail('Elevación entre 0 y 3')
                hex.elevation = edit.elevation
            }
            log(`Hex ${edit.key}: ${hex.terrain}, elevación ${hex.elevation}`)
            break
        }
        case 'set_garrison': {
            const hex = s.board[edit.key]
            if (!hex) return fail('Ese hex no está en el tablero')
            if (edit.owner === null) hex.garrisonToken = null
            else {
                if (!isPlayer(edit.owner)) return fail('Bando no válido')
                if (hex.occupiedBy) return fail('Hay una unidad en ese hex')
                hex.garrisonToken = { id: `sbx_g_${edit.key}_${s.log.length}`, owner: edit.owner, hp: 1 }
            }
            log(`Garrison en ${edit.key}: ${edit.owner ?? 'ninguna'}`)
            break
        }
        case 'set_upgrade_token': {
            const hex = s.board[edit.key]
            if (!hex) return fail('Ese hex no está en el tablero')
            if (edit.type !== null && !['attack', 'movement', 'shield', 'energy'].includes(edit.type)) return fail('Tipo no válido')
            hex.upgradeToken = edit.type ? { type: edit.type, value: 1, revealed: true } : null
            log(`Upgrade en ${edit.key}: ${edit.type ?? 'ninguno'}`)
            break
        }
        case 'set_objective': {
            const hex = s.board[edit.key]
            if (!hex) return fail('Ese hex no está en el tablero')
            if (edit.vp === null) hex.objectiveToken = null
            else {
                if (!Number.isInteger(edit.vp) || edit.vp < 0 || edit.vp > 20) return fail('VP entre 0 y 20')
                if (edit.controlledBy !== undefined && edit.controlledBy !== null && !isPlayer(edit.controlledBy)) return fail('Bando no válido')
                hex.objectiveToken = { id: hex.objectiveToken?.id ?? `sbx_o_${edit.key}`, vpValue: edit.vp,
                    controlledBy: edit.controlledBy === undefined ? hex.objectiveToken?.controlledBy ?? null : edit.controlledBy }
            }
            log(`Objetivo en ${edit.key}: ${edit.vp === null ? 'ninguno' : `${edit.vp} VP`}`)
            break
        }
        case 'move_rws': {
            const r = s.rws?.[edit.rwsId]
            if (!r) return fail('RWS no encontrada')
            if (edit.to) {
                const key = hexKey(edit.to)
                const err = freeForPlacement(s, key)
                if (err && !(r.position && hexKey(r.position) === key)) return fail(err)
                if (s.board[key].occupiedBy) return fail('Hay una unidad en ese hex')
                r.position = s.board[key].coord
            } else r.position = null
            log(`${r.name}: ${edit.to ? hexKey(edit.to) : 'a la reserva'}`)
            break
        }
        case 'set_hand': {
            if (!isPlayer(edit.playerId) || !Array.isArray(edit.cardIds)) return fail('Mano no válida')
            const catalog = loadTacticsCatalog()
            const cards = edit.cardIds.map(id => catalog.find(c => c.id === id))
            if (cards.some(c => !c)) return fail('Carta desconocida')
            s.players[edit.playerId].tactics.hand = cards.map(c => structuredClone(c!))
            log(`Mano de ${s.players[edit.playerId].name}: ${cards.length} cartas`)
            break
        }
        case 'set_vp': {
            if (!isPlayer(edit.playerId) || !Number.isInteger(edit.vp) || edit.vp < 0 || edit.vp > 999) return fail('VP no válidos')
            s.players[edit.playerId].vp = edit.vp
            break
        }
        case 'set_phase': {
            if (edit.phase !== 'phase1' && edit.phase !== 'phase2') return fail('Fase no válida')
            s.phase = edit.phase
            log(edit.phase === 'phase1' ? 'Fase 1' : 'Fase 2')
            break
        }
        case 'clear_pending':
            clearPending(s)
            log('Se cancela lo que estaba a medias')
            break
        case 'set_dice': {
            const dice = edit.dice ?? s.sandbox!.dice
            if (!Array.isArray(dice) || dice.length > 200 || dice.some(v => !Number.isInteger(v) || v < 1 || v > 10)) return fail('Dados del 1 al 10')
            s.sandbox = { dice: [...dice], manualDice: edit.manualDice ?? s.sandbox!.manualDice }
            break
        }
        default:
            return fail('Cambio desconocido')
    }
    return { state: s }
}

// Escenario guardado (JSON): el estado completo de la partida
export function exportScenario(state: GameState): SandboxScenario {
    const s = cloneState(state)
    s.turnClock = null
    return { version: SANDBOX_VERSION, state: s }
}

export function importScenario(data: unknown): { state: GameState } | { error: string } {
    const sc = data as Partial<SandboxScenario> | null
    const st = sc?.state as Partial<GameState> | undefined
    if (!sc || sc.version !== SANDBOX_VERSION || !st) return fail('No es un escenario del sandbox')
    if (typeof st.units !== 'object' || typeof st.board !== 'object' || !Array.isArray(st.timeline?.slots) || !st.players?.player1 || !st.players?.player2) {
        return fail('Al escenario le faltan datos (unidades, tablero, Timeline o jugadores)')
    }
    const s = cloneState(st as GameState)
    s.sandbox = { dice: s.sandbox?.dice ?? [], manualDice: s.sandbox?.manualDice ?? false }
    s.turnClock = null
    s.rws ??= {}
    if (s.phase === 'finished' || s.phase === 'setup') s.phase = 'phase1'
    return { state: s }
}
