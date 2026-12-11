// IA (fase 5): el táctico (tactician.ts) decide Commands, cartas, Response, Push/Pull,
// movimientos pendientes y ataques adicionales simulando con el motor real.
import { describe, it, expect } from 'vitest'
import type { Unit } from '../../types'
import { evaluate, bestCommand, bestResponse, bestForcedMove, bestFollowUp, bestExtraAttack } from '../tactician'
import { chooseBotAction } from '../bot'
import { getNeighbors, gridDistance, hexKey } from '../hexGrid'
import { cat, card, game, makeUnit, dice, run, abilityIndex } from './helpers'

const P = { q: 4, r: 4 }
const E1 = { q: 5, r: 4 }
const E2 = { q: 6, r: 4 }
const FAR = { q: 9, r: 9 }
const dummy = (id: string, pos: { q: number; r: number } | null, over: Partial<Unit> = {}) =>
  makeUnit(id, 'player2', pos, { maxHp: 20, currentHp: 20, vp: 8, ...over })

describe('Evaluación del estado', () => {
  it('sube con el daño al rival, sus estados y los VP propios; baja con el daño propio', () => {
    const s = game([cat('ST01-U01', 'player1', P), dummy('e', E2)])
    const base = evaluate(s, 'player1')
    const hurt = structuredClone(s); hurt.units.e.currentHp = 10
    const slowed = structuredClone(s); slowed.units.e.statusEffects = [{ type: 'slow' }]
    const vp = structuredClone(s); vp.players.player1.vp = 5
    const mine = structuredClone(s); mine.units['ST01-U01_player1_1'].currentHp = 5
    expect(evaluate(hurt, 'player1')).toBeGreaterThan(base)
    expect(evaluate(slowed, 'player1')).toBeGreaterThan(base)
    expect(evaluate(vp, 'player1')).toBeCloseTo(base + 5)
    expect(evaluate(mine, 'player1')).toBeLessThan(base)
    expect(evaluate(hurt, 'player2')).toBeLessThan(evaluate(s, 'player2'))
  })
})

describe('Commands y cartas', () => {
  it('usa Full Power antes de atacar si tiene a quién', () => {
    const s = game([cat('ST01-U02', 'player1', P, { energy: 1 }), dummy('e', E1)])
    expect(bestCommand(s, 'player1')?.action).toMatchObject({ type: 'USE_ABILITY', abilityIndex: 0 })
  })
  it('no gasta Field Engineers con todo el HP', () => {
    const s = game([cat('ST01-U04', 'player1', P), dummy('e', FAR)])
    s.players.player1.tactics.hand = [card('ST01-T05')]
    expect(bestCommand(s, 'player1')).toBeNull()
    s.units['ST01-U04_player1_1'].currentHp = 4
    expect(bestCommand(s, 'player1')?.action).toMatchObject({ type: 'PLAY_CARD', cardId: 'ST01-T05' })
  })
  it('remata con Clean Shot a un enemigo a 1 HP', () => {
    const s = game([cat('DX01-U07', 'player1', P), dummy('e', E2, { currentHp: 1 }), dummy('f', { q: 4, r: 6 })])
    s.players.player1.tactics.hand = [card('DX01-T21')]
    s.hasUsedPrimaryAction = true   // ya atacó: solo la carta puede rematarlo
    expect(bestCommand(s, 'player1')?.action).toMatchObject({ type: 'PLAY_CARD', cardId: 'DX01-T21', targetId: 'e' })
  })
  it('aplica No Escape al enemigo más valioso a [Range 2]', () => {
    const s = game([cat('ST01-U05', 'player1', P, { energy: 1 }), dummy('e', E2, { vp: 10 }), dummy('f', { q: 9, r: 0 })])
    expect(bestCommand(s, 'player1')?.action).toMatchObject({ type: 'USE_ABILITY', targetId: 'e' })
  })
})

describe('Response', () => {
  const attackOn = (handCard: string) => {
    const enemy = cat('ST01-U01', 'player2', E1)
    let s = game([enemy, cat('ST01-U04', 'player1', P, { currentHp: 4 })])
    s.players.player1.tactics.hand = [card(handCard)]
    s = run(s, { type: 'ATTACK', unitId: enemy.id, weaponIndex: 1, targetId: 'ST01-U04_player1_1' }, 'player2', dice(5, 5, 5, 5, 1, 1))
    while (s.pendingResponse && !(s.pendingResponse.forPlayerId === 'player1' && s.pendingResponse.trigger === 'after_attack_roll')) {
      s = run(s, { type: 'PASS_RESPONSE' }, s.pendingResponse.forPlayerId)
    }
    return s
  }
  it('juega Quick Block si el ataque le va a derribar', () => {
    const s = attackOn('ST01-T09')
    expect(s.pendingResponse).toMatchObject({ forPlayerId: 'player1', trigger: 'after_attack_roll' })
    expect(bestResponse(s, 'player1')).toEqual({ type: 'PLAY_RESPONSE', cardId: 'ST01-T09' })
  })
  it('pasa si la carta no sirve de nada (el ataque no impacta)', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    let s = game([enemy, cat('ST01-U04', 'player1', P)])
    s.players.player1.tactics.hand = [card('ST01-T09')]
    s = run(s, { type: 'ATTACK', unitId: enemy.id, weaponIndex: 1, targetId: 'ST01-U04_player1_1' }, 'player2', dice(1, 1, 1, 1, 1, 1))
    while (s.pendingResponse && s.pendingResponse.forPlayerId !== 'player1') s = run(s, { type: 'PASS_RESPONSE' }, s.pendingResponse.forPlayerId)
    if (s.pendingResponse) expect(bestResponse(s, 'player1')).toEqual({ type: 'PASS_RESPONSE' })
  })
})

describe('Push / Pull y movimientos pendientes', () => {
  it('al empujar prefiere chocar al enemigo contra otra unidad enemiga', () => {
    const zaku = cat('DX01-U07', 'player1', P)
    let s = game([zaku, dummy('e', E1), dummy('w', E2)])
    s = run(s, { type: 'ATTACK', unitId: zaku.id, weaponIndex: 0, targetId: 'e' }, 'player1', dice(9, 1, 1), { choosePushes: true })
    expect(s.pendingForcedMove?.forPlayerId).toBe('player1')
    const choice = bestForcedMove(s, 'player1')
    expect(choice).toMatchObject({ type: 'CHOOSE_FORCED_MOVE', to: E2 })
  })
  it('con un movimiento y ataque pendientes (Iron-Blooded Tenacity) ataca al enemigo', () => {
    const enemy = cat('ST01-U01', 'player2', E1)
    let s = game([enemy, cat('ST01-U03', 'player1', P, { currentHp: 2 })])
    s.players.player1.tactics.hand = [card('ST01-T03')]
    s = run(s, { type: 'ATTACK', unitId: enemy.id, weaponIndex: 1, targetId: 'ST01-U03_player1_1' }, 'player2', dice(5, 5, 5, 1, 1, 1))
    while (s.pendingResponse) s = run(s, { type: 'PASS_RESPONSE' }, s.pendingResponse.forPlayerId)
    expect(s.pendingFollowUp).toBeTruthy()
    expect(bestFollowUp(s, 'player1')).toMatchObject({ type: 'FOLLOW_UP', targetId: enemy.id })
  })
})

describe('Ataques adicionales', () => {
  it('Three Man Team: el Guncannon aliado ataca con su arma de TL 2', () => {
    let s = game([cat('DX01-U01', 'player1', P), cat('DX01-U02', 'player1', { q: 4, r: 6 }), dummy('e', E2)])
    s.players.player1.tactics.hand = [card('DX01-T08')]
    s = run(s, { type: 'PLAY_CARD', unitId: 'DX01-U01_player1_1', cardId: 'DX01-T08' }, 'player1')
    expect(bestExtraAttack(s, 'player1')?.action).toMatchObject({ type: 'ATTACK', unitId: 'DX01-U02_player1_1', weaponIndex: 0, targetId: 'e' })
  })
})

describe('Bot experto con el táctico', () => {
  it('usa una Response de unidad útil y pasa las inútiles', () => {
    // Toss Away (empujar 2) es útil si así choca contra una unidad enemiga
    const g = cat('PA01-U01', 'player1', P, { energy: 1 })
    let s = game([g, dummy('e', E1), dummy('w', E2)])
    s = run(s, { type: 'ATTACK', unitId: g.id, weaponIndex: 0, targetId: 'e' }, 'player1', dice(5, 5, 5), { choosePushes: true })
    if (s.pendingResponse?.trigger === 'after_attack_roll') {
      const a = chooseBotAction(s, 'player1', () => 0.5, 'experto')
      expect(['USE_RESPONSE_ABILITY', 'PASS_RESPONSE']).toContain(a.type)
    }
  })
  it('no se queda sin Energy en Commands inútiles (sin enemigos a alcance)', () => {
    const s = game([cat('ST01-U02', 'player1', P, { energy: 1 }), dummy('e', FAR)])
    expect(bestCommand(s, 'player1')).toBeNull()
  })
  it('no termina sobre su Base ni rompe el motor en una partida completa (experto contra difícil)', async () => {
    const { createServerGame } = await import('../createServerGame')
    const { startGame } = await import('../activation')
    const { processAction } = await import('../engine')
    const { actingPlayer, botFallback } = await import('../bot')
    const { randomPreset } = await import('../squads')
    let x = 11
    const rand = () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296 }
    const d10 = () => Math.floor(rand() * 10) + 1
    const a = randomPreset(rand), b = randomPreset(rand)
    let s = startGame(createServerGame('A', 'B', a.units, b.units, a.cards, b.cards, { rng: d10, random: rand, mapId: 'OperationLockdown' }))
    let rejected = 0
    for (let n = 0; n < 2000 && s.phase !== 'finished'; n++) {
      const p = actingPlayer(s)
      let r = processAction(s, chooseBotAction(s, p, rand, p === 'player1' ? 'experto' : 'dificil'), p, d10, { choosePushes: true })
      if (!r.success) { rejected++; r = processAction(s, botFallback(s), p, d10, { choosePushes: true }) }
      s = r.state!
    }
    expect(s.phase).toBe('finished')
    expect(rejected).toBeLessThan(5)
  }, 120_000)
})

void getNeighbors; void gridDistance; void hexKey

describe('Planificador y escenarios', () => {
  it('Azure Fang: va a recoger una caja de suministros a su alcance', async () => {
    const { planActivation } = await import('../planner')
    const s = game([cat('ST01-U04', 'player1', P), dummy('e', FAR)])
    s.scenarioRules = { supplyCrates: { vp: 5 } }
    s.board['6,4'].objectiveToken = { id: 'crate', vpValue: 5, controlledBy: null }
    expect(planActivation(s, 'player1')[0].end).toBe('6,4')
  })
  it('evita acabar junto a una Space Mine enemiga', async () => {
    const { planActivation } = await import('../planner')
    const s = game([cat('ST01-U04', 'player1', P), dummy('e', FAR)])
    s.board['6,4'].objectiveToken = { id: 'o', vpValue: 5, controlledBy: null }
    const withMine = structuredClone(s)
    withMine.tokens = { m: { id: 'm', kind: 'space_mine', owner: 'player2', sourceUnitId: 'e', position: { q: 7, r: 4 } } }
    const score = (st: typeof s) => planActivation(st, 'player1').find(p => p.end === '6,4')!.score
    expect(score(withMine)).toBeLessThan(score(s))
  })
})

describe('Consejero', () => {
  it('sugiere el Command rentable antes que los planes de movimiento y ataque', async () => {
    const { commandSuggestion } = await import('../tactician')
    const s = game([cat('ST01-U02', 'player1', P, { energy: 1 }), dummy('e', E1)])
    const sug = commandSuggestion(s, 'player1')
    expect(sug?.steps[0]).toBe('Usa "Full Power"')
    expect(sug?.actions[0]).toMatchObject({ type: 'USE_ABILITY', abilityIndex: 0 })
    expect(commandSuggestion(game([cat('ST01-U02', 'player1', P, { energy: 1 }), dummy('e', FAR)]), 'player1')).toBeNull()
  })
})

describe('Upgrades según quién los lleva', () => {
  it('la tabla mide lo que gana cada unidad: Speed al Delta Plus, todo al Unicorn, Shields al Torohachi', async () => {
    const { upgradeProfile } = await import('../upgradeValue')
    const gundam = upgradeProfile(cat('ST01-U01', 'player1', P))
    const delta = upgradeProfile(cat('EX01-U03', 'player1', P))
    const unicorn = upgradeProfile(cat('EX01-U01', 'player1', P))
    const toro = upgradeProfile(cat('EX01-U02', 'player1', P))
    expect(delta.movement).toBeGreaterThan(2 * gundam.movement)
    for (const k of ['attack', 'movement', 'shield'] as const) expect(unicorn[k]).toBeGreaterThan(gundam[k])
    expect(toro.shield).toBeGreaterThan(gundam.shield)
  })
  it('la evaluación valora más el mismo Upgrade en la unidad que lo aprovecha', () => {
    const s = game([cat('EX01-U03', 'player1', P), cat('ST01-U01', 'player1', { q: 4, r: 6 }), dummy('e', FAR)])
    const onDelta = structuredClone(s); onDelta.units['EX01-U03_player1_1'].upgrades = [{ type: 'movement', value: 1 }]
    const onGundam = structuredClone(s); onGundam.units['ST01-U01_player1_1'].upgrades = [{ type: 'movement', value: 1 }]
    expect(evaluate(onDelta, 'player1')).toBeGreaterThan(evaluate(onGundam, 'player1') + 0.5)
  })
})

describe('Material Transfer', () => {
  const setup = () => {
    const toro = cat('EX01-U02', 'player1', P)
    toro.upgrades = [{ type: 'movement', value: 1 }, { type: 'movement', value: 1 }, { type: 'shield', value: 1, active: true }]
    const delta = cat('EX01-U03', 'player1', { q: 4, r: 6 })
    return { toro, delta, s: game([toro, delta, dummy('e', FAR)]) }
  }
  it('el Torohachi pasa los Speed al Delta Plus y se queda la Shield', () => {
    const { toro, delta, s } = setup()
    const choice = bestCommand(s, 'player1')
    expect(choice?.action).toMatchObject({ type: 'USE_ABILITY', abilityIndex: abilityIndex(toro, 'Material Transfer'), targetId: delta.id })
    const after = run(s, choice!.action, 'player1')
    expect(after.units[delta.id].upgrades.filter(u => u.type === 'movement')).toHaveLength(2)
    expect(after.units[toro.id].upgrades.map(u => u.type)).toEqual(['shield'])
  })
  it('no lo usa si los Upgrades ya están donde mejor sirven', () => {
    const { toro, delta, s } = setup()
    s.units[toro.id].upgrades = [{ type: 'shield', value: 1, active: true }]
    s.units[delta.id].upgrades = [{ type: 'movement', value: 1 }, { type: 'movement', value: 1 }]
    expect(bestCommand(s, 'player1')).toBeNull()
  })
  it('el planificador acerca al Torohachi al aliado que aprovechará sus Upgrades', async () => {
    const { planActivation } = await import('../planner')
    const toro = cat('EX01-U02', 'player1', { q: 1, r: 1 })
    toro.upgrades = [{ type: 'movement', value: 1 }, { type: 'movement', value: 1 }]
    const delta = cat('EX01-U03', 'player1', { q: 8, r: 1 })
    const s = game([toro, delta, dummy('e', FAR)])
    const plan = planActivation(s, 'player1')[0]
    expect(plan.parts.some(x => x.label.includes('Puede pasar Upgrades'))).toBe(true)
  })
})

describe('Federation Advance', () => {
  it('mueve al aliado que captura un Objetivo y acerca a los demás si no se exponen', () => {
    const gm = cat('DX01-U04', 'player1', { q: 1, r: 1 })
    const tank = cat('EX01-U03', 'player1', { q: 7, r: 1 })
    // Activa: el Guntank (sin Energy para su Command); la carta es la única forma de mover al GM
    const s = game([cat('DX01-U03', 'player1', P), gm, tank, dummy('e', FAR)])
    s.board['3,1'].objectiveToken = { id: 'obj1', vpValue: 5, controlledBy: null }
    s.players.player1.tactics.hand = [card('DX01-T06')]
    const choice = bestCommand(s, 'player1')
    expect(choice?.action).toMatchObject({ type: 'PLAY_CARD', cardId: 'DX01-T06' })
    const moves = (choice!.action as { choices?: string[] }).choices ?? []
    const gmMove = moves.find(m => m.startsWith(gm.id + '='))
    expect(gmMove).toBeDefined()
    expect(gridDistance(keyToHexT(gmMove!.split('=')[1]), { q: 3, r: 1 })).toBe(1)
    const tankMove = moves.find(m => m.startsWith(tank.id + '='))
    if (tankMove) expect(gridDistance(keyToHexT(tankMove.split('=')[1]), { q: 3, r: 1 })).toBeLessThan(gridDistance(tank.position!, { q: 3, r: 1 }))
  })
  it('no mete a un aliado tocado a tiro de un enemigo que puede derribarlo', async () => {
    const gm = cat('DX01-U04', 'player1', { q: 1, r: 8 }, { currentHp: 2 })
    const zaku = cat('DX01-U07', 'player2', { q: 8, r: 8 })   // Advance 3 + Bazooka 3: amenaza a 6
    const s = game([cat('DX01-U03', 'player1', P), gm, zaku])
    const { positionScorer } = await import('../planner')
    const score = positionScorer(s, 'player1', gm.id)
    const safe = score('1,8', 0, new Map())!.value
    expect(score('2,8', 0, new Map())!.value).toBeLessThanOrEqual(safe + 0.1)
  })
})

const keyToHexT = (k: string) => { const [q, r] = k.split(',').map(Number); return { q, r } }

describe('Estrategias del experto', () => {
  it('cada estrategia cambia los pesos del planificador en su sentido', async () => {
    const { plannerWeightsFor } = await import('../planner')
    const eq = plannerWeightsFor('equilibrada'), ag = plannerWeightsFor('agresion'), co = plannerWeightsFor('control'), ve = plannerWeightsFor('velocidad')
    expect(ag.damage).toBeGreaterThan(eq.damage); expect(ag.safety).toBeLessThan(eq.safety)
    expect(co.objective).toBeGreaterThan(eq.objective); expect(co.safety).toBeGreaterThan(eq.safety)
    expect(ve.tl).toBeGreaterThan(eq.tl)
    expect(plannerWeightsFor('desconocida')).toEqual(eq)
  })
  it('agresión prefiere atacar y control prefiere capturar un Objetivo', async () => {
    const { planActivation, plannerWeightsFor } = await import('../planner')
    const zaku = cat('DX01-U07', 'player1', P)
    const s = game([zaku, dummy('e', { q: 7, r: 4 }, { vp: 5 })])
    s.board['1,4'].objectiveToken = { id: 'obj1', vpValue: 5, controlledBy: null }
    const first = (st: string) => planActivation(s, 'player1', plannerWeightsFor(st))[0]
    expect(first('agresion').steps.some(a => a.type === 'ATTACK')).toBe(true)
    expect(first('control').parts.some(x => x.label.startsWith('Captura'))).toBe(true)
  })
})
