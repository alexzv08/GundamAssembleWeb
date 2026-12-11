// Escenarios oficiales (server/data/maps) y sus reglas propias: cajas de suministros
// (Azure Fang), Puntos de Interacción y Fusion Charges (Operation Gravedigger).
import { describe, it, expect } from 'vitest'
import type { GameState, Unit } from '../../types'
import { createServerGame } from '../createServerGame'
import { scoreObjectives, contestObjectives } from '../victory'
import { listMaps } from '../maps'
import { cat, game, makeUnit, dice, run, reject, passAll, damageTaken, statuses, weaponIndex } from './helpers'

const P = { q: 4, r: 4 }
const E1 = { q: 5, r: 4 }
const E2 = { q: 6, r: 4 }
const E3 = { q: 7, r: 4 }
const dummy = (id: string, pos: { q: number; r: number } | null, over: Partial<Unit> = {}) =>
  makeUnit(id, 'player2', pos, { maxHp: 20, currentHp: 20, ...over })

function load(mapId: string): GameState {
  return createServerGame('A', 'B', ['ST01-U01'], ['ST01-U04'], [], [], { mapId, random: () => 0.5, rng: dice(7, 3) })
}
const count = (s: GameState, f: (h: GameState['board'][string]) => boolean) => Object.values(s.board).filter(f).length

describe('Mapas oficiales', () => {
  it('están los cuatro escenarios', () => {
    expect(listMaps().map(m => m.name)).toEqual(expect.arrayContaining(['Sleeping Leviathan', 'Azure Fang', 'Operation Lockdown', 'Operation Gravedigger']))
  })
  it('Azure Fang: 8 Garrisons por bando, 9 Upgrades, 2 Energy, 4 cajas de 5 VP y un lago', () => {
    const s = load('AzureFang')
    expect(count(s, h => h.garrisonToken?.owner === 'player1')).toBe(8)
    expect(count(s, h => h.garrisonToken?.owner === 'player2')).toBe(8)
    expect(count(s, h => !!h.upgradeToken)).toBe(11)
    expect(count(s, h => h.upgradeToken?.type === 'energy')).toBe(2)
    expect(Object.values(s.board).filter(h => h.objectiveToken).map(h => h.objectiveToken!.vpValue)).toEqual([5, 5, 5, 5])
    expect(count(s, h => h.terrain === 'water')).toBeGreaterThan(40)
    expect(s.scenarioRules).toEqual({ supplyCrates: { vp: 5 } })
  })
  it('Operation Lockdown: 9 Impassable, 7 Garrisons por bando, Objetivo central de 8 VP', () => {
    const s = load('OperationLockdown')
    expect(count(s, h => h.terrain === 'impassable')).toBe(9)
    expect(count(s, h => h.garrisonToken?.owner === 'player1')).toBe(7)
    expect(count(s, h => h.garrisonToken?.owner === 'player2')).toBe(7)
    expect(Object.values(s.board).filter(h => h.objectiveToken).map(h => h.objectiveToken!.vpValue).sort()).toEqual([5, 5, 5, 8])
    expect(count(s, h => h.elevation === 2)).toBeGreaterThan(0)
  })
  it('Operation Gravedigger: 6 Impassable, Minovsky Particles, 2 Puntos de Interacción y naves de 5 y 8 VP', () => {
    const s = load('OperationGravedigger')
    expect(count(s, h => h.terrain === 'impassable')).toBe(6)
    expect(count(s, h => h.terrain === 'minovsky')).toBeGreaterThan(20)
    expect(Object.values(s.tokens ?? {}).filter(t => t.kind === 'interaction_point')).toHaveLength(2)
    expect(Object.values(s.board).filter(h => h.objectiveToken).map(h => h.objectiveToken!.vpValue).sort()).toEqual([5, 8, 8])
  })
  it('ningún token ni Base cae en un hex Impassable o fuera del tablero', () => {
    for (const id of ['AzureFang', 'OperationLockdown', 'OperationGravedigger']) {
      const s = load(id)
      for (const h of Object.values(s.board)) {
        if (h.garrisonToken || h.upgradeToken || h.objectiveToken) expect(h.terrain, `${id} ${h.coord.q},${h.coord.r}`).not.toBe('impassable')
      }
      for (const p of ['player1', 'player2'] as const) expect(s.board[`${s.players[p].deployHex!.q},${s.players[p].deployHex!.r}`]?.terrain).not.toBe('impassable')
    }
  })
})

describe('Azure Fang: cajas de suministros', () => {
  const crateGame = (units: Unit[]) => {
    const s = game(units)
    s.scenarioRules = { supplyCrates: { vp: 5 } }
    s.board['6,4'].objectiveToken = { id: 'crate_1', vpValue: 5, controlledBy: null }
    return s
  }
  const zaku = (pos = P) => cat('DX01-U07', 'player1', pos)
  it('una unidad que acaba su movimiento en el hex recoge la caja (solo una)', () => {
    let s = crateGame([zaku(), dummy('e', { q: 9, r: 9 })])
    s = run(s, { type: 'ADVANCE', unitId: 'DX01-U07_player1_1', to: E2 })
    expect(s.units['DX01-U07_player1_1'].carrying).toBe('crate_1')
    expect(s.board['6,4'].objectiveToken).toBeNull()
  })
  it('las cajas no se disputan y cada una que se lleva vale 5 VP al final de la fase', () => {
    const s = crateGame([zaku(), dummy('e', E3)])
    contestObjectives(s, 'e')
    expect(s.board['6,4'].objectiveToken!.controlledBy).toBeNull()
    s.units['DX01-U07_player1_1'].carrying = 'crate_2'
    expect(scoreObjectives(s)).toEqual({ player1: 5, player2: 0 })
  })
  it('se suelta con DROP_CRATE, al hacer Dash y al caer', () => {
    let s = crateGame([zaku(), dummy('e', { q: 9, r: 9 })])
    s.units['DX01-U07_player1_1'].carrying = 'crate_2'
    const dropped = run(s, { type: 'DROP_CRATE', unitId: 'DX01-U07_player1_1' })
    expect(dropped.board['4,4'].objectiveToken?.id).toBe('crate_2')
    reject(dropped, { type: 'DROP_CRATE', unitId: 'DX01-U07_player1_1' })
    s = run(s, { type: 'DASH', unitId: 'DX01-U07_player1_1', to: { q: 2, r: 4 } })
    expect(s.board['4,4'].objectiveToken?.id).toBe('crate_2')
    expect(s.units['DX01-U07_player1_1'].carrying).toBeUndefined()
    const enemy = cat('ST01-U01', 'player2', E1)
    let k = crateGame([enemy, { ...zaku(), currentHp: 1, carrying: 'crate_2' }])
    k = passAll(run(k, { type: 'ATTACK', unitId: enemy.id, weaponIndex: weaponIndex(enemy, 'Beam Saber'), targetId: 'DX01-U07_player1_1' }, 'player2', dice(5)))
    expect(k.board['4,4'].objectiveToken?.id).toBe('crate_2')
  })
  it('al ser empujada suelta la caja donde estaba', () => {
    const enemy = cat('DX01-U07', 'player2', E1)
    let s = crateGame([enemy, { ...cat('ST01-U01', 'player1', P), carrying: 'crate_2' }])
    s = passAll(run(s, { type: 'ATTACK', unitId: enemy.id, weaponIndex: 0, targetId: 'ST01-U01_player1_1' }, 'player2', dice(9, 1, 1)))
    expect(s.board['4,4'].objectiveToken?.id).toBe('crate_2')
    expect(s.units['ST01-U01_player1_1'].position).not.toEqual(P)
  })
})

describe('Operation Gravedigger: Fusion Charges', () => {
  const ip = (s: GameState, at: { q: number; r: number }) => {
    s.tokens = { interaction_point_1: { id: 'interaction_point_1', kind: 'interaction_point', owner: null, sourceUnitId: null, position: at } }
    return s
  }
  it('al acabar el movimiento en un Punto de Interacción recoge 2 Fusion Charges', () => {
    const s = run(ip(game([cat('DX01-U07', 'player1', P), dummy('e', { q: 9, r: 9 })]), E2), { type: 'ADVANCE', unitId: 'DX01-U07_player1_1', to: E2 })
    expect(s.units['DX01-U07_player1_1'].supply).toEqual({ fusion_charge: 2 })
    expect(s.tokens).toEqual({})
  })
  it('coloca hasta 2 en hexes vacíos a [Range 3], una vez por activación', () => {
    const s = game([cat('DX01-U07', 'player1', P, { supply: { fusion_charge: 2 } }), dummy('e', { q: 9, r: 9 })])
    reject(s, { type: 'PLACE_CHARGES', unitId: 'DX01-U07_player1_1', hexes: [{ q: 8, r: 4 }] })
    const after = run(s, { type: 'PLACE_CHARGES', unitId: 'DX01-U07_player1_1', hexes: [E2, E3] })
    expect(Object.values(after.tokens!).map(t => t.kind)).toEqual(['fusion_charge', 'fusion_charge'])
    expect(after.units['DX01-U07_player1_1'].supply!.fusion_charge).toBe(0)
    expect(after.hasUsedPrimaryAction).toBe(false)
    const one = run(s, { type: 'PLACE_CHARGES', unitId: 'DX01-U07_player1_1', hexes: [E2] })
    reject(one, { type: 'PLACE_CHARGES', unitId: 'DX01-U07_player1_1', hexes: [E3] })
  })
  it('detona cuando un enemigo acaba su movimiento al lado: 1 de daño y Fracture, y sale de la partida', () => {
    const enemy = cat('ST01-U04', 'player2', { q: 9, r: 4 })
    let s = game([enemy, cat('DX01-U07', 'player1', { q: 0, r: 0 })])
    s.tokens = { fusion_charge_1: { id: 'fusion_charge_1', kind: 'fusion_charge', owner: 'player1', sourceUnitId: 'DX01-U07_player1_1', position: E2 } }
    s = run(s, { type: 'ADVANCE', unitId: enemy.id, to: E3 }, 'player2')
    expect(damageTaken(s, enemy.id)).toBe(1)
    expect(statuses(s, enemy.id)).toEqual(['fracture'])
    expect(s.tokens).toEqual({})
  })
})

describe('Escuadras predefinidas (data/squads)', () => {
  it('las 94 de ALPHASIDE son legales: escuadra de 3 y mazo de 9', async () => {
    const { presetSquads } = await import('../squads')
    const { loadUnitCatalog, loadTacticsCatalog, validateSquad, validateDeck } = await import('../catalog')
    const units = loadUnitCatalog(), tactics = loadTacticsCatalog()
    const all = presetSquads()
    expect(all.length).toBeGreaterThanOrEqual(94)
    for (const p of all) expect(validateSquad(p.units, units) ?? validateDeck(p.cards, p.units, units, tactics), p.id).toBeNull()
  })
})
