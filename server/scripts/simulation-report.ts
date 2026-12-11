/**
 * simulation-report.ts — resume la simulación de combates (scripts/simulation.ts).
 * Lee los part-*.jsonl y escribe summary.json: % de victorias con intervalo del 95 %
 * (Wilson) por escuadra, escuadra × estrategia (y la mejor estrategia de cada escuadra),
 * estrategia, estrategia × mapa, cruce de estrategias, mapa y bando, unidad y carta, y de
 * dónde salen los VP de cada estrategia.
 *
 * Uso: npx tsx scripts/simulation-report.ts [--out <dir>]
 *
 * Cada partida aporta dos observaciones (una por bando) a las tablas de escuadras,
 * unidades, cartas y estrategias; el cara a cara de estrategias solo cuenta cruces distintos.
 */
import fs from 'fs'
import path from 'path'
import type { SimRecord } from './simulation'
import { presetSquads } from '../src/game/squads'
import { loadUnitCatalog, loadTacticsCatalog } from '../src/game/catalog'

const args = process.argv.slice(2)
const i = args.indexOf('--out')
const OUT = path.resolve(i >= 0 ? args[i + 1] : path.join(__dirname, '../data/runtime/simulacion-100'))

const records: SimRecord[] = []
for (const f of fs.readdirSync(OUT)) {
    if (!/^part-\d+\.jsonl$/.test(f)) continue
    for (const line of fs.readFileSync(path.join(OUT, f), 'utf-8').split('\n')) {
        if (!line) continue
        try { records.push(JSON.parse(line)) } catch { /* línea a medias */ }
    }
}
const ok = records.filter(r => !r.err)
const squads = new Map(presetSquads().map(q => [q.id, q]))
const unitName = new Map(loadUnitCatalog().map(u => [u.cardId, u.name]))
const cardName = new Map(loadTacticsCatalog().map(c => [c.id, c.name]))
const squadLabel = (id: string) => {
    const q = squads.get(id)
    return { name: q?.name ?? id, units: (q?.units ?? []).map(u => unitName.get(u) ?? u) }
}

interface Tally { w: number; n: number; vp: number; vpOpp: number; k: number; o: number; g: number }
const tally = (): Tally => ({ w: 0, n: 0, vp: 0, vpOpp: 0, k: 0, o: 0, g: 0 })
interface Obs { won: boolean; vp: number; vpOpp: number; x?: { k: number; o: number; g: number } }
function add(m: Map<string, Tally>, key: string, o: Obs) {
    const t = m.get(key) ?? tally()
    t.w += o.won ? 1 : 0; t.n++; t.vp += o.vp; t.vpOpp += o.vpOpp
    if (o.x) { t.k += o.x.k; t.o += o.x.o; t.g += o.x.g }
    m.set(key, t)
}
function stats(t: Tally) {
    const p = t.n ? t.w / t.n : 0, z = 1.96, n = t.n
    const den = 1 + z * z / n, c = (p + z * z / (2 * n)) / den, h = n ? z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den : 0
    const avg = (x: number) => n ? +(x / n).toFixed(1) : 0
    return {
        games: n, wins: t.w, winRate: +(100 * p).toFixed(1), ci95: n ? [+(100 * (c - h)).toFixed(1), +(100 * (c + h)).toFixed(1)] : [0, 0],
        avgVp: avg(t.vp), avgVpOpp: avg(t.vpOpp), vpKills: avg(t.k), vpObjectives: avg(t.o), vpGarrisons: avg(t.g),
    }
}
function table<L extends object>(m: Map<string, Tally>, label: (k: string) => L) {
    return [...m.entries()].map(([k, t]) => ({ key: k, ...label(k), ...stats(t) })).sort((a, b) => b.winRate - a.winRate)
}

const bySquad = new Map<string, Tally>(), bySquadStrategy = new Map<string, Tally>()
const byStrategy = new Map<string, Tally>(), byStrategyMap = new Map<string, Tally>(), vsStrategy = new Map<string, Tally>()
const byMapSide = new Map<string, Tally>(), byUnit = new Map<string, Tally>(), byCard = new Map<string, Tally>()
const bySquadMap = new Map<string, Tally>()
let actions = 0, draws = 0

for (const r of ok) {
    actions += r.n
    if (!r.w) draws++
    const other = r.side === 'player1' ? 'player2' : 'player1'
    const sides = [
        { sq: r.a, st: r.sA, opp: r.sB, won: r.w === 'A', vp: r.vA, vpOpp: r.vB, x: r.xA, side: r.side },
        { sq: r.b, st: r.sB, opp: r.sA, won: r.w === 'B', vp: r.vB, vpOpp: r.vA, x: r.xB, side: other },
    ]
    for (const s of sides) {
        const o: Obs = { won: s.won, vp: s.vp, vpOpp: s.vpOpp, x: s.x }
        add(bySquad, s.sq, o)
        add(bySquadStrategy, `${s.sq}|${s.st}`, o)
        add(bySquadMap, `${s.sq}|${r.map}`, o)
        add(byStrategy, s.st, o)
        add(byStrategyMap, `${s.st}|${r.map}`, o)
        if (s.st !== s.opp) add(vsStrategy, `${s.st}|${s.opp}`, o)
        add(byMapSide, `${r.map}|${s.side}`, o)
        const q = squads.get(s.sq)
        for (const u of new Set(q?.units ?? [])) add(byUnit, u, o)
        for (const c of new Set(q?.cards ?? [])) add(byCard, c, o)
    }
}

// Mejor estrategia de cada escuadra (y cuánto mejora sobre la equilibrada)
const squadStrategy = table(bySquadStrategy, k => ({ squad: k.split('|')[0], strategy: k.split('|')[1], ...squadLabel(k.split('|')[0]) }))
const bestStrategy = [...bySquad.keys()].map(sq => {
    const rows = squadStrategy.filter(r => r.squad === sq)
    const best = rows[0], eq = rows.find(r => r.strategy === 'equilibrada')
    return { squad: sq, ...squadLabel(sq), best: best?.strategy, bestWinRate: best?.winRate, equilibradaWinRate: eq?.winRate, gain: best && eq ? +(best.winRate - eq.winRate).toFixed(1) : 0, all: Object.fromEntries(rows.map(r => [r.strategy, r.winRate])) }
}).sort((a, b) => (b.bestWinRate ?? 0) - (a.bestWinRate ?? 0))

const squadCount = (pred: (q: { units: string[]; cards: string[] }) => boolean) => presetSquads().filter(pred).length
const summary = {
    generated: new Date().toISOString(),
    games: ok.length, errors: records.length - ok.length, draws, avgActions: ok.length ? Math.round(actions / ok.length) : 0,
    errorSamples: records.filter(r => r.err).slice(0, 5).map(r => r.err),
    strategies: table(byStrategy, () => ({})),
    strategyByMap: table(byStrategyMap, k => ({ strategy: k.split('|')[0], map: k.split('|')[1] })),
    strategyVs: table(vsStrategy, k => ({ strategy: k.split('|')[0], opponent: k.split('|')[1] })),
    mapSide: table(byMapSide, k => ({ map: k.split('|')[0], side: k.split('|')[1] })),
    squads: table(bySquad, k => squadLabel(k)),
    squadStrategy,
    bestStrategy,
    squadMap: table(bySquadMap, k => ({ squad: k.split('|')[0], map: k.split('|')[1], ...squadLabel(k.split('|')[0]) })),
    units: table(byUnit, k => ({ name: unitName.get(k) ?? k, squads: squadCount(q => q.units.includes(k)) })),
    cards: table(byCard, k => ({ name: cardName.get(k) ?? k, squads: squadCount(q => q.cards.includes(k)) })),
}
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1))

const pct = (x: { winRate: number; ci95: number[] }) => `${x.winRate} % [${x.ci95[0]}-${x.ci95[1]}]`
console.log(`${ok.length} partidas (${summary.errors} con error, ${draws} sin ganador), ${summary.avgActions} acciones de media`)
console.log('\nEstrategias:'); for (const s of summary.strategies) console.log(`  ${s.key.padEnd(12)} ${pct(s)} · VP ${s.avgVp} (derribos ${s.vpKills}, Objetivos ${s.vpObjectives}, Garrisons ${s.vpGarrisons})`)
console.log('\nMejores escuadras:'); for (const s of summary.squads.slice(0, 10)) console.log(`  ${s.name.slice(0, 40).padEnd(40)} ${pct(s)}`)
console.log('\nPeores escuadras:'); for (const s of summary.squads.slice(-5)) console.log(`  ${s.name.slice(0, 40).padEnd(40)} ${pct(s)}`)
console.log(`\nResumen en ${path.join(OUT, 'summary.json')}`)
