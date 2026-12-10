// Helpers comunes de los tests del motor: tablero plano, unidades de prueba o del
// catálogo real, partida con la activación ya empezada, dados fijos y una forma
// corta de lanzar acciones por el motor (processAction).
import { expect } from 'vitest'
import type { BoardMap, GameState, Unit, Weapon, GameAction, PlayerId, TacticsCard } from '../../types'
import { hexKey } from '../hexGrid'
import { createEmptyTimeline, placeInitialToken } from '../timeline'
import { newActivation } from '../activation'
import { loadUnitCatalog, loadTacticsCatalog, buildUnit } from '../catalog'
import { rwsForUnit } from '../createServerGame'
import { processAction, type ProcessOptions } from '../engine'

export function makeBoard(cols = 8, rows = 8): BoardMap {
  const board: BoardMap = {}
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      board[`${q},${r}`] = {
        coord: { q, r }, terrain: 'normal', elevation: 0,
        occupiedBy: null, upgradeToken: null, garrisonToken: null, objectiveToken: null, deployZone: null,
      }
    }
  }
  return board
}

export const weapon = (over: Partial<Weapon> = {}): Weapon =>
  ({ name: 'Rifle', range: 4, strength: 3, tlCost: 3, effectData: null, critData: null, ...over })

export function makeUnit(id: string, playerId: 'player1' | 'player2', pos: { q: number; r: number } | null, over: Partial<Unit> = {}): Unit {
  return {
    id, name: id, unitType: 'Mobile Suit', traits: [], maxHp: 10, vp: 5, startingTl: 1,
    currentHp: 10, energy: 0, position: pos, weapons: [weapon(), weapon({ name: 'Saber', range: 1, strength: 4, tlCost: 2 })],
    abilities: [], statusEffects: [], upgrades: [], playerId, activated: false, ...over,
  }
}

// Partida en curso con la activación de units[0] ya empezada.
export function makeGame(units: Unit[], board = makeBoard()): GameState {
  let tl = createEmptyTimeline()
  for (const u of units) tl = placeInitialToken(tl, { unitId: u.id, playerId: u.playerId }, u.startingTl)
  for (const u of units) if (u.position) board[hexKey(u.position)].occupiedBy = u.id
  const first = units[0]
  return {
    gameId: 't', phase: 'phase1', activePlayerId: first.playerId, activeUnitId: first.id,
    lastActivePlayer: null, roundNumber: 1, hasUsedPrimaryAction: false, activation: newActivation(first.id),
    board, units: Object.fromEntries(units.map(u => [u.id, u])), timeline: tl,
    players: {
      player1: { id: 'player1', name: 'P1', vp: 0, garrisonsRescued: 0, squadUnitIds: [], deployHex: { q: 0, r: 7 }, tactics: { deck: [], hand: [], discarded: [], usedResponseThisTurn: false } },
      player2: { id: 'player2', name: 'P2', vp: 0, garrisonsRescued: 0, squadUnitIds: [], deployHex: { q: 7, r: 7 }, tactics: { deck: [], hand: [], discarded: [], usedResponseThisTurn: false } },
    },
    actionLog: [], log: [], lastAttack: null, winner: null, pendingResponse: null, pendingAttack: null, rws: {},
  }
}

// Dados predefinidos (por defecto 1 = fallo)
export const dice = (...seq: number[]) => { let i = 0; return () => seq[i++] ?? 1 }

// Fila 2 (par): (2,2) y (3,2) son adyacentes; (2,2)-(5,2) a distancia 3.
export const A = { q: 2, r: 2 }
export const B = { q: 3, r: 2 }

// ─── CATÁLOGO REAL ────────────────────────────────────────────────────────────

let unitCatalog: ReturnType<typeof loadUnitCatalog> | null = null
let cardCatalog: TacticsCard[] | null = null

/** Unidad del catálogo (datos de unit_library.json) en un hex; `n` distingue copias. */
export function cat(cardId: string, playerId: PlayerId, pos: { q: number; r: number } | null, over: Partial<Unit> = {}, n = 1): Unit {
  unitCatalog ??= loadUnitCatalog()
  const card = unitCatalog.find(c => c.cardId === cardId)
  if (!card) throw new Error(`Unidad desconocida: ${cardId}`)
  return { ...buildUnit(card, playerId, n), position: pos, ...over }
}

/** Carta de Tactics del catálogo */
export function card(cardId: string): TacticsCard {
  cardCatalog ??= loadTacticsCatalog()
  const c = cardCatalog.find(k => k.id === cardId)
  if (!c) throw new Error(`Carta desconocida: ${cardId}`)
  return structuredClone(c)
}

/** Partida con la activación de units[0] empezada, tablero de 10×10 y las RWS de cada unidad en su reserva. */
export function game(units: Unit[], board = makeBoard(10, 10)): GameState {
  const s = makeGame(units, board)
  for (const u of units) for (const r of rwsForUnit(u)) s.rws[r.id] = r
  return s
}

export function weaponIndex(u: Unit, name: string): number {
  const i = u.weapons.findIndex(w => w.name === name)
  if (i === -1) throw new Error(`${u.name} no tiene ${name}`)
  return i
}

export function abilityIndex(u: Unit, name: string): number {
  const i = u.abilities.findIndex(a => a.name === name)
  if (i === -1) throw new Error(`${u.name} no tiene ${name}`)
  return i
}

/** Lanza una acción por el motor y devuelve el estado nuevo; falla el test si se rechaza. */
export function run(s: GameState, action: GameAction, player: PlayerId = s.activePlayerId, rng: () => number = dice(), opts: ProcessOptions = {}): GameState {
  const r = processAction(s, action, player, rng, opts)
  expect(r.error, `${action.type} rechazada`).toBeUndefined()
  return r.state!
}

/** Lanza una acción que debe rechazarse y devuelve el motivo. */
export function reject(s: GameState, action: GameAction, player: PlayerId = s.activePlayerId, rng: () => number = dice()): string {
  const r = processAction(s, action, player, rng)
  expect(r.success, `${action.type} debería rechazarse`).toBe(false)
  return r.error ?? ''
}

/** Pasa todas las ventanas de Response abiertas. */
export function passAll(s: GameState, rng: () => number = dice()): GameState {
  let guard = 0
  while (s.pendingResponse && guard++ < 20) s = run(s, { type: 'PASS_RESPONSE' }, s.pendingResponse.forPlayerId, rng)
  return s
}

export const hp = (s: GameState, id: string) => s.units[id].currentHp
export const damageTaken = (s: GameState, id: string) => s.units[id].maxHp - s.units[id].currentHp
export const statuses = (s: GameState, id: string) => s.units[id].statusEffects.map(e => e.type).sort()
export const upgrades = (s: GameState, id: string, type?: string) => s.units[id].upgrades.filter(u => !type || u.type === type).length
