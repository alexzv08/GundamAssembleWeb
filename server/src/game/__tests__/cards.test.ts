// Cada carta de Tactics oficial (card_library.json) contra su texto, con las
// unidades reales. Tablero plano de 10×10; quien juega está en P.
import { describe, it, expect } from 'vitest'
import type { GameState, PlayerId, Unit } from '../../types'
import { getUnitRound } from '../timeline'
import { gridDistance, getNeighbors, hexKey } from '../hexGrid'
import {
  cat, card, game, makeUnit, dice, run, reject, passAll, damageTaken, statuses, upgrades, weaponIndex,
} from './helpers'

const P = { q: 4, r: 4 }
const E1 = { q: 5, r: 4 }
const E2 = { q: 6, r: 4 }
const E3 = { q: 7, r: 4 }
const FAR = { q: 9, r: 9 }

const dummy = (id: string, pos: { q: number; r: number } | null, over: Partial<Unit> = {}) =>
  makeUnit(id, 'player2', pos, { maxHp: 20, currentHp: 20, vp: 5, ...over })
const ally = (id: string, pos: { q: number; r: number }, over: Partial<Unit> = {}) =>
  makeUnit(id, 'player1', pos, { maxHp: 20, currentHp: 20, ...over })
const shield = () => ({ type: 'shield' as const, value: 1, active: true })
const strengthUp = () => ({ type: 'attack' as const, value: 1 })
const speedUp = () => ({ type: 'movement' as const, value: 1 })

function hand(s: GameState, player: PlayerId, ...ids: string[]): GameState {
  s.players[player].tactics.hand = ids.map(card)
  return s
}

type Extra = { targetId?: string; targetHex?: { q: number; r: number }; choice?: string; choices?: string[] }
function play(s: GameState, unitId: string, cardId: string, extra: Extra = {}, rolls: number[] = []): GameState {
  if (!s.players[s.activePlayerId].tactics.hand.some(c => c.id === cardId)) hand(s, s.activePlayerId, cardId)
  const rng = dice(...rolls)
  return passAll(run(s, { type: 'PLAY_CARD', unitId, cardId, ...extra }, s.activePlayerId, rng), rng)
}
function playRejected(s: GameState, unitId: string, cardId: string, extra: Extra = {}): string {
  if (!s.players[s.activePlayerId].tactics.hand.some(c => c.id === cardId)) hand(s, s.activePlayerId, cardId)
  return reject(s, { type: 'PLAY_CARD', unitId, cardId, ...extra })
}

// Ataque en el que `player` juega `cardId` en cuanto se abre su ventana con ese momento
function attackWith(s: GameState, unitId: string, weaponName: string, targetId: string, rolls: number[], player: PlayerId, cardId: string): GameState {
  const rng = dice(...rolls)
  const trigger = card(cardId).effectData!.trigger
  s = run(s, { type: 'ATTACK', unitId, weaponIndex: weaponIndex(s.units[unitId], weaponName), targetId }, s.activePlayerId, rng)
  let played = false
  let guard = 0
  while (s.pendingResponse && guard++ < 20) {
    const pr = s.pendingResponse
    if (!played && pr.forPlayerId === player && pr.trigger === trigger) {
      s = run(s, { type: 'PLAY_RESPONSE', cardId }, player, rng)
      played = true
    } else s = run(s, { type: 'PASS_RESPONSE' }, pr.forPlayerId, rng)
  }
  expect(played, `${cardId} no se pudo jugar`).toBe(true)
  return s
}
function attack(s: GameState, unitId: string, weaponName: string, targetId: string, rolls: number[]): GameState {
  const rng = dice(...rolls)
  return passAll(run(s, { type: 'ATTACK', unitId, weaponIndex: weaponIndex(s.units[unitId], weaponName), targetId }, s.activePlayerId, rng), rng)
}

describe('EX01 — Unicorn, Torohachi, Delta Plus y Londo Bell', () => {
  const unicorn = (over: Partial<Unit> = {}) => cat('EX01-U01', 'player1', P, over)
  const toro = (over: Partial<Unit> = {}) => cat('EX01-U02', 'player1', P, over)
  const delta = (over: Partial<Unit> = {}) => cat('EX01-U03', 'player1', P, over)

  it('Psycho-Frame Overload: daño igual a sus Upgrades a un enemigo a [Range 2]', () => {
    const ups = [strengthUp(), speedUp(), shield()]
    expect(damageTaken(play(game([unicorn({ upgrades: ups }), dummy('e', E2)]), unicorn().id, 'EX01-T01', { targetId: 'e' }), 'e')).toBe(3)
    playRejected(game([unicorn({ upgrades: ups }), dummy('e', E3)]), unicorn().id, 'EX01-T01', { targetId: 'e' })
  })
  it('Psycho-Frame Overload: solo la puede jugar Unicorn (firma)', () => {
    playRejected(game([delta(), dummy('e', E2)]), delta().id, 'EX01-T01', { targetId: 'e' })
  })
  it('Critical Rescue: Moves 5 y rescata cada Garrison aliada junto a la que acaba (no las que ya tenía al lado)', () => {
    const s = game([toro(), dummy('e', FAR)])
    s.board['3,4'].garrisonToken = { id: 'near', owner: 'player1', hp: 1 }
    s.board['9,4'].garrisonToken = { id: 'g1', owner: 'player1', hp: 1 }
    s.board['8,3'].garrisonToken = { id: 'g2', owner: 'player1', hp: 1 }
    const after = play(s, toro().id, 'EX01-T02', { targetHex: { q: 8, r: 4 } })
    expect(after.players.player1.garrisonsRescued).toBe(2)
    expect(after.board['3,4'].garrisonToken).not.toBeNull()
    expect(upgrades(after, toro().id, 'shield')).toBe(2)   // Supply tras cada rescate
  })
  it('Swift Appropriation: Delta Plus se lleva 1 Energy y la Upgrade elegida de una unidad a [Range 3]', () => {
    const s = game([delta(), dummy('e', E3, { energy: 2, upgrades: [strengthUp(), shield()] })])
    const after = play(s, delta().id, 'EX01-T03', { targetId: 'e', choice: 'shield' })
    expect(after.units[delta().id].energy).toBe(1)
    expect(after.units.e.energy).toBe(1)
    expect(after.units[delta().id].upgrades).toEqual([shield()])
    expect(after.units.e.upgrades).toEqual([strengthUp()])
  })
  it('Full System Burn: la unidad Londo Bell activa gana Speed +3 y Hover; otras no pueden', () => {
    let s = play(game([delta(), dummy('e', FAR)]), delta().id, 'EX01-T04')
    s.board['5,4'].terrain = 'impassable'
    run(s, { type: 'ADVANCE', unitId: delta().id, to: { q: 4, r: 0 } })
    playRejected(game([cat('ST01-U01', 'player1', P), dummy('e', FAR)]), 'ST01-U01_player1_1', 'EX01-T04')
  })
  it('On-Site Integration: 1 Upgrade a elegir', () => {
    expect(upgrades(play(game([delta(), dummy('e', FAR)]), delta().id, 'EX01-T05', { choice: 'shield' }), delta().id, 'shield')).toBe(1)
    playRejected(game([delta(), dummy('e', FAR)]), delta().id, 'EX01-T05')
  })
  it('Salvage Systems: Repairs 3 y, si queda con todo el HP, gana 1 Energy', () => {
    const full = play(game([delta({ currentHp: 8 }), dummy('e', FAR)]), delta().id, 'EX01-T06')
    expect([full.units[delta().id].currentHp, full.units[delta().id].energy]).toEqual([11, 1])
    const part = play(game([delta({ currentHp: 6 }), dummy('e', FAR)]), delta().id, 'EX01-T06')
    expect([part.units[delta().id].currentHp, part.units[delta().id].energy]).toEqual([9, 0])
  })
  it('Special OPs: hasta 3 unidades Londo Bell ganan Upgrades distintas', () => {
    const s = game([delta(), unicorn({ position: { q: 1, r: 1 } }), toro({ position: { q: 1, r: 8 } }), dummy('e', FAR)])
    const after = play(s, delta().id, 'EX01-T07', { choices: [`${delta().id}=attack`, `${unicorn().id}=shield`] })
    expect([upgrades(after, delta().id, 'attack'), upgrades(after, unicorn().id, 'shield')]).toEqual([1, 1])
    playRejected(s, delta().id, 'EX01-T07', { choices: [`${delta().id}=attack`, `${unicorn().id}=attack`] })
    playRejected(s, delta().id, 'EX01-T07', { choices: [`${toro().id}=attack`] })
  })
  it('Target Reacquisition: repite todos los fallos y roba 1 carta si repite 3 o más', () => {
    const s = hand(game([delta(), dummy('e', E3)]), 'player1', 'EX01-T08')
    s.players.player1.tactics.deck = [card('ST01-T07')]
    const after = attackWith(s, delta().id, 'Twin-Barreled Grenade Launcher', 'e', [1, 2, 3, 5, 5, 5], 'player1', 'EX01-T08')
    expect(damageTaken(after, 'e')).toBe(3)
    expect(after.players.player1.tactics.hand.map(c => c.id)).toEqual(['ST01-T07'])
  })
  it("Grunt's Guard: el defensor de menos VP que el atacante recibe −4", () => {
    // (Unicorn no sirve: Newtype Destroyer bloquea las Response del rival)
    const gundam = cat('ST01-U01', 'player1', P)
    const s = hand(game([gundam, dummy('e', E1, { vp: 5 })]), 'player2', 'EX01-T09')
    const after = attackWith(s, gundam.id, 'Beam Saber', 'e', [5, 5, 5, 5, 1, 1], 'player2', 'EX01-T09')
    expect(damageTaken(after, 'e')).toBe(0)
  })
  it("Grunt's Guard: no se puede jugar si el defensor vale lo mismo o más", () => {
    const s = hand(game([toro(), dummy('e', E1, { vp: 10 })]), 'player2', 'EX01-T09')
    const after = run(s, { type: 'ATTACK', unitId: toro().id, weaponIndex: 0, targetId: 'e' }, 'player1', dice(5, 5, 5))
    expect(after.pendingResponse).toBeNull()
  })
})

describe('EX02 — Aerial, Pharact, Darilbalde y Asticassia', () => {
  const aerial = (over: Partial<Unit> = {}) => cat('EX02-U01', 'player1', P, over)
  const pharact = (over: Partial<Unit> = {}) => cat('EX02-U02', 'player1', P, over)
  const dari = (over: Partial<Unit> = {}) => cat('EX02-U03', 'player1', P, over)
  const BIT = 'EX02-U01_player1_1_bit_stave'
  const CORAX = 'EX02-U02_player1_1_corax'
  const ISVARA = 'EX02-U03_player1_1_isvara'

  it('Bit Assault: recoloca todas las RWS (aliadas y enemigas) y cada una hace 1 de daño a un enemigo adyacente', () => {
    const enemyPharact = cat('EX02-U02', 'player2', FAR)
    const s = game([aerial(), enemyPharact, dummy('e', E3)])
    s.rws[BIT].position = { q: 1, r: 1 }
    s.rws['EX02-U02_player2_1_corax'].position = { q: 1, r: 7 }
    const after = play(s, aerial().id, 'EX02-T01', { choices: [`${BIT}=8,4`, 'EX02-U02_player2_1_corax=0,0'] })
    expect(after.rws[BIT].position).toEqual({ q: 8, r: 4 })
    expect(after.rws['EX02-U02_player2_1_corax'].position).toEqual({ q: 0, r: 0 })
    expect(damageTaken(after, 'e')).toBe(1)
  })
  it('Bit Assault: sin RWS en el tablero no se puede jugar', () => {
    playRejected(game([aerial(), dummy('e', E3)]), aerial().id, 'EX02-T01', { choices: [] })
  })
  it('Cold Silence: los enemigos adyacentes a la Corax avanzan 1 en el Timeline', () => {
    const s = game([pharact(), dummy('e', E3), dummy('f', { q: 1, r: 1 })])
    s.rws[CORAX].position = { q: 8, r: 4 }
    const before = [getUnitRound(s.timeline, 'e')!, getUnitRound(s.timeline, 'f')!]
    const after = play(s, pharact().id, 'EX02-T02')
    expect([getUnitRound(after.timeline, 'e'), getUnitRound(after.timeline, 'f')]).toEqual([before[0] + 1, before[1]])
  })
  it('Iśvara Assault: se coloca junto a su Iśvara B Type y sus ataques hacen +2 de daño', () => {
    const s = game([dari(), dummy('e', { q: 8, r: 4 })])
    s.rws[ISVARA].position = { q: 8, r: 6 }
    playRejected(s, dari().id, 'EX02-T03', { targetHex: { q: 7, r: 4 } })
    let after = play(s, dari().id, 'EX02-T03', { targetHex: { q: 7, r: 5 } })
    after = attack(after, dari().id, 'Beam Saber', 'e', [5])
    expect(damageTaken(after, 'e')).toBe(3)
  })
  it('Dismantle: destruye todas las Upgrades de un enemigo junto a una RWS aliada', () => {
    const s = game([aerial(), dummy('e', E3, { upgrades: [strengthUp(), shield()] }), dummy('f', E2, { upgrades: [strengthUp()] })])
    s.rws[BIT].position = { q: 8, r: 4 }
    expect(play(s, aerial().id, 'EX02-T04', { targetId: 'e' }).units.e.upgrades).toEqual([])
    playRejected(s, aerial().id, 'EX02-T04', { targetId: 'f' })
  })
  it('Drone Assault: cada RWS aliada hace 1 de daño a un enemigo adyacente elegido', () => {
    const s = game([aerial(), pharact({ position: { q: 1, r: 1 } }), dummy('e', E3), dummy('f', { q: 7, r: 6 })])
    s.rws[BIT].position = { q: 8, r: 4 }
    s.rws[CORAX].position = { q: 7, r: 5 }
    const after = play(s, aerial().id, 'EX02-T05', { choices: [`${BIT}=7,4`, `${CORAX}=7,6`] })
    expect([damageTaken(after, 'e'), damageTaken(after, 'f')]).toEqual([1, 1])
  })
  it('Interference Pattern: Disarm a cada enemigo a [Range 3] de la unidad Asticassia activa', () => {
    const after = play(game([aerial(), dummy('e', E3), dummy('f', { q: 8, r: 4 })]), aerial().id, 'EX02-T06')
    expect([statuses(after, 'e'), statuses(after, 'f')]).toEqual([['disarm'], []])
    playRejected(game([cat('ST01-U01', 'player1', P), dummy('e', E3)]), 'ST01-U01_player1_1', 'EX02-T06')
  })
  it('BIT Shield: el defensor recibe −3 y −1 más por cada RWS aliada a [Range 2]', () => {
    const gundam = cat('ST01-U01', 'player2', E1)
    const s = hand(game([gundam, aerial()]), 'player1', 'EX02-T07')
    s.rws[BIT].position = { q: 3, r: 4 }
    // 6 impactos; BIT Shield −4 y la BIT Stave adyacente ("Blocking BIT") −1
    const after = attackWith(s, gundam.id, 'Beam Saber', aerial().id, [5, 5, 5, 5, 5, 5], 'player1', 'EX02-T07')
    expect(damageTaken(after, aerial().id)).toBe(1)
  })
  it('Linked Strike: +3 Strength y +1 por cada RWS aliada adyacente al objetivo', () => {
    const s = hand(game([aerial(), dummy('e', E3)]), 'player1', 'EX02-T08')
    s.rws[BIT].position = { q: 8, r: 4 }
    const after = attackWith(s, aerial().id, 'Beam Rifle', 'e', [], 'player1', 'EX02-T08')
    expect(after.lastAttack!.rolls).toHaveLength(6 + 1 + 3 + 1)
  })
  it('Interception: un aliado gana Challenge y se cambia por el defensor', () => {
    const gundam = cat('ST01-U01', 'player2', P)
    const s = hand(game([gundam, ally('d', E2), ally('c', E3)]), 'player1', 'EX02-T09')
    const after = attackWith(s, gundam.id, 'Vulcan Guns', 'd', [5, 5, 5], 'player1', 'EX02-T09')
    expect(after.units.c.position).toEqual(E2)
    expect([damageTaken(after, 'c'), damageTaken(after, 'd')]).toEqual([3, 0])
  })
})

describe('PA01 — Gundam, Guncannon, Guntank y Earth Federation', () => {
  const gundam = (pos = P, over: Partial<Unit> = {}) => cat('PA01-U01', 'player1', pos, over)
  const guncannon = (over: Partial<Unit> = {}) => cat('PA01-U02', 'player1', P, over)
  const guntank = (over: Partial<Unit> = {}) => cat('PA01-U03', 'player1', P, over)

  it('Protective Shot: si un enemigo acaba su movimiento a [Range 3], Gundam le dispara con el Beam Rifle a TL +1', () => {
    const mover = cat('ST01-U04', 'player2', { q: 9, r: 4 })
    let s = hand(game([mover, gundam(P)]), 'player1', 'PA01-T01')
    const round = getUnitRound(s.timeline, 'PA01-U01_player1_1')!
    const rng = dice(5, 5, 5, 5, 5)
    s = run(s, { type: 'ADVANCE', unitId: mover.id, to: E3 }, 'player2', rng)
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_enemy_advance', forPlayerId: 'player1' })
    s = passAll(run(s, { type: 'PLAY_RESPONSE', cardId: 'PA01-T01' }, 'player1', rng), rng)
    expect(damageTaken(s, mover.id)).toBe(5)
    expect(getUnitRound(s.timeline, 'PA01-U01_player1_1')).toBe(round + 1)
  })
  it('Protective Shot: fuera de [Range 3] no se ofrece', () => {
    const mover = cat('ST01-U04', 'player2', { q: 9, r: 9 })
    const s = hand(game([mover, gundam(P)]), 'player1', 'PA01-T01')
    expect(run(s, { type: 'ADVANCE', unitId: mover.id, to: { q: 9, r: 6 } }, 'player2').pendingResponse).toBeNull()
  })
  it('All In: Guncannon hace otro ataque con el 240mm a TL 0', () => {
    let s = attack(game([guncannon(), dummy('e', E1)]), guncannon().id, 'Beam Rifle', 'e', [])
    const round = getUnitRound(s.timeline, guncannon().id)
    s = play(s, guncannon().id, 'PA01-T02')
    s = attack(s, guncannon().id, '240mm Low-Recoil Cannon', 'e', [5, 5, 5])
    expect(damageTaken(s, 'e')).toBe(3)
    expect(getUnitRound(s.timeline, guncannon().id)).toBe(round)
  })
  it('Bulwark Siege: Guntank Moves 2 y aplica Fracture a cada enemigo a [Range 2]', () => {
    const after = play(game([guntank(), dummy('e', { q: 8, r: 4 }), dummy('f', { q: 1, r: 4 })]), guntank().id, 'PA01-T03', { targetHex: E2 })
    expect([statuses(after, 'e'), statuses(after, 'f')]).toEqual([['fracture'], []])
  })
  it('Formative Strength: +2 Accuracy y +2 Strength si el atacante tiene un aliado a [Range 3]', () => {
    const s = hand(game([guntank(), ally('a', { q: 3, r: 4 }), dummy('e', E3)]), 'player1', 'PA01-T04')
    const after = attackWith(s, guntank().id, '120mm Low-Recoil Cannons', 'e', [2, 2, 2, 2], 'player1', 'PA01-T04')
    expect(after.lastAttack!.rolls).toHaveLength(4)
    expect(damageTaken(after, 'e')).toBe(4)
    const alone = hand(game([guntank(), dummy('e', E3)]), 'player1', 'PA01-T04')
    expect(run(alone, { type: 'ATTACK', unitId: guntank().id, weaponIndex: 0, targetId: 'e' }).pendingResponse).toBeNull()
  })
  it("Sayla's Encouragement: la unidad aliada dañada gana 2 Energy", () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, gundam(P)]), 'player1', 'PA01-T05')
    const after = attackWith(s, enemy.id, 'Beam Saber', 'PA01-U01_player1_1', [5], 'player1', 'PA01-T05')
    expect(after.units['PA01-U01_player1_1'].energy).toBe(2)
  })
  it('Breaker Sweep: destruye hasta 2 Upgrades de un enemigo a [Range 2]', () => {
    const s = game([guntank(), dummy('e', E2, { upgrades: [strengthUp(), speedUp(), shield()] }), dummy('f', E3, { upgrades: [shield()] })])
    expect(play(s, guntank().id, 'PA01-T06', { targetId: 'e' }).units.e.upgrades).toHaveLength(1)
    playRejected(s, guntank().id, 'PA01-T06', { targetId: 'f' })
  })
  it('Systematic Elimination: con 3 Garrisons derrotadas, +4 Strength en el siguiente ataque', () => {
    const s = game([guntank(), dummy('e', E3)])
    playRejected(s, guntank().id, 'PA01-T07')
    s.players.player1.garrisonsDefeated = 3
    const after = attack(play(s, guntank().id, 'PA01-T07'), guntank().id, '120mm Low-Recoil Cannons', 'e', [])
    expect(after.lastAttack!.rolls).toHaveLength(6)
  })
  it('Counter Attack: si el defensor sobrevive, ataca al atacante con TL −1', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, gundam(P)]), 'player1', 'PA01-T08')
    const round = getUnitRound(s.timeline, 'PA01-U01_player1_1')!
    // Ataque del rival: 1 impacto; contraataque con el arma más fuerte a alcance (Beam Rifle, 5 dados, TL 3 − 1)
    const after = attackWith(s, enemy.id, 'Beam Saber', 'PA01-U01_player1_1', [5, 1, 1, 1, 1, 1, 5, 5, 5, 5, 5], 'player1', 'PA01-T08')
    expect(damageTaken(after, enemy.id)).toBe(5)
    expect(getUnitRound(after.timeline, 'PA01-U01_player1_1')).toBe(round + 2)
  })
  it('Interference: el atacante tiene −2 Accuracy', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, gundam(P)]), 'player1', 'PA01-T09')
    const after = attackWith(s, enemy.id, 'Beam Saber', 'PA01-U01_player1_1', [5, 5, 6, 6, 9, 1], 'player1', 'PA01-T09')
    expect(damageTaken(after, 'PA01-U01_player1_1')).toBe(3 + 2)   // 6, 6 y el crítico 9 (+2 del Beam Saber)
  })
})

describe('ST01 — Starter Set', () => {
  const gundam = (over: Partial<Unit> = {}) => cat('ST01-U01', 'player1', P, over)
  const wing = (over: Partial<Unit> = {}) => cat('ST01-U02', 'player1', P, over)
  const char = (over: Partial<Unit> = {}) => cat('ST01-U04', 'player1', P, over)
  const epyon = (over: Partial<Unit> = {}) => cat('ST01-U05', 'player1', P, over)
  const vidar = (over: Partial<Unit> = {}) => cat('ST01-U06', 'player1', P, over)

  it('Epic Shot: Beam Rifle de 7 con +2 Strength por cada otro aliado a [Range 3]', () => {
    const s = game([gundam(), ally('a', { q: 3, r: 4 }), ally('b', { q: 4, r: 6 }), ally('c', { q: 0, r: 0 }), dummy('e', { q: 9, r: 4 })])
    const after = play(s, gundam().id, 'ST01-T01', { targetId: 'e' })
    expect(after.lastAttack!.rolls).toHaveLength(7 + 4)
    expect(after.hasUsedPrimaryAction).toBe(true)
  })
  it('Sacrificial Overload: si Wing Zero atacó, 2 de daño a ella y a cada objetivo', () => {
    const s = hand(game([wing(), dummy('e', E1), dummy('f', E2)]), 'player1', 'ST01-T02')
    const after = attackWith(s, wing().id, 'Twin Buster Rifle', 'e', [], 'player1', 'ST01-T02')
    expect([damageTaken(after, wing().id), damageTaken(after, 'e'), damageTaken(after, 'f')]).toEqual([2, 2, 2])
  })
  it('Iron-Blooded Tenacity: Barbatos queda a 1 HP en vez de caer, se mueve 2 y ataca con Rex Claws a TL 0', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const barbatos = cat('ST01-U03', 'player1', P, { currentHp: 2 })
    let s = hand(game([enemy, barbatos]), 'player1', 'ST01-T03')
    s = attack(s, enemy.id, 'Beam Saber', barbatos.id, [5, 5, 5])
    expect(s.units[barbatos.id].currentHp).toBe(1)
    expect(s.pendingFollowUp).toMatchObject({ unitId: barbatos.id, move: 2, weaponName: 'Rex Claws' })
    s = run(s, { type: 'FOLLOW_UP', to: null, targetId: enemy.id }, 'player1', dice(5, 5, 5))
    expect(damageTaken(passAll(s), enemy.id)).toBe(3)
  })
  it('Armor Shatter: Fracture a un enemigo adyacente; no a uno a distancia 2', () => {
    const s = game([char(), dummy('e', E1), dummy('f', E2)])
    expect(statuses(play(s, char().id, 'ST01-T04', { targetId: 'e' }), 'e')).toEqual(['fracture'])
    playRejected(s, char().id, 'ST01-T04', { targetId: 'f' })
  })
  it('Field Engineers: Repairs 4 (sin pasar del máximo)', () => {
    expect(play(game([char({ currentHp: 5 }), dummy('e', FAR)]), char().id, 'ST01-T05').units[char().id].currentHp).toBe(9)
    expect(play(game([char({ currentHp: 10 }), dummy('e', FAR)]), char().id, 'ST01-T05').units[char().id].currentHp).toBe(12)
  })
  it("Hero's Might: con 3 Garrisons rescatadas, +2 Energy", () => {
    const s = game([char(), dummy('e', FAR)])
    playRejected(s, char().id, 'ST01-T06')
    s.players.player1.garrisonsRescued = 3
    expect(play(s, char().id, 'ST01-T06').units[char().id].energy).toBe(2)
  })
  it('Thrust Boosters, Armor Upgrade y Renewed Power: 1 Upgrade de Speed, Shield y Strength', () => {
    const s = () => game([char(), dummy('e', FAR)])
    expect(upgrades(play(s(), char().id, 'ST01-T07'), char().id, 'movement')).toBe(1)
    expect(upgrades(play(s(), char().id, 'ST01-T13'), char().id, 'shield')).toBe(1)
    expect(upgrades(play(s(), char().id, 'ST01-T15'), char().id, 'attack')).toBe(1)
  })
  it('Breaking Blow: +2 Strength y destruye 1 Upgrade de cada objetivo', () => {
    const s = hand(game([wing(), dummy('e', E1, { upgrades: [strengthUp(), speedUp()] }), dummy('f', E2, { upgrades: [speedUp()] })]), 'player1', 'ST01-T08')
    const after = attackWith(s, wing().id, 'Twin Buster Rifle', 'e', [], 'player1', 'ST01-T08')
    expect(after.lastAttack!.rolls).toHaveLength(8)
    expect([upgrades(after, 'e'), upgrades(after, 'f')]).toEqual([1, 0])
  })
  it('Quick Block: un defensor recibe −3', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, char()]), 'player1', 'ST01-T09')
    const after = attackWith(s, enemy.id, 'Beam Saber', char().id, [5, 5, 5, 5, 1, 1], 'player1', 'ST01-T09')
    expect(damageTaken(after, char().id)).toBe(1)
  })
  it('Crimson Execution: Dash adicional y ataque adicional con Heat Hawk, los dos a TL 0', () => {
    let s = game([char(), dummy('e', { q: 8, r: 4 })])
    const round = getUnitRound(s.timeline, char().id)
    s = play(s, char().id, 'ST01-T10')
    s = passAll(run(s, { type: 'DASH', unitId: char().id, to: E3 }))   // (Char Kick podría responder)
    s = attack(s, char().id, 'Heat Hawk', 'e', [5, 5, 5, 5])
    expect(damageTaken(s, 'e')).toBe(4)
    expect(getUnitRound(s.timeline, char().id)).toBe(round)
    expect(s.hasUsedPrimaryAction).toBe(false)
  })
  it('War Edge: cuña de Beam Sword (8) contra varios enemigos; crítico [Damage +1]', () => {
    const s = game([epyon(), dummy('e', E1), dummy('f', E2)])
    const after = play(s, epyon().id, 'ST01-T11', { targetId: 'e' }, [9, 1, 1, 1, 1, 1, 1, 1])
    expect(after.lastAttack!.targets.map(t => t.id).sort()).toEqual(['e', 'f'])
    expect([damageTaken(after, 'e'), damageTaken(after, 'f')]).toEqual([2, 2])
  })
  it('Claiming Vengeance: tras tirar captura el Objetivo junto al objetivo; el crítico aplica Disarm', () => {
    const s = game([vidar(), dummy('e', E3)])
    s.board['8,4'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: 'player2' }
    const after = play(s, vidar().id, 'ST01-T12', { targetId: 'e' }, [9, 1, 1, 1])
    expect(after.board['8,4'].objectiveToken!.controlledBy).toBe('player1')
    expect(statuses(after, 'e')).toEqual(['disarm'])
  })
  it('Ghost Step: Moves 2, no 3', () => {
    expect(play(game([char(), dummy('e', FAR)]), char().id, 'ST01-T14', { targetHex: E2 }).units[char().id].position).toEqual(E2)
    playRejected(game([char(), dummy('e', FAR)]), char().id, 'ST01-T14', { targetHex: E3 })
  })
  it('Limiter Release: +3 Strength', () => {
    const s = hand(game([char(), dummy('e', E1)]), 'player1', 'ST01-T16')
    expect(attackWith(s, char().id, 'Heat Hawk', 'e', [], 'player1', 'ST01-T16').lastAttack!.rolls).toHaveLength(7)
  })
  it('Neutralize: el defensor recibe −2 y destruye 1 Upgrade del atacante', () => {
    const enemy = cat('ST01-U01', 'player2', E1, { upgrades: [strengthUp()] })
    const s = hand(game([enemy, char()]), 'player1', 'ST01-T17')
    const after = attackWith(s, enemy.id, 'Beam Saber', char().id, [5, 5, 5, 5, 1, 1, 1], 'player1', 'ST01-T17')
    expect(damageTaken(after, char().id)).toBe(2)
    expect(upgrades(after, enemy.id)).toBe(0)
  })
  it('Strikethrough: +1 de daño', () => {
    const s = hand(game([char(), dummy('e', E1)]), 'player1', 'ST01-T18')
    expect(damageTaken(attackWith(s, char().id, 'Heat Hawk', 'e', [5, 1, 1, 1], 'player1', 'ST01-T18'), 'e')).toBe(2)
  })
})

describe('Reglas generales de las cartas', () => {
  it('solo una carta por activación', () => {
    const s = hand(game([cat('ST01-U04', 'player1', P), dummy('e', FAR)]), 'player1', 'ST01-T07', 'ST01-T13')
    const after = play(s, 'ST01-U04_player1_1', 'ST01-T07')
    reject(after, { type: 'PLAY_CARD', unitId: 'ST01-U04_player1_1', cardId: 'ST01-T13' })
  })
  it('una carta Command no gasta la acción primaria y va al descarte', () => {
    const after = play(game([cat('ST01-U04', 'player1', P), dummy('e', FAR)]), 'ST01-U04_player1_1', 'ST01-T07')
    expect(after.hasUsedPrimaryAction).toBe(false)
    expect(after.players.player1.tactics.discarded.map(c => c.id)).toEqual(['ST01-T07'])
    expect(after.players.player1.tactics.hand).toEqual([])
  })
  it('las 45 cartas oficiales tienen efecto ejecutable o arma', () => {
    const ids = ['EX01', 'EX02', 'PA01', 'ST01'].flatMap(set => Array.from({ length: 18 }, (_, i) => `${set}-T${String(i + 1).padStart(2, '0')}`))
    const official = ids.filter(id => { try { card(id); return true } catch { return false } })
    expect(official).toHaveLength(45)
    for (const id of official) expect(card(id).effectData ?? card(id).weapon, id).toBeTruthy()
  })
})

describe('DX01 — Deluxe Set 01', () => {
  const gundam = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U01', 'player1', pos, over)
  const guncannon = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U02', 'player1', pos, over)
  const guntank = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U03', 'player1', pos, over)
  const gm = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U04', 'player1', pos, over)
  const zaku = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U07', 'player1', pos, over)
  const rickDom = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U08', 'player1', pos, over)
  const zeong = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U09', 'player1', pos, over)
  const minelayer = (pos = P, over: Partial<Unit> = {}) => cat('DX01-U10', 'player1', pos, over)

  it('Last Shooting: Gundam dispara al atacante antes de volver a la Reserva', () => {
    const enemy = cat('ST01-U01', 'player2', E2)
    const s = hand(game([enemy, gundam(P, { currentHp: 1 })]), 'player1', 'DX01-T01')
    const after = attack(s, enemy.id, 'Vulcan Guns', 'DX01-U01_player1_1', [5, 1, 1, 5, 5, 5, 5, 5])
    expect(after.units['DX01-U01_player1_1'].position).toBeNull()
    expect(damageTaken(after, enemy.id)).toBe(5)
    expect(after.players.player1.tactics.discarded.map(c => c.id)).toEqual(['DX01-T01'])
  })
  it('Cowardly Reflex: si un enemigo acaba su movimiento a [Range 3], Guncannon Moves 3', () => {
    const mover = cat('ST01-U04', 'player2', { q: 9, r: 4 })
    let s = hand(game([mover, guncannon(P)]), 'player1', 'DX01-T02')
    s = run(s, { type: 'ADVANCE', unitId: mover.id, to: E3 }, 'player2')
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_enemy_advance', forPlayerId: 'player1' })
    s = run(s, { type: 'PLAY_RESPONSE', cardId: 'DX01-T02' }, 'player1')
    expect(s.pendingFollowUp).toMatchObject({ unitId: 'DX01-U02_player1_1', move: 3 })
    s = run(s, { type: 'FOLLOW_UP', to: { q: 1, r: 4 }, targetId: null }, 'player1')
    expect(s.units['DX01-U02_player1_1'].position).toEqual({ q: 1, r: 4 })
  })
  it('Dig In: Guntank captura el Objetivo de al lado y hace un Quadruple Bop Missile adicional a [Timeline 1]', () => {
    let s = game([guntank(), dummy('e', E2)])
    s.board['4,5'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: 'player2' }
    const round = getUnitRound(s.timeline, 'DX01-U03_player1_1')!
    s = play(s, 'DX01-U03_player1_1', 'DX01-T03')
    expect(s.board['4,5'].objectiveToken!.controlledBy).toBe('player1')
    s = attack(s, 'DX01-U03_player1_1', 'Quadruple Bop Missile', 'e', [5, 5, 5])
    expect(damageTaken(s, 'e')).toBe(3)
    expect(getUnitRound(s.timeline, 'DX01-U03_player1_1')).toBe(round + 1)
    expect(s.hasUsedPrimaryAction).toBe(false)
    playRejected(game([guntank(), dummy('e', E2)]), 'DX01-U03_player1_1', 'DX01-T03')   // sin Objetivo al lado
  })
  it('Bold Stand: GM hace Challenge a [Range 4] y recibe −2 en este ataque', () => {
    const enemy = cat('ST01-U01', 'player2', P)
    const s = hand(game([enemy, ally('d', E2), gm({ q: 8, r: 6 })]), 'player1', 'DX01-T04')
    const after = attackWith(s, enemy.id, 'Vulcan Guns', 'd', [5, 5, 5], 'player1', 'DX01-T04')
    expect(after.units['DX01-U04_player1_1'].position).toEqual(E2)
    expect([damageTaken(after, 'DX01-U04_player1_1'), damageTaken(after, 'd')]).toEqual([1, 0])
  })
  it('Ball / Oggo Reinforcements: el refuerzo entra en la Reserva con su ficha en la ronda siguiente y al caer sale de la partida', () => {
    const ball = cat('DX01-U05', 'player1', P)
    let s = play(game([ball, dummy('e', FAR)]), ball.id, 'DX01-T05')
    const r = s.units['DX01-U05A_player1_1']
    expect(r).toMatchObject({ name: 'Ball', maxHp: 5, position: null, reinforcement: true })
    expect(getUnitRound(s.timeline, r.id)).toBe(getUnitRound(s.timeline, ball.id)! - 0 > 0 ? (s.timeline.currentRound ?? 1) + 1 : 2)
    // al caer: VP para el rival y fuera de la partida (sin ficha)
    s.units[r.id].position = { q: 1, r: 1 }
    s.board['1,1'].occupiedBy = r.id
    s = { ...s, units: { ...s.units } }
    const enemy = cat('ST01-U01', 'player2', { q: 2, r: 1 })
    let k = game([enemy, { ...s.units[r.id] }])
    k = attack(k, enemy.id, 'Beam Saber', r.id, [5, 5, 5, 5, 5])
    expect(k.units[r.id]).toMatchObject({ removed: true, position: null })
    expect(getUnitRound(k.timeline, r.id)).toBeNull()
    expect(k.players.player2.vp).toBe(5)
    const oggo = cat('DX01-U11', 'player1', P)
    expect(play(game([oggo, dummy('e', FAR)]), oggo.id, 'DX01-T20').units['DX01-U11A_player1_1']).toMatchObject({ name: 'Oggo', maxHp: 4 })
  })
  it('Federation Advance: cada unidad EF aliada Moves 1 ignorando Engagement; siguiente ataque [Strength +2]', () => {
    const other = gm({ q: 1, r: 1 })
    let s = game([gundam(), other, dummy('e', E1)])
    s = play(s, 'DX01-U01_player1_1', 'DX01-T06', { choices: ['DX01-U01_player1_1=3,4', `${other.id}=2,1`] })
    expect(s.units['DX01-U01_player1_1'].position).toEqual({ q: 3, r: 4 })
    expect(s.units[other.id].position).toEqual({ q: 2, r: 1 })
    s = attack(s, 'DX01-U01_player1_1', 'Beam Rifle', 'e', [])
    expect(s.lastAttack!.rolls).toHaveLength(6)
  })
  it('Pin Down: Slow a un enemigo a [Range 2]; la unidad activa y los aliados a [Range 2] ganan 1 Energy', () => {
    const near = gm({ q: 4, r: 6 })
    const far = cat('DX01-U04', 'player1', { q: 0, r: 0 }, {}, 2)
    const s = play(game([gundam(), near, far, dummy('e', E2)]), 'DX01-U01_player1_1', 'DX01-T07', { targetId: 'e' })
    expect(statuses(s, 'e')).toEqual(['slow'])
    expect([s.units['DX01-U01_player1_1'].energy, s.units[near.id].energy, s.units[far.id].energy]).toEqual([1, 1, 0])
  })
  it('Three Man Team: Gundam, Guncannon y Guntank aliados hacen un ataque adicional de TL 2 a [Timeline 1]', () => {
    const can = guncannon({ q: 4, r: 6 })
    let s = game([gundam(), can, dummy('e', E2)])
    s = play(s, 'DX01-U01_player1_1', 'DX01-T08')
    const round = getUnitRound(s.timeline, can.id)!
    reject(s, { type: 'ATTACK', unitId: can.id, weaponIndex: 1, targetId: 'e' })   // Beam Rifle es TL 3
    s = attack(s, can.id, '240mm Low-Recoil Cannon', 'e', [5, 5, 5])
    expect(damageTaken(s, 'e')).toBe(3)
    expect(getUnitRound(s.timeline, can.id)).toBe(round + 1)
    reject(s, { type: 'ATTACK', unitId: can.id, weaponIndex: 0, targetId: 'e' })   // solo una vez
    // Gundam es la unidad activa: hace su ataque normal y además el adicional
    s = attack(s, 'DX01-U01_player1_1', 'Beam Rifle', 'e', [5, 1, 1, 1])
    expect(s.hasUsedPrimaryAction).toBe(true)
    s = attack(s, 'DX01-U01_player1_1', 'Beam Rifle', 'e', [5, 1, 1, 1])
    expect(damageTaken(s, 'e')).toBe(5)
  })
  it('White Base Support: una Garrison aliada Moves 2 y la rescata la unidad aliada de al lado', () => {
    const s = game([gundam(), dummy('e', FAR)])
    s.board['7,4'].garrisonToken = { id: 'g', owner: 'player1', hp: 1 }
    s.players.player1.garrisonsRescued = 2
    s.players.player1.tactics.deck = [card('ST01-T07')]
    const after = play(s, 'DX01-U01_player1_1', 'DX01-T09', { targetId: 'g', targetHex: E1 })
    expect(after.players.player1).toMatchObject({ vp: 2, garrisonsRescued: 3 })
    expect(after.players.player1.tactics.hand.map(c => c.id)).toEqual(['ST01-T07'])
  })
  it('Federation Fire: el atacante Earth Federation gana [Strength +4]', () => {
    const s = hand(game([gundam(), dummy('e', E2)]), 'player1', 'DX01-T10')
    expect(attackWith(s, 'DX01-U01_player1_1', 'Beam Rifle', 'e', [], 'player1', 'DX01-T10').lastAttack!.rolls).toHaveLength(8)
    const zeon = hand(game([zaku(), dummy('e', E2)]), 'player1', 'DX01-T10')
    expect(run(zeon, { type: 'ATTACK', unitId: 'DX01-U07_player1_1', weaponIndex: 1, targetId: 'e' }).pendingResponse).toBeNull()
  })
  it('Federation Shield: el defensor EF recibe −2 y gana un Shield', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, gundam()]), 'player1', 'DX01-T11')
    const after = attackWith(s, enemy.id, 'Beam Saber', 'DX01-U01_player1_1', [5, 5, 5, 1, 1, 1], 'player1', 'DX01-T11')
    expect(damageTaken(after, 'DX01-U01_player1_1')).toBe(1)
    expect(upgrades(after, 'DX01-U01_player1_1', 'shield')).toBe(1)
  })
  it('Formation Defense: cada defensor recibe −3', () => {
    const wing = cat('ST01-U02', 'player2', P)
    const s = hand(game([wing, ally('a', E1), ally('b', E2)]), 'player1', 'DX01-T12')
    const after = attackWith(s, wing.id, 'Twin Buster Rifle', 'a', [5, 5, 5, 5, 1, 1], 'player1', 'DX01-T12')
    expect([damageTaken(after, 'a'), damageTaken(after, 'b')]).toEqual([1, 1])
  })
  it('Contest Ground: disputa ya un Objetivo en su hex o al lado', () => {
    const s = game([gundam(), dummy('e', FAR)])
    s.board['4,5'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: null }
    expect(play(s, 'DX01-U01_player1_1', 'DX01-T13').board['4,5'].objectiveToken!.controlledBy).toBe('player1')
  })
  it('Patch System: Repairs 2 y quita todos los estados', () => {
    const s = play(game([gundam(P, { currentHp: 5, statusEffects: [{ type: 'slow' }, { type: 'fracture' }] }), dummy('e', FAR)]), 'DX01-U01_player1_1', 'DX01-T14')
    expect(s.units['DX01-U01_player1_1']).toMatchObject({ currentHp: 7, statusEffects: [] })
  })
  it('Defensive Matrix: un ataque de TL 3 o menos hace −4; con uno de TL 4 no se puede jugar', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, gundam()]), 'player1', 'DX01-T15')
    expect(damageTaken(attackWith(s, enemy.id, 'Beam Saber', 'DX01-U01_player1_1', [5, 5, 5, 5, 5, 1], 'player1', 'DX01-T15'), 'DX01-U01_player1_1')).toBe(1)
    const big = cat('ST01-U04', 'player2', E3)
    const s2 = hand(game([big, gundam()]), 'player1', 'DX01-T15')
    const after = run(s2, { type: 'ATTACK', unitId: big.id, weaponIndex: 1, targetId: 'DX01-U01_player1_1' }, 'player2', dice(5))
    expect(after.pendingResponse?.forPlayerId === 'player1' && after.pendingResponse.trigger === 'after_attack_roll').toBe(false)
  })
  it('Veteran Swing: Zaku I pone un dado a crítico y su daño de colisión sube a 3', () => {
    const s = hand(game([zaku(), dummy('e', E1), dummy('w', E2)]), 'player1', 'DX01-T16')
    // Sin hexes libres hacia atrás: el Push tiene que chocar con la unidad de detrás
    for (const n of getNeighbors(E1)) if (gridDistance(n, P) > 1 && hexKey(n) !== hexKey(E2)) s.board[hexKey(n)].terrain = 'impassable'
    const after = attackWith(s, 'DX01-U07_player1_1', 'Knuckle Shield', 'e', [5, 1, 1], 'player1', 'DX01-T16')
    // crítico: Push 2 contra la unidad de detrás → 3 de colisión a cada una
    expect([damageTaken(after, 'e'), damageTaken(after, 'w')]).toEqual([2 + 3, 3])
  })
  it('Three-Pronged Assault: los aliados a [Range 3] se acercan 2 al objetivo y pueden atacarle', () => {
    const friend = zaku({ q: 3, r: 6 })
    let s = game([rickDom(), friend, dummy('e', E3)])
    s = play(s, 'DX01-U08_player1_1', 'DX01-T17', { targetId: 'e' }, [5, 1, 1, 1, 1])
    expect(gridDistance(s.units[friend.id].position!, E3)).toBe(3)
    s = attack(s, friend.id, 'Zaku Bazooka', 'e', [5, 5, 5, 5, 5])
    expect(damageTaken(s, 'e')).toBe(1 + 5)
  })
  it('Dominion of Zeong: 1 de daño a cada enemigo a [Range 3] (+1 por Judgement of Zeon)', () => {
    const s = play(game([zeong(), dummy('e', E3), dummy('f', { q: 8, r: 4 })]), 'DX01-U09_player1_1', 'DX01-T18')
    expect([damageTaken(s, 'e'), damageTaken(s, 'f')]).toEqual([2, 0])
  })
  it('Minefield Cascade: mueve hasta 2 Space Mines 1 hex y detona las que elijas', () => {
    let s = game([minelayer(), dummy('e', { q: 8, r: 4 })])
    s.tokens = { a: { id: 'a', kind: 'space_mine', owner: 'player1', sourceUnitId: 'DX01-U10_player1_1', position: { q: 6, r: 4 } } }
    s = play(s, 'DX01-U10_player1_1', 'DX01-T19', { choices: ['a=7,4', '!a'] })
    expect(damageTaken(s, 'e')).toBe(2)
    expect(s.tokens).toEqual({})
  })
  it('Clean Shot: 1 de daño a un enemigo a [Range 3]; si lo derrota, roba 1 carta', () => {
    const s = game([zaku(), dummy('e', E3, { currentHp: 1 })])
    s.players.player1.tactics.deck = [card('ST01-T07')]
    const after = play(s, 'DX01-U07_player1_1', 'DX01-T21', { targetId: 'e' })
    expect(after.units.e.position).toBeNull()
    expect(after.players.player1.tactics.hand.map(c => c.id)).toEqual(['ST01-T07'])
  })
  it('Guerrilla Tactics: una Garrison aliada Moves 2 y hace 2 de daño a un enemigo adyacente', () => {
    const s = game([zaku(), dummy('e', { q: 8, r: 4 })])
    s.board['5,4'].garrisonToken = { id: 'g', owner: 'player1', hp: 1 }
    const after = play(s, 'DX01-U07_player1_1', 'DX01-T22', { targetId: 'g', targetHex: E3, choice: '8,4' })
    expect(after.board['7,4'].garrisonToken?.id).toBe('g')
    expect(damageTaken(after, 'e')).toBe(2)
  })
  it('Through the Debris: el siguiente ataque de la unidad Zeon gana [Strength +2] e ignora la LoS', () => {
    const s = game([zaku(), dummy('e', E3)])
    s.board['6,4'].terrain = 'elevation_3'
    s.board['6,4'].elevation = 3
    reject(s, { type: 'ATTACK', unitId: 'DX01-U07_player1_1', weaponIndex: 1, targetId: 'e' })
    const after = attack(play(s, 'DX01-U07_player1_1', 'DX01-T23'), 'DX01-U07_player1_1', 'Zaku Bazooka', 'e', [])
    expect(after.lastAttack!.rolls).toHaveLength(7)
    playRejected(game([gundam(), dummy('e', E3)]), 'DX01-U01_player1_1', 'DX01-T23')
  })
  it('Zeonic Devotion: cada unidad Zeon aliada hace 1 de daño a un enemigo a [Range 2]', () => {
    const other = zaku({ q: 4, r: 6 }, {})
    const s = game([zaku(), { ...other, id: 'z2' }, dummy('e', E2), dummy('f', { q: 4, r: 8 })])
    s.board['4,6'].occupiedBy = 'z2'
    const after = play(s, 'DX01-U07_player1_1', 'DX01-T24', { choices: ['DX01-U07_player1_1>6,4', 'z2>4,8'] })
    expect([damageTaken(after, 'e'), damageTaken(after, 'f')]).toEqual([1, 1])
  })
  it('Colony Suppression: tras recibir un enemigo daño que no es de combate, Fracture y Slow', () => {
    const vidar = cat('ST01-U06', 'player1', P, { energy: 1 })
    let s = hand(game([vidar, dummy('e', E1)]), 'player1', 'DX01-T25')
    s = run(s, { type: 'USE_ABILITY', unitId: vidar.id, abilityIndex: 0, targetId: 'e' })
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_noncombat_damage', forPlayerId: 'player1' })
    s = run(s, { type: 'PLAY_RESPONSE', cardId: 'DX01-T25' }, 'player1')
    expect(statuses(s, 'e')).toEqual(['fracture', 'slow'])
  })
  it('Zaku Ambush Tactics: si un enemigo acaba su movimiento a [Range 3] de una unidad Zeon, esta le ataca', () => {
    const mover = cat('ST01-U01', 'player2', { q: 9, r: 4 })
    let s = hand(game([mover, zaku()]), 'player1', 'DX01-T26')
    s = run(s, { type: 'ADVANCE', unitId: mover.id, to: E3 }, 'player2')
    expect(s.pendingResponse).toMatchObject({ trigger: 'after_enemy_advance', forPlayerId: 'player1' })
    s = passAll(run(s, { type: 'PLAY_RESPONSE', cardId: 'DX01-T26' }, 'player1', dice(5, 5, 5, 5, 5)))
    expect(damageTaken(s, mover.id)).toBe(5)
  })
  it('Zeon Fortification: el defensor recibe −2 y, si sobrevive, hace 2 de daño al atacante', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    const s = hand(game([enemy, zaku()]), 'player1', 'DX01-T27')
    const after = attackWith(s, enemy.id, 'Beam Saber', 'DX01-U07_player1_1', [5, 5, 5, 1, 1, 1], 'player1', 'DX01-T27')
    expect(damageTaken(after, 'DX01-U07_player1_1')).toBe(1)
    expect(damageTaken(after, enemy.id)).toBe(2)
  })
  it('Focus y Shoulder Bash', () => {
    expect(play(game([zaku(), dummy('e', FAR)]), 'DX01-U07_player1_1', 'DX01-T28').units['DX01-U07_player1_1'].energy).toBe(1)
    expect(gridDistance(play(game([zaku(), dummy('e', E1)]), 'DX01-U07_player1_1', 'DX01-T29', { targetId: 'e' }).units.e.position!, P)).toBe(3)
  })
  it('Underdog Strike: [Strength +4] si el atacante vale menos VP que algún defensor', () => {
    const s = hand(game([zaku(), dummy('e', E1, { vp: 8 })]), 'player1', 'DX01-T30')
    expect(attackWith(s, 'DX01-U07_player1_1', 'Knuckle Shield', 'e', [], 'player1', 'DX01-T30').lastAttack!.rolls).toHaveLength(7)
    const even = hand(game([zaku(), dummy('e', E1, { vp: 5 })]), 'player1', 'DX01-T30')
    expect(run(even, { type: 'ATTACK', unitId: 'DX01-U07_player1_1', weaponIndex: 0, targetId: 'e' }).pendingResponse).toBeNull()
  })
  it('Hyperspeed: el Hyper Bazooka de Gundam cuesta TL −3 (mín. 1)', () => {
    let s = game([gundam(), dummy('e', E3)])
    const round = getUnitRound(s.timeline, 'DX01-U01_player1_1')!
    s = attack(play(s, 'DX01-U01_player1_1', 'DX01-T31'), 'DX01-U01_player1_1', 'Hyper Bazooka', 'e', [])
    expect(getUnitRound(s.timeline, 'DX01-U01_player1_1')).toBe(round + 1)
  })
  it("N Field Assault, Casval's Vengeance y Kycilia's Final Stand (sin las partes de escenario)", () => {
    expect(upgrades(play(game([gundam(), dummy('e', FAR)]), 'DX01-U01_player1_1', 'DX01-T33', { choice: 'shield' }), 'DX01-U01_player1_1', 'shield')).toBe(1)
    expect(play(game([zeong(), dummy('e', FAR)]), 'DX01-U09_player1_1', 'DX01-T34', { targetHex: E2 }).units['DX01-U09_player1_1'].position).toEqual(E2)
    const k = game([zaku(), dummy('e', E2), dummy('f', { q: 0, r: 9 })])
    k.board['6,5'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: 'player1' }
    const after = play(k, 'DX01-U07_player1_1', 'DX01-T35', { choices: ['e'] })
    expect(damageTaken(after, 'e')).toBe(1)
    playRejected(k, 'DX01-U07_player1_1', 'DX01-T35', { choices: ['f'] })
  })
})
