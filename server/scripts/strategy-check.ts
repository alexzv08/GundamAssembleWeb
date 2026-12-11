// ¿Juegan distinto las estrategias del experto? Cada estrategia juega contra el experto
// equilibrado (escuadras predefinidas, mismos enfrentamientos en los dos bandos, los 4 mapas)
// y se cuenta de dónde saca los VP y cómo juega.
//   npx tsx scripts/strategy-check.ts --s agresion --games 60 --seed 1
import type { GameState, PlayerId, GameAction } from '../src/types'
import { createServerGame } from '../src/game/createServerGame'
import { startGame } from '../src/game/activation'
import { processAction } from '../src/game/engine'
import { chooseBotAction, actingPlayer, botFallback, type BotStrategy } from '../src/game/bot'
import { randomPreset } from '../src/game/squads'
import { listMaps } from '../src/game/maps'
import { progressBar } from './progress'

const args = process.argv.slice(2)
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d }
const S = arg('s', 'agresion') as BotStrategy
const GAMES = Number(arg('games', '60'))
let seed = Number(arg('seed', '1'))
const rand = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const d10 = () => Math.floor(rand() * 10) + 1
const MAPS = listMaps().map(m => m.id)

const tot = { wins: 0, vp: 0, vpRival: 0, kills: 0, objectives: 0, garrisons: 0, rws: 0, attacks: 0, dashes: 0, activations: 0, cards: 0, commands: 0 }
const bar = progressBar(GAMES, S)
let sq: ReturnType<typeof randomPreset>[] = []
for (let g = 0; g < GAMES; g++) {
    if (g % 2 === 0) sq = [randomPreset(rand), randomPreset(rand)]
    const me: PlayerId = g % 2 === 0 ? 'player1' : 'player2'
    const map = MAPS[Math.floor(g / 2) % MAPS.length]
    let s: GameState = startGame(createServerGame('P1', 'P2', sq[0].units, sq[1].units, sq[0].cards, sq[1].cards, { rng: d10, random: rand, mapId: map }))
    let lastActive: string | null = null
    for (let n = 0; n < 3000 && s.phase !== 'finished'; n++) {
        const p = actingPlayer(s)
        const action: GameAction = chooseBotAction(s, p, rand, 'experto', p === me ? S : 'equilibrada')
        if (p === me) {
            if (action.type === 'ATTACK' || action.type === 'ATTACK_GARRISON' || action.type === 'ATTACK_RWS') tot.attacks++
            if (action.type === 'DASH') tot.dashes++
            if (action.type === 'PLAY_CARD' || action.type === 'PLAY_RESPONSE') tot.cards++
            if (action.type === 'USE_ABILITY') tot.commands++
        }
        let r = processAction(s, action, p, d10, { choosePushes: true })
        if (!r.success) r = processAction(s, botFallback(s), p, d10, { choosePushes: true })
        if (!r.success) break
        s = r.state!
        if (s.activeUnitId && s.activeUnitId !== lastActive && s.activePlayerId === me) tot.activations++
        lastActive = s.activeUnitId
    }
    for (const e of s.log) {
        if (e.playerId !== me) continue
        const vp = Number(/\+(\d+) VP/.exec(e.message)?.[1] ?? 0)
        if (!vp) continue
        if (e.message.includes('derrotado')) tot.kills += vp
        else if (e.message.startsWith('Objetivo') || e.message.includes('caja')) tot.objectives += vp
        else if (e.message.includes('Garrison')) tot.garrisons += vp
        else tot.rws += vp
    }
    if (s.winner === me) tot.wins++
    tot.vp += s.players[me].vp
    tot.vpRival += s.players[me === 'player1' ? 'player2' : 'player1'].vp
    bar.update(g + 1, `${(100 * tot.wins / (g + 1)).toFixed(0)} % de victorias`)
}
const per = (n: number) => (n / GAMES).toFixed(1)
console.log(JSON.stringify({
    estrategia: S, partidas: GAMES, victorias: +(100 * tot.wins / GAMES).toFixed(1),
    vp: +per(tot.vp), vpRival: +per(tot.vpRival), vpDerribos: +per(tot.kills), vpObjetivos: +per(tot.objectives),
    vpGarrisons: +per(tot.garrisons), vpRws: +per(tot.rws), ataques: +per(tot.attacks), dash: +per(tot.dashes),
    activaciones: +per(tot.activations), cartas: +per(tot.cards), commands: +per(tot.commands),
}))
