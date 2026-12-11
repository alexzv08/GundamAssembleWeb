/**
 * simulation.ts — simulación de combates (fase 6).
 *
 * Cada escuadra predefinida (data/squads) juega `--games` partidas con cada estrategia
 * del experto (equilibrada, agresión, control, velocidad) contra rivales al azar (escuadra
 * y estrategia), los dos con el nivel experto. Las partidas van por parejas: mismo rival y
 * mismo mapa, una en cada bando; los mapas rotan entre los 4 escenarios.
 * Reparte las partidas entre varios procesos y apunta cada resultado en cuanto termina
 * (JSONL), así que se puede cortar y reanudar con el mismo comando.
 *
 * Uso:   npx tsx scripts/simulation.ts [--games 100] [--workers 12] [--out <dir>]
 *        npx tsx scripts/simulation-report.ts [--out <dir>]     (resume los resultados)
 *        Ampliar una simulación terminada: el mismo comando con más --games y su --out
 *        (la ronda g es la misma partida en las dos: solo se juegan las nuevas).
 */
import fs from 'fs'
import path from 'path'
import { fork } from 'child_process'
import type { GameAction, GameState, PlayerId } from '../src/types'
import { createServerGame } from '../src/game/createServerGame'
import { startGame } from '../src/game/activation'
import { processAction } from '../src/game/engine'
import { chooseBotAction, actingPlayer, botFallback, type BotStrategy } from '../src/game/bot'
import { reachableFor } from '../src/game/queries'
import { keyToHex } from '../src/game/hexGrid'
import { presetSquads } from '../src/game/squads'
import { listMaps } from '../src/game/maps'

const args = process.argv.slice(2)
const arg = (name: string, def: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def }
const GAMES = Number(arg('games', '100'))
const WORKERS = Number(arg('workers', '12'))
const OUT = path.resolve(arg('out', path.join(__dirname, `../data/runtime/simulacion-${GAMES}`)))
const WORKER = args.includes('--worker') ? Number(arg('worker', '0')) : null
const LIMIT = Number(arg('limit', '0'))   // para pruebas: solo las N primeras tareas

export const STRATEGIES: BotStrategy[] = ['equilibrada', 'agresion', 'control', 'velocidad']
export const SQUADS = presetSquads()
// Los 4 escenarios oficiales (no los mapas de prueba que haya en la carpeta)
export const MAPS = ['AzureFang', 'DemoMap', 'OperationGravedigger', 'OperationLockdown'].filter(id => listMaps().some(m => m.id === id))
const TOTAL = SQUADS.length * STRATEGIES.length * GAMES

function mulberry32(seed: number) {
    return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

// VP de cada bando según de dónde salen (registro de la partida)
interface Sources { k: number; o: number; g: number }
function vpSources(s: GameState, p: PlayerId): Sources {
    const out = { k: 0, o: 0, g: 0 }
    for (const e of s.log) {
        if (e.playerId !== p) continue
        const vp = Number(/\+(\d+) VP/.exec(e.message)?.[1] ?? 0)
        if (!vp) continue
        if (e.message.includes('derrotado') || e.message.includes('destruido')) out.k += vp
        else if (e.message.startsWith('Objetivo') || e.message.includes('caja')) out.o += vp
        else if (e.message.includes('Garrison')) out.g += vp
    }
    return out
}

export interface SimRecord {
    t: number
    a: string; sA: BotStrategy      // escuadra (id) y estrategia estudiadas
    b: string; sB: BotStrategy      // rival
    map: string
    side: PlayerId                  // bando de A
    w: 'A' | 'B' | null
    vA: number; vB: number
    xA?: Sources; xB?: Sources      // de dónde salen los VP
    n: number
    err?: string
}

function runTask(t: number): SimRecord {
    // Las tareas van por rondas: la ronda g juega la partida g de todas las combinaciones, así
    // un resumen a medias ya cubre todas las escuadras y estrategias por igual
    const COMBOS = SQUADS.length * STRATEGIES.length
    const g = Math.floor(t / COMBOS)
    const combo = t % COMBOS
    const sA = STRATEGIES[combo % STRATEGIES.length]
    const A = SQUADS[Math.floor(combo / STRATEGIES.length)]
    // Rival y mapa: los mismos para las dos partidas de cada pareja
    const pair = Math.floor(g / 2)
    const pr = mulberry32(combo * 7919 + pair * 104729 + 1)
    let B = SQUADS[Math.floor(pr() * SQUADS.length)]
    if (B.id === A.id) B = SQUADS[(SQUADS.indexOf(B) + 1) % SQUADS.length]
    const sB = STRATEGIES[Math.floor(pr() * STRATEGIES.length)]
    const map = MAPS[(pair + combo) % MAPS.length]
    const rand = mulberry32(t * 2654435761 + 12345)
    const d10 = () => Math.floor(rand() * 10) + 1
    const side: PlayerId = g % 2 === 0 ? 'player1' : 'player2'
    const other: PlayerId = side === 'player1' ? 'player2' : 'player1'
    const strat: Record<PlayerId, BotStrategy> = side === 'player1' ? { player1: sA, player2: sB } : { player1: sB, player2: sA }
    const base = { t, a: A.id, sA, b: B.id, sB, map, side }
    const [q1, q2] = side === 'player1' ? [A, B] : [B, A]
    let s: GameState = startGame(createServerGame('P1', 'P2', q1.units, q2.units, q1.cards, q2.cards, { rng: d10, random: rand, mapId: map }))
    let n = 0, rejected = 0
    try {
        for (; n < 3000 && s.phase !== 'finished'; n++) {
            const p = actingPlayer(s)
            let r = processAction(s, chooseBotAction(s, p, rand, 'experto', strat[p]), p, d10, { choosePushes: true })
            if (!r.success) {
                if (++rejected > 50) throw new Error(`50 rechazos seguidos: ${r.error}`)
                r = processAction(s, botFallback(s), p, d10, { choosePushes: true })
                if (!r.success && s.activeUnitId) {
                    const reach = [...reachableFor(s, s.activeUnitId, { kind: 'advance' }).keys()]
                    if (reach.length) r = processAction(s, { type: 'ADVANCE', unitId: s.activeUnitId, to: keyToHex(reach[0]) } as GameAction, p, d10, { choosePushes: true })
                }
                if (!r.success) throw new Error(`bloqueo: ${r.error}`)
            } else rejected = 0
            s = r.state!
        }
        if (s.phase !== 'finished') throw new Error('límite de acciones')
    } catch (e) {
        return { ...base, w: null, vA: 0, vB: 0, n, err: (e as Error).message.slice(0, 200) }
    }
    return {
        ...base, w: s.winner === side ? 'A' : s.winner === other ? 'B' : null,
        vA: s.players[side].vp, vB: s.players[other].vp, xA: vpSources(s, side), xB: vpSources(s, other), n,
    }
}

export function readDone(file: string): Set<number> {
    const done = new Set<number>()
    if (!fs.existsSync(file)) return done
    for (const line of fs.readFileSync(file, 'utf-8').split('\n')) {
        if (!line) continue
        try { done.add(JSON.parse(line).t) } catch { /* línea cortada: se repite */ }
    }
    return done
}

function worker(w: number) {
    const file = path.join(OUT, `part-${w}.jsonl`)
    const done = readDone(file)
    const fd = fs.openSync(file, 'a')
    const last = LIMIT ? Math.min(LIMIT, TOTAL) : TOTAL
    for (let t = w; t < last; t += WORKERS) {
        if (done.has(t)) continue
        fs.writeSync(fd, JSON.stringify(runTask(t)) + '\n')
    }
    fs.closeSync(fd)
}

function countDone(): number {
    let n = 0
    for (const f of fs.readdirSync(OUT)) if (/^part-\d+\.jsonl$/.test(f)) n += readDone(path.join(OUT, f)).size
    return n
}

function fmt(min: number): string {
    if (!Number.isFinite(min)) return '?'
    return min < 60 ? `${Math.round(min)} min` : `${Math.floor(min / 60)} h ${Math.round(min % 60)} min`
}

function main() {
    fs.mkdirSync(OUT, { recursive: true })
    const total = LIMIT ? Math.min(LIMIT, TOTAL) : TOTAL
    const meta = { games: GAMES, workers: WORKERS, level: 'experto', squads: SQUADS.length, strategies: STRATEGIES, maps: MAPS, total }
    const metaFile = path.join(OUT, 'meta.json')
    if (fs.existsSync(metaFile)) {
        const prev = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
        // Se puede ampliar una simulación (de 100 a 200 partidas): las primeras rondas son las mismas
        if (prev.games > GAMES || prev.workers !== WORKERS) {
            console.error(`La carpeta ${OUT} es de otra simulación (${JSON.stringify(prev)}). Usa otra con --out o bórrala.`)
            process.exit(1)
        }
    }
    fs.writeFileSync(metaFile, JSON.stringify({ ...meta, started: new Date().toISOString() }, null, 2))
    const start = Date.now(), startDone = countDone()
    console.log(`Simulación: ${SQUADS.length} escuadras × ${STRATEGIES.length} estrategias × ${GAMES} partidas = ${total} (experto, ${MAPS.length} mapas, ${WORKERS} procesos). Ya hechas: ${startDone}`)
    let alive = WORKERS
    for (let w = 0; w < WORKERS; w++) {
        const child = fork(__filename, [...args, '--worker', String(w)], { execArgv: process.execArgv })
        child.on('exit', code => {
            if (code) console.error(`El proceso ${w} terminó con código ${code}`)
            if (--alive === 0) { clearInterval(timer); report(); console.log(`Terminado: ${countDone()}/${total}`) }
        })
    }
    const report = () => {
        const done = countDone()
        const rate = (done - startDone) / ((Date.now() - start) / 1000)
        const eta = rate > 0 ? (total - done) / rate / 60 : Infinity
        const full = Math.round(done / total * 24)
        const line = `${new Date().toLocaleTimeString('es-ES')}  [${'█'.repeat(full)}${'░'.repeat(24 - full)}] ${done}/${total} · ${(100 * done / total).toFixed(1)} % · ${(rate * 3600).toFixed(0)} partidas/h · quedan ≈${fmt(eta)}`
        console.log(line)
        fs.writeFileSync(path.join(OUT, 'progress.txt'), line + '\n')
    }
    const timer = setInterval(report, 30_000)
}

if (WORKER !== null) worker(WORKER)
else if (require.main === module) main()
