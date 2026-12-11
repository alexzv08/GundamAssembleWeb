// Partidas completas bot contra bot (todas las unidades y cartas oficiales al azar)
// comprobando tras cada acción que el estado sigue siendo coherente (invariants.ts).
// El self-play (npm run selfplay) hace lo mismo con muchas más partidas.
import { describe, it, expect } from 'vitest'
import type { GameState, PlayerId } from '../../types'
import { createServerGame } from '../createServerGame'
import { startGame } from '../activation'
import { processAction } from '../engine'
import { chooseBotAction, actingPlayer, botFallback, randomSquad, randomDeck, type BotLevel } from '../bot'
import { checkInvariants, cardTotals } from '../invariants'
import { makeGame, makeUnit } from './helpers'

function seeded(seed: number) {
  let x = seed
  return () => { x = (x * 1664525 + 1013904223) % 4294967296; return x / 4294967296 }
}

function playGame(seed: number, levels: [BotLevel, BotLevel], mapId = 'DemoMap'): { actions: number; problems: string[]; state: GameState } {
  const rand = seeded(seed)
  const d10 = () => Math.floor(rand() * 10) + 1
  const sq1 = randomSquad(3, rand), sq2 = randomSquad(3, rand)
  let s = startGame(createServerGame('A', 'B', sq1, sq2, randomDeck(sq1, rand), randomDeck(sq2, rand), { rng: d10, random: rand, mapId }))
  const totals = cardTotals(s)
  const level: Record<PlayerId, BotLevel> = { player1: levels[0], player2: levels[1] }
  let n = 0
  for (; n < 3000 && s.phase !== 'finished'; n++) {
    const player = actingPlayer(s)
    let r = processAction(s, chooseBotAction(s, player, rand, level[player]), player, d10, { choosePushes: true })
    if (!r.success) r = processAction(s, botFallback(s), player, d10, { choosePushes: true })
    if (!r.success) return { actions: n, problems: [`Bloqueo: ${r.error}`], state: s }
    s = r.state!
    const problems = checkInvariants(s, totals)
    if (problems.length) return { actions: n, problems, state: s }
  }
  return { actions: n, problems: s.phase === 'finished' ? [] : ['La partida no terminó'], state: s }
}

describe('Invariantes del estado', () => {
  it('un estado coherente no da problemas', () => {
    expect(checkInvariants(makeGame([makeUnit('a', 'player1', { q: 1, r: 1 }), makeUnit('b', 'player2', { q: 3, r: 3 })]))).toEqual([])
  })
  it('detecta ocupación incoherente, HP fuera de rango y Energy negativa', () => {
    const s = makeGame([makeUnit('a', 'player1', { q: 1, r: 1 }), makeUnit('b', 'player2', { q: 3, r: 3 })])
    s.board['1,1'].occupiedBy = null
    s.units.b.currentHp = 0
    s.units.b.energy = -1
    expect(checkInvariants(s)).toHaveLength(3)
  })

  for (const [seed, levels, map] of [[1, ['facil', 'facil'], 'DemoMap'], [2, ['normal', 'dificil'], 'AzureFang'], [3, ['dificil', 'facil'], 'OperationLockdown'], [4, ['facil', 'normal'], 'OperationGravedigger']] as const) {
    it(`partida completa en ${map} (semilla ${seed}, ${levels.join(' contra ')}) sin estados inválidos`, () => {
      const r = playGame(seed, [...levels], map)
      expect(r.problems).toEqual([])
      expect(r.state.winner).toBeTruthy()
    }, 60_000)
  }
})
