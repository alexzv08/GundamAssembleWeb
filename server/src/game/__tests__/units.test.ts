// Cada arma, crítico y habilidad de las unidades oficiales con sus datos reales
// (unit_library.json), contra el texto de su carta. Tablero plano de 10×10;
// la unidad que actúa está en P y los enemigos de prueba tienen 20 HP.
import { describe, it, expect } from 'vitest'
import type { GameState, Unit } from '../../types'
import { hexKey, getNeighbors, gridDistance } from '../hexGrid'
import { getUnitRound } from '../timeline'
import { beginActivation } from '../activation'
import {
  cat, card, game, makeUnit, dice, run, reject, passAll, hp, damageTaken, statuses, upgrades, weaponIndex, abilityIndex,
} from './helpers'

const P = { q: 4, r: 4 }
const E1 = { q: 5, r: 4 }     // adyacente a P
const E2 = { q: 6, r: 4 }     // a 2 de P
const E3 = { q: 7, r: 4 }     // a 3 de P
const FAR9 = { q: 9, r: 9 }

const dummy = (id: string, pos: { q: number; r: number } | null, over: Partial<Unit> = {}) =>
  makeUnit(id, 'player2', pos, { maxHp: 20, currentHp: 20, ...over })

const shield = () => ({ type: 'shield' as const, value: 1, active: true })
const strengthUp = () => ({ type: 'attack' as const, value: 1 })
const speedUp = () => ({ type: 'movement' as const, value: 1 })

// Ataca con el arma indicada y pasa las ventanas de Response que se abran
function attack(s: GameState, unitId: string, weaponName: string, targetId: string, rolls: number[]): GameState {
  const rng = dice(...rolls)
  s = run(s, { type: 'ATTACK', unitId, weaponIndex: weaponIndex(s.units[unitId], weaponName), targetId }, s.activePlayerId, rng)
  return passAll(s, rng)
}

// Juega una carta de Tactics del catálogo con la unidad activa
function play(s: GameState, unitId: string, cardId: string, extra: { targetId?: string; targetHex?: { q: number; r: number }; choice?: string; choices?: string[] } = {}): GameState {
  s.players[s.activePlayerId].tactics.hand = [card(cardId)]
  return passAll(run(s, { type: 'PLAY_CARD', unitId, cardId, ...extra }))
}

function ability(s: GameState, unitId: string, name: string, extra: { targetId?: string; targetHex?: { q: number; r: number }; choice?: string; choices?: string[] } = {}, rolls: number[] = []) {
  return run(s, { type: 'USE_ABILITY', unitId, abilityIndex: abilityIndex(s.units[unitId], name), ...extra }, s.activePlayerId, dice(...rolls))
}

const freeHexAt = (s: GameState, from: { q: number; r: number }, dist: number) =>
  Object.values(s.board).find(h => gridDistance(h.coord, from) === dist && !h.occupiedBy)!.coord

describe('ST01-U01 GUNDAM', () => {
  const g = () => cat('ST01-U01', 'player1', P)
  it('Vulcan Guns: el crítico tira 2 dados adicionales', () => {
    const s = attack(game([g(), dummy('e', E2)]), 'ST01-U01_player1_1', 'Vulcan Guns', 'e', [9, 1, 1, 5, 6])
    expect(s.lastAttack!.rolls).toEqual([9, 1, 1, 5, 6])
    expect(damageTaken(s, 'e')).toBe(3)
  })
  it('Vulcan Guns: sin crítico no hay dados adicionales', () => {
    const s = attack(game([g(), dummy('e', E2)]), 'ST01-U01_player1_1', 'Vulcan Guns', 'e', [5, 1, 1, 5, 6])
    expect(s.lastAttack!.rolls).toEqual([5, 1, 1])
  })
  it('Beam Saber: desactiva los Shields del objetivo antes del daño', () => {
    const s = attack(game([g(), dummy('e', E1, { upgrades: [shield(), shield()] })]), 'ST01-U01_player1_1', 'Beam Saber', 'e', [5, 5, 5, 5, 1, 1])
    expect(damageTaken(s, 'e')).toBe(4)
    expect(s.units.e.upgrades.every(u => u.active === false)).toBe(true)
  })
  it('Beam Saber: crítico [Damage +2]', () => {
    const s = attack(game([g(), dummy('e', E1)]), 'ST01-U01_player1_1', 'Beam Saber', 'e', [9, 1, 1, 1, 1, 1])
    expect(damageTaken(s, 'e')).toBe(3)
  })
  it('Frenzied Charge: Move 2 y Beam Saber +1 Strength por Garrison rescatada', () => {
    let s = game([g(), dummy('e', E3)])
    s.units['ST01-U01_player1_1'].energy = 1
    s.players.player1.garrisonsRescued = 2
    s = ability(s, 'ST01-U01_player1_1', 'Frenzied Charge', { targetHex: { q: 6, r: 4 } })
    expect(s.units['ST01-U01_player1_1'].position).toEqual({ q: 6, r: 4 })
    expect(s.units['ST01-U01_player1_1'].energy).toBe(0)
    s = attack(s, 'ST01-U01_player1_1', 'Beam Saber', 'e', [])
    expect(s.lastAttack!.rolls).toHaveLength(8)
  })
  it('Frenzied Charge: no se mueve más de 2 ni sin Energy', () => {
    const s = game([g(), dummy('e', E3)])
    reject(s, { type: 'USE_ABILITY', unitId: 'ST01-U01_player1_1', abilityIndex: 0, targetHex: { q: 6, r: 4 } })
    s.units['ST01-U01_player1_1'].energy = 1
    reject(s, { type: 'USE_ABILITY', unitId: 'ST01-U01_player1_1', abilityIndex: 0, targetHex: { q: 7, r: 5 } })
  })
  it('Escape from Side 7: gana 1 Energy al rescatar una Garrison', () => {
    const s = game([g(), dummy('e', { q: 9, r: 9 })])
    s.board['4,5'].garrisonToken = { id: 'g1', owner: 'player1', hp: 1 }
    const after = run(s, { type: 'RESCUE', unitId: 'ST01-U01_player1_1', garrisonId: 'g1' })
    expect(after.units['ST01-U01_player1_1'].energy).toBe(1)
    expect(after.players.player1.vp).toBe(2)
  })
})

describe('ST01-U02 Wing Gundam Zero (EW)', () => {
  const id = 'ST01-U02_player1_1'
  const w = (over: Partial<Unit> = {}) => cat('ST01-U02', 'player1', P, over)
  it('Beam Saber: el crítico le deja moverse 2 ignorando el Engagement', () => {
    let s = attack(game([w(), dummy('e', E1)]), id, 'Beam Saber', 'e', [9, 1, 1, 1])
    expect(s.pendingFollowUp).toMatchObject({ unitId: id, move: 2 })
    s = run(s, { type: 'FOLLOW_UP', to: { q: 2, r: 4 }, targetId: null })
    expect(s.units[id].position).toEqual({ q: 2, r: 4 })
  })
  it('Zero System: un 7 cuenta como crítico', () => {
    const s = attack(game([w(), dummy('e', E1)]), id, 'Beam Saber', 'e', [7, 1, 1, 1])
    expect(s.pendingFollowUp).toBeTruthy()
    expect(damageTaken(s, 'e')).toBe(1)
  })
  it('Twin Buster Rifle: la cuña alcanza a varios enemigos y suma +1 por crítico (máx. +4)', () => {
    const s = attack(game([w(), dummy('e', E1), dummy('f', E2, { name: 'f' })]), id, 'Twin Buster Rifle', 'e', [9, 9, 1, 1, 1, 1])
    expect(s.lastAttack!.targets.map(t => t.id).sort()).toEqual(['e', 'f'])
    expect(damageTaken(s, 'e')).toBe(4)
    expect(damageTaken(s, 'f')).toBe(4)
    const all = attack(game([w(), dummy('e', E1)]), id, 'Twin Buster Rifle', 'e', [9, 9, 9, 9, 9, 9])
    expect(damageTaken(all, 'e')).toBe(10)
  })
  it('Full Power: +3 Strength esta activación', () => {
    let s = game([w(), dummy('e', E1)])
    s.units[id].energy = 1
    s = ability(s, id, 'Full Power')
    s = attack(s, id, 'Beam Saber', 'e', [])
    expect(s.lastAttack!.rolls).toHaveLength(7)
  })
  it('Hover: empezar en agua no resta movimiento', () => {
    const s = game([w(), dummy('e', { q: 9, r: 9 })])
    s.board[hexKey(P)].terrain = 'water'
    run(s, { type: 'ADVANCE', unitId: id, to: { q: 7, r: 4 } })
    const plain = game([cat('ST01-U03', 'player1', P), dummy('e', { q: 9, r: 9 })])
    plain.board[hexKey(P)].terrain = 'water'
    reject(plain, { type: 'ADVANCE', unitId: 'ST01-U03_player1_1', to: { q: 7, r: 4 } })
  })
})

describe('ST01-U03 Gundam Barbatos Lupus Rex', () => {
  const id = 'ST01-U03_player1_1'
  const b = (over: Partial<Unit> = {}) => cat('ST01-U03', 'player1', P, over)
  it('Rex Claws: el crítico aplica Slow', () => {
    const s = attack(game([b(), dummy('e', E1)]), id, 'Rex Claws', 'e', [9, 1, 1])
    expect(statuses(s, 'e')).toEqual(['slow'])
  })
  it('Tail Blade: atrae 1 al objetivo antes de tirar; crítico [Damage +1]', () => {
    const s = attack(game([b(), dummy('e', E2)]), id, 'Tail Blade', 'e', [9, 1, 1, 1, 1, 1, 1])
    expect(gridDistance(s.units.e.position!, P)).toBe(1)
    expect(damageTaken(s, 'e')).toBe(2)
  })
  it('Annihilate: Rex Claws adicional a TL 0 solo tras atacar con Tail Blade', () => {
    let s = game([b(), dummy('e', E1)])
    s.units[id].energy = 2
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Annihilate') })
    s = attack(s, id, 'Tail Blade', 'e', [])
    const round = getUnitRound(s.timeline, id)
    s = ability(s, id, 'Annihilate')
    s = attack(s, id, 'Rex Claws', 'e', [5, 5, 5])
    expect(getUnitRound(s.timeline, id)).toBe(round)
    expect(damageTaken(s, 'e')).toBe(3)
  })
  it('Alaya-Vijnana Exertion: 3 de daño a sí mismo y Move 2', () => {
    const s = ability(game([b(), dummy('e', { q: 9, r: 9 })]), id, 'Alaya-Vijnana Exertion', { targetHex: { q: 6, r: 4 } })
    expect(damageTaken(s, id)).toBe(3)
    expect(s.units[id].position).toEqual({ q: 6, r: 4 })
  })
  it('Fight to the End: +1 Strength con 6 de daño y +2 con 12', () => {
    const rolls = (taken: number) => attack(game([b({ currentHp: 17 - taken }), dummy('e', E1)]), id, 'Rex Claws', 'e', []).lastAttack!.rolls.length
    expect([rolls(5), rolls(6), rolls(12)]).toEqual([3, 4, 5])
  })
})

describe("ST01-U04 Char's Zaku II", () => {
  const id = 'ST01-U04_player1_1'
  const z = (over: Partial<Unit> = {}) => cat('ST01-U04', 'player1', P, over)
  it('Heat Hawk: el crítico aplica Fracture tras el daño', () => {
    const s = attack(game([z(), dummy('e', E1)]), id, 'Heat Hawk', 'e', [9, 1, 1, 1])
    expect(statuses(s, 'e')).toEqual(['fracture'])
  })
  it('Zaku Bazooka: Dash adicional a TL 0 (aunque no haga daño) y crítico [Damage +2]', () => {
    let s = attack(game([z(), dummy('e', E3)]), id, 'Zaku Bazooka', 'e', [1, 1, 1, 1, 1, 1, 1])
    expect(s.activation!.freeDashes).toBe(1)
    const round = getUnitRound(s.timeline, id)
    s = run(s, { type: 'DASH', unitId: id, to: { q: 2, r: 4 } })
    expect(getUnitRound(s.timeline, id)).toBe(round)
    const crit = attack(game([z(), dummy('e', E3)]), id, 'Zaku Bazooka', 'e', [9, 1, 1, 1, 1, 1, 1])
    expect(damageTaken(crit, 'e')).toBe(3)
  })
  it('Checkmate: +2 Accuracy y destruye 1 Upgrade del objetivo tras tirar', () => {
    let s = game([z(), dummy('e', E1, { upgrades: [strengthUp(), speedUp()] })])
    s.units[id].energy = 1
    s = ability(s, id, 'Checkmate')
    s = attack(s, id, 'Heat Hawk', 'e', [2, 2, 1, 1])
    expect(damageTaken(s, 'e')).toBe(2)
    expect(upgrades(s, 'e')).toBe(1)
  })
  it('Three-Times Faster: el Dash mueve 3', () => {
    run(game([z(), dummy('e', { q: 9, r: 9 })]), { type: 'DASH', unitId: id, to: { q: 1, r: 4 } })
    const plain = game([cat('ST01-U03', 'player1', P), dummy('e', { q: 9, r: 9 })])
    reject(plain, { type: 'DASH', unitId: 'ST01-U03_player1_1', to: { q: 1, r: 4 } })
  })
  it('Char Kick: tras un Dash, 1 de daño a un enemigo adyacente a elegir', () => {
    let s = game([z(), dummy('e', { q: 2, r: 3 }), dummy('f', { q: 1, r: 4 })])
    s = run(s, { type: 'DASH', unitId: id, to: { q: 2, r: 4 } })
    expect(s.pendingResponse?.trigger).toBe('after_move')
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Char Kick'), targetId: 'f' })
    expect([damageTaken(s, 'e'), damageTaken(s, 'f')]).toEqual([0, 1])
  })
  it('Char Kick: un Advance no la activa', () => {
    const s = run(game([z(), dummy('e', { q: 2, r: 3 })]), { type: 'ADVANCE', unitId: id, to: { q: 2, r: 4 } })
    expect(s.pendingResponse).toBeNull()
  })
})

describe('ST01-U05 Gundam Epyon (EW)', () => {
  const id = 'ST01-U05_player1_1'
  const e = (over: Partial<Unit> = {}) => cat('ST01-U05', 'player1', P, over)
  it('Heat Rod: atrae 1 y el crítico aplica Disarm', () => {
    const s = attack(game([e(), dummy('t', E2)]), id, 'Heat Rod', 't', [9, 1, 1])
    expect(gridDistance(s.units.t.position!, P)).toBe(1)
    expect(statuses(s, 't')).toEqual(['disarm'])
  })
  it('Beam Sword: crítico [Damage +1]', () => {
    const s = attack(game([e(), dummy('t', E1)]), id, 'Beam Sword', 't', [9, 1, 1, 1, 1, 1, 1])
    expect(damageTaken(s, 't')).toBe(2)
  })
  it('No Escape: Slow a un enemigo a [Range 2], no a 3', () => {
    const s = game([e({ energy: 1 }), dummy('t', E2), dummy('u', E3)])
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'No Escape'), targetId: 'u' })
    expect(statuses(ability(s, id, 'No Escape', { targetId: 't' }), 't')).toEqual(['slow'])
  })
  it('Exploit Weakness: +2 Strength contra enemigos con estados', () => {
    const plain = attack(game([e(), dummy('t', E1)]), id, 'Beam Sword', 't', [])
    const slowed = attack(game([e(), dummy('t', E1, { statusEffects: [{ type: 'slow' }] })]), id, 'Beam Sword', 't', [])
    expect(slowed.lastAttack!.rolls.length - plain.lastAttack!.rolls.length).toBe(2)
  })
})

describe('ST01-U06 Gundam Vidar', () => {
  const id = 'ST01-U06_player1_1'
  const v = (over: Partial<Unit> = {}) => cat('ST01-U06', 'player1', P, over)
  it('Handguns: el crítico repite el ataque una vez a TL 0', () => {
    const s = game([v(), dummy('t', E2)])
    const round = getUnitRound(s.timeline, id)!
    const after = attack(s, id, 'Handguns', 't', [9, 1, 1, 9, 5, 5])
    expect(after.lastAttack!.rolls).toEqual([9, 1, 1, 9, 5, 5])
    expect(damageTaken(after, 't')).toBe(4)
    expect(getUnitRound(after.timeline, id)).toBe(round + 3)
  })
  it('Burst Saber: crítico [Damage +2]', () => {
    const s = attack(game([v(), dummy('t', E1)]), id, 'Burst Saber', 't', [9, 1, 1, 1, 1, 1, 1, 1])
    expect(damageTaken(s, 't')).toBe(3)
  })
  it("Hunter's Edge: Push 2 a un enemigo adyacente y 1 de daño", () => {
    const s = ability(game([v({ energy: 1 }), dummy('t', E1)]), id, "Hunter's Edge", { targetId: 't' })
    expect(gridDistance(s.units.t.position!, P)).toBe(3)
    expect(damageTaken(s, 't')).toBe(1)
  })
  it('Alaya-Vijnana Type E System: con 2 Objetivos controlados, Move 2 y +1 Strength', () => {
    const s = game([v(), dummy('t', E3)])
    const name = 'Alaya-Vijnana Type E System'
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], name), targetHex: { q: 6, r: 4 } })
    s.board['0,0'].objectiveToken = { id: 'o1', vpValue: 5, controlledBy: 'player1' }
    s.board['9,0'].objectiveToken = { id: 'o2', vpValue: 5, controlledBy: 'player1' }
    let after = ability(s, id, name, { targetHex: { q: 6, r: 4 } })
    after = attack(after, id, 'Burst Saber', 't', [])
    expect(after.lastAttack!.rolls).toHaveLength(9)
  })
})


describe('EX01-U01 Unicorn Gundam (Destroy Mode)', () => {
  const id = 'EX01-U01_player1_1'
  const u = (over: Partial<Unit> = {}) => cat('EX01-U01', 'player1', P, over)
  it('Beam Saber: el crítico le da 1 Strength Upgrade', () => {
    const s = attack(game([u(), dummy('e', E1)]), id, 'Beam Saber', 'e', [9, 1, 1, 1])
    expect(upgrades(s, id, 'attack')).toBe(1)
  })
  it('Beam Magnum: crítico +1 por Upgrade de la unidad (máx. +4)', () => {
    const ups = [strengthUp(), speedUp(), speedUp(), speedUp(), speedUp()]
    const s = attack(game([u({ upgrades: ups }), dummy('e', E3)]), id, 'Beam Magnum', 'e', [9, 1, 1, 1, 1, 1, 1, 1, 1])
    expect(damageTaken(s, 'e')).toBe(5)
  })
  it('Psycho-Frame Synchrony: otro atacante a [Range 3] gana +1 Strength por Strength Upgrade de Unicorn', () => {
    const toro = cat('EX01-U02', 'player1', P)
    let s = game([toro, u({ position: { q: 4, r: 6 }, energy: 1, upgrades: [strengthUp(), strengthUp()] }), dummy('e', E1)])
    const rng = dice()
    s = run(s, { type: 'ATTACK', unitId: toro.id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'before_attack_roll', forPlayerId: 'player1' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: 0 }, 'player1', rng)
    s = passAll(s, rng)
    expect(s.lastAttack!.rolls).toHaveLength(5)
    expect(s.units[id].energy).toBe(0)
  })
  it('Newtype Destroyer: el rival no puede usar Response de unidad cuando Unicorn ataca', () => {
    const defenders = () => [dummy('e', E2), cat('PA01-U01', 'player2', E3)]
    const withUnicorn = run(game([u(), ...defenders()]), { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e' })
    expect(withUnicorn.pendingResponse).toBeNull()
    const delta = cat('EX01-U03', 'player1', P)
    const other = run(game([delta, ...defenders()]), { type: 'ATTACK', unitId: delta.id, weaponIndex: 0, targetId: 'e' })
    expect(other.pendingResponse).toMatchObject({ forPlayerId: 'player2' })
  })
})

describe('EX01-U02 Torohachi', () => {
  const id = 'EX01-U02_player1_1'
  const t = (over: Partial<Unit> = {}) => cat('EX01-U02', 'player1', P, over)
  it('Armored Frame: crítico +1 por Shield Upgrade de la unidad', () => {
    const s = attack(game([t({ upgrades: [shield(), shield()] }), dummy('e', E1)]), id, 'Armored Frame', 'e', [9, 1, 1])
    expect(damageTaken(s, 'e')).toBe(3)
  })
  it('Rescue Maneuver: rescata una Garrison aliada a [Range 3] (no a 4) y Supply da 1 Shield', () => {
    const s = game([t({ energy: 1 }), dummy('e', { q: 9, r: 9 })])
    s.board['8,4'].garrisonToken = { id: 'far', owner: 'player1', hp: 1 }
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Rescue Maneuver'), targetId: 'far' })
    s.board['7,4'].garrisonToken = { id: 'g', owner: 'player1', hp: 1 }
    const after = ability(s, id, 'Rescue Maneuver', { targetId: 'g' })
    expect(after.board['7,4'].garrisonToken).toBeNull()
    expect(after.players.player1).toMatchObject({ vp: 2, garrisonsRescued: 1 })
    expect(upgrades(after, id, 'shield')).toBe(1)
    expect(after.hasUsedPrimaryAction).toBe(false)
  })
  it('Material Transfer: reparte las Upgrades con un aliado a [Range 3]; la Shield que cambia se reactiva', () => {
    const ally = cat('EX01-U03', 'player1', { q: 6, r: 4 }, { upgrades: [{ type: 'shield', value: 1, active: false }] })
    let s = game([t({ upgrades: [strengthUp()] }), ally, dummy('e', { q: 9, r: 9 })])
    s = ability(s, id, 'Material Transfer', { targetId: ally.id, choices: ['ally', 'self'] })
    expect(s.units[id].upgrades).toEqual([{ type: 'shield', value: 1, active: true }])
    expect(s.units[ally.id].upgrades).toEqual([strengthUp()])
  })
})

describe('EX01-U03 Delta Plus', () => {
  const id = 'EX01-U03_player1_1'
  const d = (over: Partial<Unit> = {}) => cat('EX01-U03', 'player1', P, over)
  it('Twin-Barreled Grenade Launcher: el crítico aplica Slow', () => {
    const s = attack(game([d(), dummy('e', E3)]), id, 'Twin-Barreled Grenade Launcher', 'e', [9, 1, 1])
    expect(statuses(s, 'e')).toEqual(['slow'])
  })
  it('Beam Rifle: +1 Strength por Speed Upgrade y el crítico da 1 Speed Upgrade', () => {
    const s = attack(game([d({ upgrades: [speedUp(), speedUp()] }), dummy('e', E3)]), id, 'Beam Rifle', 'e', [9])
    expect(s.lastAttack!.rolls).toHaveLength(8)
    expect(upgrades(s, id, 'movement')).toBe(3)
  })
  it('Blitzing Slash: tras moverse, 1 de daño a cada enemigo al que se ha puesto adyacente', () => {
    let s = game([d({ energy: 1 }), dummy('e', { q: 7, r: 4 }), dummy('f', { q: 6, r: 5 })])
    s = run(s, { type: 'ADVANCE', unitId: id, to: { q: 6, r: 4 } })
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_move', forPlayerId: 'player1' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Blitzing Slash') })
    expect([damageTaken(s, 'e'), damageTaken(s, 'f')]).toEqual([1, 1])
    expect(s.units[id].energy).toBe(0)
  })
  it('Jet Through: con 1 Speed Upgrade tiene Hover (sin penalización por agua)', () => {
    const s = game([d({ upgrades: [speedUp()] }), dummy('e', { q: 9, r: 9 })])
    s.board[hexKey(P)].terrain = 'water'
    run(s, { type: 'ADVANCE', unitId: id, to: { q: 8, r: 4 } })
    const noUp = game([d(), dummy('e', { q: 9, r: 9 })])
    noUp.board[hexKey(P)].terrain = 'water'
    reject(noUp, { type: 'ADVANCE', unitId: id, to: { q: 7, r: 4 } })
  })
})

describe('EX02-U01 Gundam Aerial', () => {
  const id = 'EX02-U01_player1_1'
  const a = (over: Partial<Unit> = {}) => cat('EX02-U01', 'player1', P, over)
  it('Beam Sabers: el crítico repite el ataque', () => {
    const s = attack(game([a(), dummy('e', E1)]), id, 'Beam Sabers', 'e', [9, 1, 1, 5, 1, 1])
    expect(s.lastAttack!.rolls).toHaveLength(6)
    expect(damageTaken(s, 'e')).toBe(2)
  })
  it('Beam Rifle: +1 Strength por RWS aliada adyacente al objetivo; crítico [Damage +2]', () => {
    const s = game([a(), dummy('e', E3)])
    s.rws[`${id}_bit_stave`].position = { q: 8, r: 4 }
    const after = attack(s, id, 'Beam Rifle', 'e', [9])
    expect(after.lastAttack!.rolls).toHaveLength(7)
    expect(damageTaken(after, 'e')).toBe(3)
  })
  it('Permet Burst: tras tirar, convierte el dado elegido en crítico', () => {
    let s = game([a({ energy: 1 }), dummy('e', E3)])
    const rng = dice(5, 1, 1, 1, 1, 1)
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e' }, 'player1', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_attack_roll' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Permet Burst'), choice: '1' }, 'player1', rng)
    s = passAll(s, rng)
    expect(s.lastAttack!.rolls).toEqual([5, 10, 1, 1, 1, 1])
    expect(damageTaken(s, 'e')).toBe(4)
  })
  it('BIT Stave Direct: despliega la BIT Stave en un hex vacío a [Range 3], no a 4', () => {
    const s = game([a(), dummy('e', { q: 9, r: 9 })])
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'BIT Stave Direct'), targetHex: { q: 8, r: 4 } })
    const after = ability(s, id, 'BIT Stave Direct', { targetHex: E3 })
    expect(after.rws[`${id}_bit_stave`].position).toEqual(E3)
  })
  it('BIT Stave: los aliados adyacentes reciben −1 de daño de los ataques', () => {
    const gundam = cat('ST01-U01', 'player2', P)
    const s = game([gundam, a({ position: E2 }), cat('EX01-U02', 'player1', { q: 9, r: 9 })])
    s.rws[`${id}_bit_stave`].position = E3
    const after = attack(s, gundam.id, 'Vulcan Guns', id, [5, 5, 5])
    expect(damageTaken(after, id)).toBe(2)
  })
  it('Challenge: se cambia por el aliado defensor a [Range 2] y pasa a ser el defensor', () => {
    const gundam = cat('ST01-U01', 'player2', P)
    let s = game([gundam, makeUnit('e', 'player1', E2, { maxHp: 20, currentHp: 20 }), a({ position: E3 })])
    const rng = dice(5, 5, 5)
    s = run(s, { type: 'ATTACK', unitId: gundam.id, weaponIndex: 0, targetId: 'e' }, 'player2', rng)
    expect(s.pendingResponse).toMatchObject({ forPlayerId: 'player1', trigger: 'before_attack_roll' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Challenge') }, 'player1', rng)
    s = passAll(s, rng)
    expect(s.units[id].position).toEqual(E2)
    expect(s.units.e.position).toEqual(E3)
    expect(damageTaken(s, id)).toBe(3)
    expect(damageTaken(s, 'e')).toBe(0)
  })
})

describe('EX02-U02 Gundam Pharact', () => {
  const id = 'EX02-U02_player1_1'
  const f = (over: Partial<Unit> = {}) => cat('EX02-U02', 'player1', P, over)
  it('Beak Foot: el crítico tira 2 dados adicionales', () => {
    const s = attack(game([f(), dummy('e', E3)]), id, 'Beak Foot', 'e', [9, 1, 1, 5, 5])
    expect(s.lastAttack!.rolls).toHaveLength(5)
  })
  it('Beam Arquebus: desactiva los Shields y el crítico le deja moverse 2', () => {
    const s = attack(game([f(), dummy('e', E3, { upgrades: [shield()] })]), id, 'Beam Arquebus', 'e', [9, 5, 1, 1, 1, 1])
    expect(damageTaken(s, 'e')).toBe(2)
    expect(s.pendingFollowUp).toMatchObject({ unitId: id, move: 2 })
  })
  it('Corax Direct: a [Range 4]; los aliados ganan +1 Accuracy contra enemigos junto a la Corax', () => {
    let s = game([f(), dummy('e', E3)])
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Corax Direct'), targetHex: { q: 9, r: 4 } })
    s = ability(s, id, 'Corax Direct', { targetHex: { q: 6, r: 3 } })
    s = attack(s, id, 'Beak Foot', 'e', [3, 3, 3])
    expect(damageTaken(s, 'e')).toBe(3)
  })
  it('Lockdown: tras el daño, Slow al enemigo atacado si está junto a su Corax', () => {
    let s = game([f({ energy: 1 }), dummy('e', E3)])
    s.rws[`${id}_corax`].position = { q: 8, r: 4 }
    const rng = dice(5, 5, 5)
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_combat_damage' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Lockdown') }, 'player1', rng)
    expect(statuses(passAll(s, rng), 'e')).toEqual(['slow'])
  })
  it('Lockdown: no se ofrece si el enemigo no está junto a la Corax', () => {
    const s = game([f({ energy: 1 }), dummy('e', E3)])
    s.rws[`${id}_corax`].position = { q: 1, r: 1 }
    expect(run(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e' }, 'player1', dice(5, 5, 5)).pendingResponse).toBeNull()
  })
})

describe('EX02-U03 Darilbalde', () => {
  const id = 'EX02-U03_player1_1'
  const d = (over: Partial<Unit> = {}) => cat('EX02-U03', 'player1', P, over)
  it('Shackle Claw: tras tirar se mueve 1 hacia el objetivo; el crítico aplica Disarm', () => {
    const s = attack(game([d(), dummy('e', E2)]), id, 'Shackle Claw', 'e', [9, 1, 1, 1])
    expect(gridDistance(s.units[id].position!, E2)).toBe(1)
    expect(statuses(s, 'e')).toEqual(['disarm'])
  })
  it('Beam Saber: el crítico hace 2 de daño a cada enemigo junto a su Iśvara B Type', () => {
    const s = game([d(), dummy('e', E1), dummy('f', E3)])
    s.rws[`${id}_isvara`].position = E2
    const after = attack(s, id, 'Beam Saber', 'e', [9, 1, 1, 1, 1, 1, 1])
    expect([damageTaken(after, 'e'), damageTaken(after, 'f')]).toEqual([3, 2])
  })
  it('Sundering Strike: Fracture a un enemigo adyacente, no a uno a distancia 2', () => {
    const s = game([d({ energy: 1 }), dummy('e', E1), dummy('f', E2)])
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Sundering Strike'), targetId: 'f' })
    expect(statuses(ability(s, id, 'Sundering Strike', { targetId: 'e' }), 'e')).toEqual(['fracture'])
  })
  it('Iśvara B Type Direct: a [Range 2]; al desplegarse hace 1 de daño al enemigo adyacente elegido', () => {
    const s = game([d(), dummy('e', { q: 6, r: 3 }), dummy('f', { q: 7, r: 4 })])
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Iśvara B Type Direct'), targetHex: E3 })
    const after = ability(s, id, 'Iśvara B Type Direct', { targetHex: E2, targetId: 'f' })
    expect([damageTaken(after, 'e'), damageTaken(after, 'f')]).toEqual([0, 1])
  })
})

describe('PA01-U01 Gundam', () => {
  const id = 'PA01-U01_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('PA01-U01', 'player1', P, over)
  it('Beam Saber: el crítico aplica Fracture; Beam Rifle: el crítico aplica Disarm', () => {
    expect(statuses(attack(game([g(), dummy('e', E1)]), id, 'Beam Saber', 'e', [9, 1, 1]), 'e')).toEqual(['fracture'])
    expect(statuses(attack(game([g(), dummy('e', E3)]), id, 'Beam Rifle', 'e', [9, 1, 1, 1, 1]), 'e')).toEqual(['disarm'])
  })
  it('Toss Away: tras tirar, si ataca, Push 2 al objetivo', () => {
    let s = game([g({ energy: 1 }), dummy('e', E1)])
    const rng = dice(5, 5, 5, 5, 5)
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e' }, 'player1', rng)
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Toss Away') }, 'player1', rng)
    s = passAll(s, rng)
    expect(gridDistance(s.units.e.position!, P)).toBe(3)
    expect(damageTaken(s, 'e')).toBe(5)
  })
  it('Inspiring Presence: otro aliado a [Range 2] ataca → repite hasta 3 fallos', () => {
    const toro = cat('EX01-U02', 'player1', P)
    let s = game([toro, g({ position: { q: 3, r: 5 } }), dummy('e', E1)])
    const rng = dice(1, 1, 1, 6, 6, 6)
    s = run(s, { type: 'ATTACK', unitId: toro.id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_attack_roll' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Inspiring Presence') }, 'player1', rng)
    s = passAll(s, rng)
    expect(damageTaken(s, 'e')).toBe(3)
  })
})

describe('PA01-U02 Guncannon', () => {
  const id = 'PA01-U02_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('PA01-U02', 'player1', P, over)
  it('240mm Low-Recoil Cannon: plantilla con varios objetivos; el crítico aplica Fracture a todos', () => {
    const s = attack(game([g(), dummy('e', E1), dummy('f', E2)]), id, '240mm Low-Recoil Cannon', 'e', [9, 1, 1])
    expect(s.lastAttack!.targets.map(t => t.id).sort()).toEqual(['e', 'f'])
    expect([statuses(s, 'e'), statuses(s, 'f')]).toEqual([['fracture'], ['fracture']])
  })
  it('Beam Rifle: también ataca a cada enemigo adyacente al objetivo; crítico [Damage +1]', () => {
    const s = attack(game([g(), dummy('e', E3), dummy('f', { q: 8, r: 4 })]), id, 'Beam Rifle', 'e', [9, 1, 1, 1, 1, 1, 1, 1])
    expect([damageTaken(s, 'e'), damageTaken(s, 'f')]).toEqual([2, 2])
  })
  it('Stunning Shot: tras el daño, cada objetivo avanza 1 en el Timeline', () => {
    let s = game([g({ energy: 1 }), dummy('e', E3), dummy('f', { q: 8, r: 4 })])
    const before = [getUnitRound(s.timeline, 'e'), getUnitRound(s.timeline, 'f')]
    const rng = dice(5)
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e' }, 'player1', rng)
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Stunning Shot') }, 'player1', rng)
    s = passAll(s, rng)
    expect([getUnitRound(s.timeline, 'e'), getUnitRound(s.timeline, 'f')]).toEqual(before.map(r => r! + 1))
  })
  it('Firing Line: sin moverse, +1 Strength y +1 Accuracy; tras moverse, no', () => {
    const still = attack(game([g(), dummy('e', E3)]), id, 'Beam Rifle', 'e', [3])
    expect(still.lastAttack!.rolls).toHaveLength(8)
    expect(damageTaken(still, 'e')).toBe(1)
    let moved = run(game([g(), dummy('e', { q: 8, r: 4 })]), { type: 'ADVANCE', unitId: id, to: { q: 5, r: 4 } })
    moved = attack(moved, id, 'Beam Rifle', 'e', [3])
    expect(moved.lastAttack!.rolls).toHaveLength(7)
    expect(damageTaken(moved, 'e')).toBe(0)
  })
})

describe('PA01-U03 Guntank', () => {
  const id = 'PA01-U03_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('PA01-U03', 'player1', P, over)
  const wall = (s: GameState) => { s.board['6,4'].terrain = 'elevation_3'; s.board['6,4'].elevation = 3; return s }
  it('120mm Low-Recoil Cannons: ignora la línea de visión', () => {
    const s = wall(game([g(), dummy('e', E3)]))
    run(s, { type: 'ATTACK', unitId: id, weaponIndex: weaponIndex(s.units[id], '120mm Low-Recoil Cannons'), targetId: 'e' })
    const delta = wall(game([cat('EX01-U03', 'player1', P), dummy('e', E3)]))
    reject(delta, { type: 'ATTACK', unitId: 'EX01-U03_player1_1', weaponIndex: 0, targetId: 'e' })
  })
  it('120mm Low-Recoil Cannons: el crítico aplica Disarm', () => {
    expect(statuses(attack(game([g(), dummy('e', E3)]), id, '120mm Low-Recoil Cannons', 'e', [9, 1]), 'e')).toEqual(['disarm'])
  })
  it('Quadruple Bop Missile: plantilla con varios objetivos; crítico [Damage +1]', () => {
    const s = attack(game([g(), dummy('e', E1), dummy('f', E2)]), id, 'Quadruple Bop Missile', 'f', [9, 1, 1, 1, 1])
    expect(s.lastAttack!.targets.map(t => t.id).sort()).toEqual(['e', 'f'])
    expect([damageTaken(s, 'e'), damageTaken(s, 'f')]).toEqual([2, 2])
  })
  it('Coordinated Payload: +2 Strength por cada otro aliado a [Range 3]', () => {
    let s = game([g({ energy: 1 }), cat('EX01-U02', 'player1', { q: 3, r: 4 }), cat('EX01-U03', 'player1', { q: 4, r: 6 }), dummy('e', E3)])
    const rng = dice()
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Coordinated Payload') }, 'player1', rng)
    s = passAll(s, rng)
    expect(s.lastAttack!.rolls).toHaveLength(6)
  })
  it('Crowd Control: si daña a 2 o más enemigos, roba 1 carta', () => {
    const s = game([g(), dummy('e', E1), dummy('f', E2)])
    s.players.player1.tactics.deck = [card('ST01-T07')]
    const after = attack(s, id, 'Quadruple Bop Missile', 'f', [5, 1, 1, 1, 1])
    expect(after.players.player1.tactics.hand.map(c => c.id)).toEqual(['ST01-T07'])
    const one = game([g(), dummy('e', E2)])
    one.players.player1.tactics.deck = [card('ST01-T07')]
    expect(attack(one, id, 'Quadruple Bop Missile', 'e', [5, 1, 1, 1, 1]).players.player1.tactics.hand).toHaveLength(0)
  })
})

// ─── DELUXE SET 01 ────────────────────────────────────────────────────────────

describe('DX01-U01 Gundam', () => {
  const id = 'DX01-U01_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('DX01-U01', 'player1', P, over)
  it('Beam Rifle: el crítico aplica Fracture tras el daño', () => {
    expect(statuses(attack(game([g(), dummy('e', E3)]), id, 'Beam Rifle', 'e', [9, 1, 1, 1]), 'e')).toEqual(['fracture'])
  })
  it('Hyper Bazooka: [Strength +3] contra enemigos de 9 VP o más; crítico +1 por crítico', () => {
    expect(attack(game([g(), dummy('e', E3, { vp: 8 })]), id, 'Hyper Bazooka', 'e', []).lastAttack!.rolls).toHaveLength(7)
    const big = attack(game([g(), dummy('e', E3, { vp: 9 })]), id, 'Hyper Bazooka', 'e', [9, 9, 1, 1, 1, 1, 1, 1, 1, 1])
    expect(big.lastAttack!.rolls).toHaveLength(10)
    expect(damageTaken(big, 'e')).toBe(4)
  })
  it('Newtype Reflexes: tras tirar, pone 2 dados elegidos a crítico', () => {
    let s = game([g({ energy: 1 }), dummy('e', E3)])
    const rng = dice(1, 5, 1, 1)
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_attack_roll' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Newtype Reflexes'), choice: '0,3' }, 'player1', rng)
    s = passAll(s, rng)
    expect(s.lastAttack!.rolls).toEqual([10, 5, 1, 10])
    expect(statuses(s, 'e')).toEqual(['fracture'])
  })
  it('Federation Icon: otro aliado Earth Federation a 4 hexes o menos Moves 2', () => {
    const ally = cat('DX01-U04', 'player1', { q: 4, r: 7 })
    const s = game([g(), ally, cat('DX01-U07', 'player1', { q: 1, r: 4 }), dummy('e', FAR9)])
    const after = ability(s, id, 'Federation Icon', { targetId: ally.id, targetHex: { q: 6, r: 7 } })
    expect(after.units[ally.id].position).toEqual({ q: 6, r: 7 })
    expect(after.hasUsedPrimaryAction).toBe(false)
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: 1, targetId: 'DX01-U07_player1_1', targetHex: { q: 1, r: 6 } })   // Zaku I no es EF
    const far = game([g(), cat('DX01-U04', 'player1', { q: 9, r: 4 }), dummy('e', FAR9)])
    reject(far, { type: 'USE_ABILITY', unitId: id, abilityIndex: 1, targetId: 'DX01-U04_player1_1', targetHex: { q: 9, r: 6 } })
  })
})

describe('DX01-U02 Guncannon', () => {
  const id = 'DX01-U02_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('DX01-U02', 'player1', P, over)
  it('240mm Low-Recoil Cannon: un solo objetivo a 3; el crítico aplica Disarm', () => {
    const s = attack(game([g(), dummy('e', E3), dummy('f', { q: 7, r: 5 })]), id, '240mm Low-Recoil Cannon', 'e', [9, 1, 1])
    expect(s.lastAttack!.targets.map(t => t.id)).toEqual(['e'])
    expect(statuses(s, 'e')).toEqual(['disarm'])
  })
  it('Beam Rifle: Push 2 al objetivo tras tirar; el crítico da 1 Energy', () => {
    const s = attack(game([g(), dummy('e', E1)]), id, 'Beam Rifle', 'e', [9, 1, 1, 1])
    expect(gridDistance(s.units.e.position!, P)).toBe(3)
    expect(s.units[id].energy).toBe(1)
  })
  it('Cowardly Shot: tras el daño, Slow al objetivo', () => {
    let s = game([g({ energy: 1 }), dummy('e', E3)])
    const rng = dice(5)
    s = run(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Cowardly Shot') }, 'player1', rng)
    expect(statuses(passAll(s, rng), 'e')).toEqual(['slow'])
  })
  it('Reactive Fire: si un enemigo acaba su movimiento a su lado, le hace 2 de daño', () => {
    const mover = cat('ST01-U04', 'player2', { q: 8, r: 4 })
    let s = game([mover, g()])
    s = run(s, { type: 'ADVANCE', unitId: mover.id, to: E1 }, 'player2')
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_enemy_advance', forPlayerId: 'player1' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Reactive Fire') }, 'player1')
    expect(damageTaken(s, mover.id)).toBe(2)
  })
  it('Reactive Fire: no se ofrece si el enemigo acaba lejos', () => {
    const mover = cat('ST01-U04', 'player2', { q: 9, r: 4 })
    expect(run(game([mover, g()]), { type: 'ADVANCE', unitId: mover.id, to: E3 }, 'player2').pendingResponse).toBeNull()
  })
})

describe('DX01-U03 Guntank', () => {
  const id = 'DX01-U03_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('DX01-U03', 'player1', P, over)
  it('Quadruple Bop Missile: plantilla de 7 hexes; crítico [Damage +1]', () => {
    const s = attack(game([g(), dummy('e', E1), dummy('f', E2)]), id, 'Quadruple Bop Missile', 'f', [9, 1, 1])
    expect(s.lastAttack!.targets.map(t => t.id).sort()).toEqual(['e', 'f'])
    expect(damageTaken(s, 'f')).toBe(2)
  })
  it('Long Range Assault: el 120mm gana [Range +3] e ignora la LoS esta activación', () => {
    const s = game([g({ energy: 1 }), dummy('e', { q: 9, r: 4 })])
    s.board['6,4'].terrain = 'elevation_3'
    s.board['6,4'].elevation = 3
    reject(s, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e' })
    const after = ability(s, id, 'Long Range Assault')
    run(after, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e' })
  })
  it('Entrenched: junto a un Objetivo gana [Strength +2] y los enemigos no la mueven', () => {
    const s = game([g(), dummy('e', E1)])
    expect(attack(s, id, 'Quadruple Bop Missile', 'e', []).lastAttack!.rolls).toHaveLength(3)
    s.board['4,5'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: null }
    expect(attack(s, id, 'Quadruple Bop Missile', 'e', []).lastAttack!.rolls).toHaveLength(5)
    // Un enemigo intenta empujarla con el crítico de la Knuckle Shield
    const zaku = cat('DX01-U07', 'player2', E1)
    const pushed = game([zaku, g()])
    pushed.board['4,5'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: null }
    const after = attack(pushed, zaku.id, 'Knuckle Shield', id, [9, 1, 1])
    expect(after.units[id].position).toEqual(P)
  })
  it('Fueled: al desplegarse gana 1 Energy', () => {
    const s = game([g({ position: null }), dummy('e', FAR9)])
    s.players.player1.deployHex = { q: 0, r: 7 }
    const after = beginActivation(s)
    expect(after.units[id].position).toEqual({ q: 0, r: 7 })
    expect(after.units[id].energy).toBe(1)
  })
})

describe('DX01-U04 GM', () => {
  const id = 'DX01-U04_player1_1'
  const g = (over: Partial<Unit> = {}) => cat('DX01-U04', 'player1', P, over)
  it('Beam Spray Gun: [Accuracy +1] (un 3 impacta); crítico Push 1', () => {
    const s = attack(game([g(), dummy('e', E2)]), id, 'Beam Spray Gun', 'e', [3, 9])
    expect(damageTaken(s, 'e')).toBe(2)
    expect(gridDistance(s.units.e.position!, P)).toBe(3)
  })
  it('Beam Saber: el crítico destruye 1 Upgrade del objetivo', () => {
    const s = attack(game([g(), dummy('e', E1, { upgrades: [strengthUp(), speedUp()] })]), id, 'Beam Saber', 'e', [9, 1, 1, 1, 1, 1])
    expect(upgrades(s, 'e')).toBe(1)
  })
  it('Guard: si hizo Challenge en este ataque, gana 1 Shield tras la tirada', () => {
    const enemy = cat('ST01-U01', 'player2', P)
    const rng = dice(1, 1, 1)
    let g2 = game([enemy, makeUnit('d', 'player1', E2, { maxHp: 20, currentHp: 20 }), g({ position: E3, energy: 1 })])
    g2 = run(g2, { type: 'ATTACK', unitId: enemy.id, weaponIndex: 0, targetId: 'd' }, 'player2', rng)
    g2 = run(g2, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(g2.units[id], 'Challenge') }, 'player1', rng)
    while (g2.pendingResponse && g2.pendingResponse.trigger !== 'after_attack_roll') g2 = run(g2, { type: 'PASS_RESPONSE' }, g2.pendingResponse.forPlayerId, rng)
    expect(g2.pendingResponse).toMatchObject({ trigger: 'after_attack_roll', forPlayerId: 'player1' })
    g2 = run(g2, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(g2.units[id], 'Guard') }, 'player1', rng)
    expect(upgrades(passAll(g2, rng), id, 'shield')).toBe(1)
  })
  it('Basic Model: al caer avanza 1 en el Timeline en vez de 2', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = game([enemy, g({ currentHp: 1 }), cat('ST01-U02', 'player1', { q: 1, r: 1 }, { currentHp: 1 })])
    const before = getUnitRound(s.timeline, id)!
    const after = attack(s, enemy.id, 'Beam Saber', id, [5])
    expect(after.units[id].position).toBeNull()
    expect(getUnitRound(after.timeline, id)).toBe(before + 1)
  })
})

describe('DX01-U05 Ball', () => {
  const id = 'DX01-U05_player1_1'
  const b = (over: Partial<Unit> = {}) => cat('DX01-U05', 'player1', P, over)
  it('180mm Cannon: el crítico da 1 Energy', () => {
    expect(attack(game([b(), dummy('e', E3)]), id, '180mm Cannon', 'e', [9, 1, 1]).units[id].energy).toBe(1)
  })
  it('Emergency Repairs: otro aliado a [Range 3] repara 1 por cada Garrison rescatada', () => {
    const ally = cat('DX01-U04', 'player1', E2, { currentHp: 4 })
    const s = game([b({ energy: 1 }), ally, dummy('e', FAR9)])
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: 0, targetId: ally.id })   // sin Garrisons rescatadas
    s.players.player1.garrisonsRescued = 3
    expect(ability(s, id, 'Emergency Repairs', { targetId: ally.id }).units[ally.id].currentHp).toBe(7)
  })
  it('Attitude Control Vernier: tras rescatar una Garrison, Move 2', () => {
    let s = game([b(), dummy('e', FAR9)])
    s.board['4,5'].garrisonToken = { id: 'g', owner: 'player1', hp: 1 }
    s = run(s, { type: 'RESCUE', unitId: id, garrisonId: 'g' })
    expect(s.pendingFollowUp).toMatchObject({ unitId: id, move: 2 })
    s = run(s, { type: 'FOLLOW_UP', to: E2, targetId: null })
    expect(s.units[id].position).toEqual(E2)
  })
})

describe('DX01-U07 Zaku I', () => {
  const id = 'DX01-U07_player1_1'
  const z = (over: Partial<Unit> = {}) => cat('DX01-U07', 'player1', P, over)
  it('Knuckle Shield: el crítico empuja 2; Zaku Bazooka: crítico [Damage +1]', () => {
    expect(gridDistance(attack(game([z(), dummy('e', E1)]), id, 'Knuckle Shield', 'e', [9, 1, 1]).units.e.position!, P)).toBe(3)
    expect(damageTaken(attack(game([z(), dummy('e', E3)]), id, 'Zaku Bazooka', 'e', [9, 1, 1, 1, 1]), 'e')).toBe(2)
  })
  it('Push Through: Move 1 y Push 2 a un enemigo adyacente', () => {
    const s = ability(game([z({ energy: 1 }), dummy('e', E2)]), id, 'Push Through', { targetHex: E1, targetId: 'e' })
    expect(s.units[id].position).toEqual(E1)
    expect(gridDistance(s.units.e.position!, E1)).toBe(3)
  })
})

describe('DX01-U08 Rick Dom', () => {
  const id = 'DX01-U08_player1_1'
  const d = (over: Partial<Unit> = {}) => cat('DX01-U08', 'player1', P, over)
  it('Heat Saber: el crítico aplica Slow; Giant Bazooka destruye 1 Upgrade tras tirar', () => {
    expect(statuses(attack(game([d(), dummy('e', E1)]), id, 'Heat Saber', 'e', [9, 1, 1, 1]), 'e')).toEqual(['slow'])
    expect(upgrades(attack(game([d(), dummy('e', E3, { upgrades: [shield(), shield()] })]), id, 'Giant Bazooka', 'e', []), 'e')).toBe(1)
  })
  it('Tri-Star Assault: si un enemigo a [Range 4] atacó a otro aliado, le hace 3 de daño', () => {
    const enemy = cat('ST01-U01', 'player2', P)
    let s = game([enemy, makeUnit('a', 'player1', E2, { maxHp: 20, currentHp: 20 }), d({ position: { q: 4, r: 7 }, energy: 1 })])
    const rng = dice(5, 5, 5)
    s = run(s, { type: 'ATTACK', unitId: enemy.id, weaponIndex: 0, targetId: 'a' }, 'player2', rng)
    while (s.pendingResponse && s.pendingResponse.trigger !== 'after_combat_damage') s = run(s, { type: 'PASS_RESPONSE' }, s.pendingResponse.forPlayerId, rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_combat_damage', forPlayerId: 'player1' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Tri-Star Assault') }, 'player1', rng)
    expect(damageTaken(passAll(s, rng), enemy.id)).toBe(3)
  })
})

describe('DX01-U09 Zeong y Zeong Head', () => {
  const id = 'DX01-U09_player1_1'
  const z = (over: Partial<Unit> = {}) => cat('DX01-U09', 'player1', P, over)
  it('Waist Mega Particle Cannon: el crítico aplica Slow', () => {
    expect(statuses(attack(game([z(), dummy('e', E2)]), id, 'Waist Mega Particle Cannon', 'e', [9, 1, 1, 1]), 'e')).toEqual(['slow'])
  })
  it('Arm Mega Particle Cannon: gastar 1 Energy da [Strength +2]; no más de 1', () => {
    const s = game([z({ energy: 2 }), dummy('e', E2)])
    reject(s, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e', spendEnergy: 2 })
    const after = passAll(run(s, { type: 'ATTACK', unitId: id, weaponIndex: 1, targetId: 'e', spendEnergy: 1 }))
    expect(after.lastAttack!.rolls).toHaveLength(8)
    expect(after.units[id].energy).toBe(1)
  })
  it('Emergency Escape: en vez de caer se transforma en Zeong Head sin daño', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = attack(game([enemy, z({ currentHp: 2, energy: 1 })]), enemy.id, 'Beam Saber', id, [5, 5, 5])
    expect(s.units[id]).toMatchObject({ name: 'Zeong Head', currentHp: 3, maxHp: 3, energy: 0, position: P })
    expect(s.players.player2.vp).toBe(0)
    // sin Energy, cae
    expect(attack(game([enemy, z({ currentHp: 2 })]), enemy.id, 'Beam Saber', id, [5, 5, 5]).units[id].position).toBeNull()
  })
  it('Vengeful Echo: al caer Zeong Head, el rival gana 9 VP y vuelve a la Reserva como Zeong', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const head = cat('DX01-U09A', 'player1', P, { id })
    const s = attack(game([enemy, head]), enemy.id, 'Beam Saber', id, [5, 5, 5])
    expect(s.players.player2.vp).toBe(9)
    expect(s.units[id]).toMatchObject({ name: 'Zeong', position: null, currentHp: 13, maxHp: 13 })
  })
  it('Judgement of Zeon: +1 al daño no de combate de aliados Zeon a 4 hexes (no al de combate)', () => {
    const zaku = cat('DX01-U07', 'player1', P)
    const near = game([zaku, z({ position: { q: 4, r: 7 } }), dummy('e', E2)])
    expect(damageTaken(play(near, zaku.id, 'DX01-T21', { targetId: 'e' }), 'e')).toBe(2)
    const far = game([zaku, z({ position: { q: 9, r: 9 } }), dummy('e', E2)])
    expect(damageTaken(play(far, zaku.id, 'DX01-T21', { targetId: 'e' }), 'e')).toBe(1)
    expect(damageTaken(attack(game([zaku, z({ position: { q: 4, r: 6 } }), dummy('e', E1)]), zaku.id, 'Knuckle Shield', 'e', [5, 1, 1]), 'e')).toBe(1)
  })
})

describe('DX01-U10 Zaku Minelayer y Space Mines', () => {
  const id = 'DX01-U10_player1_1'
  const m = (over: Partial<Unit> = {}) => cat('DX01-U10', 'player1', P, over)
  it('Heat Hawk: crítico Disarm; Machine Gun: crítico Push 2', () => {
    expect(statuses(attack(game([m(), dummy('e', E1)]), id, 'Heat Hawk', 'e', [9, 1, 1]), 'e')).toEqual(['disarm'])
    expect(gridDistance(attack(game([m(), dummy('e', E1)]), id, 'Machine Gun', 'e', [9, 1, 1, 1, 1]).units.e.position!, P)).toBe(3)
  })
  it('Mine Cluster: despliega hasta 2 Space Mines en hexes vacíos a [Range 3]', () => {
    const s = game([m({ energy: 3 }), dummy('e', FAR9)])
    expect(s.units[id].supply).toEqual({ space_mine: 6 })
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: 0, choices: ['5,4', '6,4', '7,4'] })
    reject(s, { type: 'USE_ABILITY', unitId: id, abilityIndex: 0, choices: ['8,4'] })
    const after = ability(s, id, 'Mine Cluster', { choices: ['6,4', '6,5'] })
    expect(Object.values(after.tokens!).map(t => [t.kind, hexKey(t.position)])).toEqual([['space_mine', '6,4'], ['space_mine', '6,5']])
    expect(after.units[id].supply!.space_mine).toBe(4)
  })
  it('Space Mine: detona cuando un enemigo acaba su movimiento al lado (2 de daño) y vuelve a la reserva', () => {
    const enemy = cat('ST01-U04', 'player2', { q: 9, r: 4 })
    let s = game([enemy, m({ position: { q: 0, r: 0 }, supply: { space_mine: 5 } })])
    s.tokens = { space_mine_1: { id: 'space_mine_1', kind: 'space_mine', owner: 'player1', sourceUnitId: id, position: { q: 6, r: 4 } } }
    s = run(s, { type: 'ADVANCE', unitId: enemy.id, to: E3 }, 'player2')
    expect(damageTaken(s, enemy.id)).toBe(2)
    expect(s.tokens).toEqual({})
    expect(s.units[id].supply!.space_mine).toBe(6)
  })
  it('Space Mine: las unidades aliadas no la detonan', () => {
    let s = game([m({ supply: { space_mine: 5 } }), dummy('e', FAR9)])
    s.tokens = { space_mine_1: { id: 'space_mine_1', kind: 'space_mine', owner: 'player1', sourceUnitId: id, position: { q: 7, r: 4 } } }
    s = run(s, { type: 'ADVANCE', unitId: id, to: E2 })
    expect(Object.keys(s.tokens!)).toEqual(['space_mine_1'])
  })
  it('Mine Pack Thrusters: Move 1 hacia una Space Mine y recoge las que tiene al lado', () => {
    let s = game([m({ supply: { space_mine: 4 } }), dummy('e', FAR9)])
    s.tokens = {
      a: { id: 'a', kind: 'space_mine', owner: 'player1', sourceUnitId: id, position: E2 },
      b: { id: 'b', kind: 'space_mine', owner: 'player1', sourceUnitId: id, position: { q: 1, r: 1 } },
    }
    s = ability(s, id, 'Mine Pack Thrusters', { targetHex: E1 })
    expect(s.units[id].position).toEqual(E1)
    expect(Object.keys(s.tokens!)).toEqual(['b'])
    expect(s.units[id].supply!.space_mine).toBe(5)
  })
})

describe('DX01-U11 Oggo', () => {
  const id = 'DX01-U11_player1_1'
  const o = (over: Partial<Unit> = {}) => cat('DX01-U11', 'player1', P, over)
  it('120mm Machine Gun: el crítico aplica Disarm', () => {
    expect(statuses(attack(game([o(), dummy('e', E3)]), id, '120mm Machine Gun', 'e', [9, 1, 1]), 'e')).toEqual(['disarm'])
  })
  it('Saturated Fire: el 120mm ataca a un enemigo más a [Range 3] esta activación', () => {
    let s = game([o({ energy: 1 }), dummy('e', E3), dummy('f', { q: 4, r: 7 })])
    reject(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e', extraTargetIds: ['f'] })
    s = ability(s, id, 'Saturated Fire')
    s = passAll(run(s, { type: 'ATTACK', unitId: id, weaponIndex: 0, targetId: 'e', extraTargetIds: ['f'] }, 'player1', dice(5, 5, 1)))
    expect([damageTaken(s, 'e'), damageTaken(s, 'f')]).toEqual([2, 2])
  })
  it('Artillery Support: 1 de daño a cada enemigo a [Range 3] atacado por otro aliado', () => {
    const zaku = cat('DX01-U07', 'player1', P)
    let s = game([zaku, o({ position: { q: 4, r: 6 } }), dummy('e', E1)])
    const rng = dice(1, 1, 1)
    s = run(s, { type: 'ATTACK', unitId: zaku.id, weaponIndex: 0, targetId: 'e' }, 'player1', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_combat_damage', forPlayerId: 'player1' })
    s = run(s, { type: 'USE_RESPONSE_ABILITY', unitId: id, abilityIndex: abilityIndex(s.units[id], 'Artillery Support') }, 'player1', rng)
    expect(damageTaken(passAll(s, rng), 'e')).toBe(1)
  })
})
