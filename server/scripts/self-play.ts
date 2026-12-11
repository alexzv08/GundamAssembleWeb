/**
 * self-play.ts
 *
 * Dos bots juegan partidas completas contra el motor del servidor (sin sockets
 * ni React) con escuadras y mazos aleatorios válidos. Detecta excepciones,
 * bucles infinitos y estados inválidos.
 *
 * Uso:
 *   cd server
 *   npx tsx scripts/self-play.ts [--games 50] [--seed 42] [--verbose]
 */
import { progressBar } from './progress'
import { createServerGame } from '../src/game/createServerGame'
import { startRecording, recordedAction, replayFrames } from '../src/game/replay'
import { chooseBotAction, actingPlayer, botFallback, BOT_LEVELS, type BotLevel } from '../src/game/bot'
import { processAction } from '../src/game/engine'
import { startGame } from '../src/game/activation'
import { reachableFor, attackableHexes, attackableHexesWith, targetAt, canPlayResponseCard, rwsDeployHexes } from '../src/game/queries'
import { hexKey, keyToHex, gridDistance } from '../src/game/hexGrid'
import { loadUnitCatalog, loadTacticsCatalog, validateSquad, eligibleCards, requiredDeckSize } from '../src/game/catalog'
import { checkInvariants, cardTotals } from '../src/game/invariants'
import { listMaps } from '../src/game/maps'
import { randomPreset } from '../src/game/squads'
import type { GameState, GameAction, PlayerId } from '../src/types'

const args = process.argv.slice(2)
const arg = (name: string, def: number) => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : def }
const NUM_GAMES = arg('--games', 100)
const VERBOSE = args.includes('--verbose')
const RANDOM_SQUADS = args.includes('--random')
let seed = arg('--seed', Date.now() % 100000)
const MAX_ACTIONS = 3000
// Como en una partida real: el bot elige cada hex de los Push / Pull
const OPTS = { choosePushes: true }
let forcedChoices = 0

function rand(): number {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
}
const d10 = () => Math.floor(rand() * 10) + 1
const pickOne = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]
function shuffle<T>(xs: T[]): T[] {
    const a = [...xs]
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1));[a[i], a[j]] = [a[j], a[i]] }
    return a
}

const units = loadUnitCatalog()
const tactics = loadTacticsCatalog()
// La IA es la misma que usa el rival automático (src/game/bot.ts)
// Nivel de cada bando: --p1 facil|normal|dificil --p2 ... (por defecto fácil contra fácil)
const levelArg = (name: string): BotLevel => { const i = args.indexOf(name); const v = i >= 0 ? args[i + 1] : 'facil'; return (BOT_LEVELS as string[]).includes(v) ? v as BotLevel : 'facil' }
const LEVELS: Record<PlayerId, BotLevel> = { player1: levelArg('--p1'), player2: levelArg('--p2') }
const botAction = (s: GameState, player: PlayerId) => chooseBotAction(s, player, rand, LEVELS[player])

function randomSquad(): string[] {
    for (;;) {
        const squad = shuffle(units).slice(0, 3).map(u => u.cardId)
        if (validateSquad(squad, units) === null) return squad
    }
}
function randomDeck(squad: string[]): string[] {
    const size = requiredDeckSize(squad, units, tactics)
    return shuffle(eligibleCards(squad, units, tactics)).slice(0, size).map(c => c.id)
}

interface Result { ok: boolean; actions: number; winner?: PlayerId; vp?: [number, number]; error?: string }

// Cada partida en uno de los mapas oficiales (--map <id> para fijar uno)
const MAP_ARG = (() => { const i = args.indexOf('--map'); return i >= 0 ? args[i + 1] : null })()
const MAPS = MAP_ARG ? [MAP_ARG] : listMaps().filter(m => m.squadSize === 3).map(m => m.id)

function runGame(mapId: string): Result {
    // Escuadras predefinidas (data/squads); con --random, escuadras y mazos al azar
    const pick = () => { if (RANDOM_SQUADS) { const u = randomSquad(); return { units: u, cards: randomDeck(u) } } const p = randomPreset(rand); return { units: p.units, cards: p.cards } }
    const a = pick(), b = pick()
    let s = createServerGame('BotA', 'BotB', a.units, b.units, a.cards, b.cards, { rng: d10, random: rand, mapId })
    s = startGame(s)
    const rec = startRecording(s)
    const totals = cardTotals(s)
    let errors = 0
    for (let n = 0; n < MAX_ACTIONS; n++) {
        if (s.phase === 'finished') {
            // La repetición (estado inicial + acciones + dados) debe reconstruir la misma partida
            const frames = replayFrames(rec)
            const last = frames[frames.length - 1] as unknown as Record<string, unknown>
            const cur = s as unknown as Record<string, unknown>
            const diff = [...new Set([...Object.keys(cur), ...Object.keys(last)])]
                .filter(k => k !== 'turnClock' && JSON.stringify(cur[k]) !== JSON.stringify(last[k]))
            if (frames.length !== rec.steps.length + 1 || diff.length) {
                return { ok: false, actions: n, error: `La repetición no reproduce la partida (${frames.length}/${rec.steps.length + 1} pasos; difieren: ${diff.join(', ')})` }
            }
            return { ok: true, actions: n, winner: s.winner!, vp: [s.players.player1.vp, s.players.player2.vp] }
        }
        const player = actingPlayer(s)
        const action = botAction(s, player)
        let r
        try {
            r = recordedAction(rec, s, action, player, d10, OPTS)
        } catch (e) {
            return { ok: false, actions: n, error: `Excepción en ${action.type}: ${(e as Error).stack}` }
        }
        if (!r.success) {
            // Un fallo de validación no es un bug si el bot puede seguir: forzamos una salida segura.
            // Solo cuenta como bloqueo una racha de rechazos seguidos
            if (++errors > 50) return { ok: false, actions: n, error: `50 rechazos seguidos; último: ${action.type} → ${r.error}` }
            const fallback: GameAction = botFallback(s)
            if (VERBOSE) console.log(`  rechazado ${action.type}: ${r.error}`)
            r = recordedAction(rec, s, fallback, player, d10, OPTS)
            if (!r.success) {
                // Sobre la Base sin haber avanzado: avanzar a cualquier hex
                const reach = [...reachableFor(s, s.activeUnitId!, { kind: 'advance' }).keys()]
                if (reach.length) r = recordedAction(rec, s, { type: 'ADVANCE', unitId: s.activeUnitId!, to: keyToHex(reach[0]) }, player, d10, OPTS)
            }
            if (!r.success) return { ok: false, actions: n, error: `Bloqueo: ${r.error}` }
        } else {
            errors = 0
        }
        s = r.state!
        if (s.pendingForcedMove) forcedChoices++
        // Invariantes
        const problems = checkInvariants(s, totals)
        if (problems.length) return { ok: false, actions: n, error: `Estado inválido tras ${action.type}: ${problems.join("; ")}` }
    }
    return { ok: false, actions: MAX_ACTIONS, error: 'Límite de acciones alcanzado (¿bucle infinito?)' }
}

const startSeed = seed
let ok = 0
const wins = { player1: 0, player2: 0 }
let totalActions = 0
const bar = progressBar(NUM_GAMES, 'Self-play')
for (let g = 0; g < NUM_GAMES; g++) {
    const r = runGame(MAPS[g % MAPS.length])
    if (r.ok) { ok++; wins[r.winner!]++; totalActions += r.actions }
    else console.log(`Partida ${g + 1} (${MAPS[g % MAPS.length]}): ERROR tras ${r.actions} acciones — ${r.error}`)
    bar.update(g + 1, `${ok} completas`)
}
console.log(`\nNiveles: P1 ${LEVELS.player1} · P2 ${LEVELS.player2}`)
console.log(`Semilla ${startSeed}: ${ok}/${NUM_GAMES} partidas completas, media ${Math.round(totalActions / Math.max(ok, 1))} acciones`)
console.log(`Victorias: P1 ${wins.player1} · P2 ${wins.player2} · elecciones de Push/Pull: ${forcedChoices}`)
process.exit(ok === NUM_GAMES ? 0 : 1)
