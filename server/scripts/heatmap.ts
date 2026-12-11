/**
 * heatmap.ts — mapas de calor de las partidas guardadas por el análisis del bot
 * (npm run mapa-calor -- [--in <dir> ...] [--out <archivo.json>]).
 *
 * Reproduce cada partida de games.jsonl.gz paso a paso y cuenta, por hex:
 *   paso       por dónde pasan las unidades al moverse (Advance y Dash, ruta real)
 *   fin        dónde terminan su activación
 *   disparo    desde dónde atacan
 *   recibe     dónde están cuando les hacen daño
 *   muerte     dónde caen
 *   captura    dónde capturan o neutralizan Objetivos (el hex del Objetivo)
 * y las rutas más repetidas (de qué hex a qué hex se mueven).
 * Todo separado por nivel del bot, bando, fase y unidad, para filtrarlo en el informe.
 */
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import readline from 'readline'
import type { GameState, PlayerId } from '../src/types'
import type { ReplayRecord } from '../src/game/replay'
import { processAction } from '../src/game/engine'
import { REPLAY_OPTS } from '../src/game/replay'
import { moveOptionsFor } from '../src/game/queries'
import { findPath, hexKey } from '../src/game/hexGrid'
import { cloneState } from '../src/game/damage'
import type { Rng } from '../src/game/dice'

const args = process.argv.slice(2)
const ins: string[] = []
for (let i = 0; i < args.length; i++) if (args[i] === '--in') ins.push(path.resolve(args[++i]))
const base = path.join(__dirname, '../data/analisis/2026-12-11')
if (!ins.length) ins.push(path.join(base, 'exp-vs-dif'), path.join(base, 'exp-vs-exp'))
const oi = args.indexOf('--out')
const OUT = path.resolve(oi >= 0 ? args[oi + 1] : path.join(base, 'heatmap.json'))

const LAYERS = ['paso', 'fin', 'disparo', 'recibe', 'muerte', 'captura'] as const
type Layer = typeof LAYERS[number]
// hoja = nivel|bando|fase|unidad → capa → hex → veces
const counts = new Map<string, Record<Layer, Map<string, number>>>()
const routes = new Map<string, Map<string, number>>()
let board: unknown = null
let games = 0
const gamesBy: Record<string, number> = {}   // nivel|bando → partidas, para dar las cifras por partida

const leaf = (level: string, side: PlayerId, phase: string, unit: string | undefined) => `${level}|${side}|${phase === 'phase2' ? 2 : 1}|${unit ?? '?'}`
function add(key: string, layer: Layer, hex: string, n = 1) {
    let c = counts.get(key)
    if (!c) { c = Object.fromEntries(LAYERS.map(l => [l, new Map()])) as Record<Layer, Map<string, number>>; counts.set(key, c) }
    c[layer].set(hex, (c[layer].get(hex) ?? 0) + n)
}

async function main() {
    for (const dir of ins) {
        const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, 'games.jsonl.gz')).pipe(zlib.createGunzip()), crlfDelay: Infinity })
        for await (const line of rl) {
            if (!line) continue
            const g = JSON.parse(line) as { levels: Record<PlayerId, string>; replay: ReplayRecord }
            playGame(g.levels, g.replay)
            if (++games % 100 === 0) console.log(`${games} partidas`)
        }
    }
    const pack = (m: Map<string, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]))
    const out = {
        generated: new Date().toISOString(), games, gamesBy, board,
        leaves: Object.fromEntries([...counts].map(([k, c]) => [k, Object.fromEntries(LAYERS.map(l => [l, pack(c[l])]))])),
        routes: Object.fromEntries([...routes].map(([k, m]) => [k, Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, 60))])),
    }
    fs.writeFileSync(OUT, JSON.stringify(out))
    console.log(`${games} partidas · ${counts.size} combinaciones · ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB en ${OUT}`)
}

function playGame(levels: Record<PlayerId, string>, rec: ReplayRecord) {
    for (const p of ['player1', 'player2'] as PlayerId[]) gamesBy[`${levels[p]}|${p}`] = (gamesBy[`${levels[p]}|${p}`] ?? 0) + 1
    let s: GameState = cloneState(rec.initial)
    if (!board) board = describeBoard(s)
    const unitOf = (id: string) => s.units[id]?.cardId ?? '?'
    for (const step of rec.steps) {
        if (step.forfeit) break
        let i = 0
        const rng: Rng = () => i < step.rolls.length ? step.rolls[i++] : 1
        const a = step.action
        const before = s
        const r = processAction(s, a, step.playerId, rng, REPLAY_OPTS)
        if (!r.success || !r.state) break
        const n = r.state
        const ph = before.phase
        // Movimientos: ruta real con el mismo cálculo que el motor
        if ((a.type === 'ADVANCE' || a.type === 'DASH') && before.units[a.unitId]?.position) {
            const u = before.units[a.unitId], from = u.position!
            const p = findPath(from, a.to, before.board, moveOptionsFor(before, a.unitId, { kind: a.type === 'DASH' ? 'dash' : 'advance' }))
            const k = leaf(levels[u.playerId], u.playerId, ph, u.cardId)
            for (const c of (p ?? [a.to]).slice(p ? 1 : 0)) add(k, 'paso', hexKey(c))
            const rk = `${hexKey(from)}>${hexKey(a.to)}`
            const m = routes.get(k) ?? new Map<string, number>(); m.set(rk, (m.get(rk) ?? 0) + 1); routes.set(k, m)
        }
        // Ataques: desde dónde y a quién le hacen daño
        if (n.lastAttack && JSON.stringify(n.lastAttack) !== JSON.stringify(before.lastAttack)) {
            const att = before.units[n.lastAttack.attackerId] ?? n.units[n.lastAttack.attackerId]
            if (att?.position || before.units[att?.id ?? '']?.position) {
                const pos = before.units[att.id]?.position ?? att.position!
                add(leaf(levels[att.playerId], att.playerId, ph, att.cardId), 'disparo', hexKey(pos))
            }
            for (const t of n.lastAttack.targets) {
                const tu = before.units[t.id]
                if (t.kind === 'unit' && tu?.position && t.damage > 0) add(leaf(levels[tu.playerId], tu.playerId, ph, tu.cardId), 'recibe', hexKey(tu.position), t.damage)
            }
        }
        // Derrotas
        for (const u of Object.values(before.units)) if (u.position && !n.units[u.id]?.position) add(leaf(levels[u.playerId], u.playerId, ph, u.cardId), 'muerte', hexKey(u.position))
        // Fin de activación
        if (before.activeUnitId && n.activeUnitId !== before.activeUnitId) {
            const u = n.units[before.activeUnitId]
            if (u?.position) add(leaf(levels[u.playerId], u.playerId, ph, u.cardId), 'fin', hexKey(u.position))
        }
        // Objetivos que cambian a favor de alguien (capturados o neutralizados)
        for (const [key, h] of Object.entries(n.board)) {
            const o = h.objectiveToken, prev = before.board[key].objectiveToken
            if (!o || !prev || o.controlledBy === prev.controlledBy) continue
            const who: PlayerId = o.controlledBy ?? (prev.controlledBy === 'player1' ? 'player2' : 'player1')
            const actor = before.activeUnitId ? unitOf(before.activeUnitId) : '?'
            add(leaf(levels[who], who, ph, before.activeUnitId && before.units[before.activeUnitId].playerId === who ? actor : '?'), 'captura', key)
        }
        s = n
    }
}

function describeBoard(s: GameState) {
    return {
        hexes: Object.values(s.board).map(h => ({
            k: hexKey(h.coord), q: h.coord.q, r: h.coord.r, t: h.terrain, e: h.elevation,
            o: h.objectiveToken ? { id: h.objectiveToken.id.replace(/\D/g, ''), vp: h.objectiveToken.vpValue } : null,
            g: h.garrisonToken?.owner ?? null,
        })),
        bases: { player1: s.players.player1.deployHex ? hexKey(s.players.player1.deployHex) : null, player2: s.players.player2.deployHex ? hexKey(s.players.player2.deployHex) : null },
        units: Object.fromEntries(Object.values(s.units).map(u => [u.cardId, u.name])),
    }
}

main()
