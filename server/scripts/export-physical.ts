/**
 * export-physical.ts — exporta las partidas físicas registradas (modo mesa) para el modelo.
 *
 * Lee las repeticiones del almacén (GAME_STORE=file|supabase, como el servidor) y escribe un
 * JSONL con una partida por línea: jugadores, mapa, escuadras y mazos de los dos, resultado,
 * y el registro completo (estado inicial + cada acción con sus dados), que se puede volver a
 * reproducir con replayFrames. Cada partida se reproduce antes de exportarla (`valid`).
 *
 * Uso: npx tsx scripts/export-physical.ts [--out data/runtime/partidas-fisicas.jsonl] [--all]
 *      --all exporta también las partidas sin terminar (por defecto solo las terminadas)
 */
import fs from 'fs'
import path from 'path'
import 'dotenv/config'
import { createReplayStore } from '../src/rooms/gameStore'
import { replayFrames } from '../src/game/replay'
import type { GameState, PlayerId } from '../src/types'
import { progressBar } from './progress'

const args = process.argv.slice(2)
const i = args.indexOf('--out')
const OUT = path.resolve(i >= 0 ? args[i + 1] : path.join(__dirname, '../data/runtime/partidas-fisicas.jsonl'))
const ALL = args.includes('--all')
const SIDES: PlayerId[] = ['player1', 'player2']

function squads(s: GameState) {
    const units = Object.fromEntries(SIDES.map(p => [p, Object.values(s.units).filter(u => u.playerId === p && !u.reinforcement).map(u => u.cardId)]))
    const decks = Object.fromEntries(SIDES.map(p => { const t = s.players[p].tactics; return [p, [...t.hand, ...t.deck].map(c => c.id)] }))
    return { units, decks }
}

async function main() {
    const store = await createReplayStore()
    const list = (await store.listAll()).filter(r => r.physical && (ALL || r.winner))
    fs.mkdirSync(path.dirname(OUT), { recursive: true })
    const fd = fs.openSync(OUT, 'w')
    const bar = progressBar(list.length, 'Partidas físicas')
    let valid = 0
    for (const [n, summary] of list.entries()) {
        const rep = await store.load(summary.id)
        if (!rep) continue
        const frames = replayFrames(rep)
        const ok = frames.length === rep.steps.length + 1
        if (ok) valid++
        const final = frames[frames.length - 1]
        const { units, decks } = squads(rep.initial)
        fs.writeSync(fd, JSON.stringify({
            id: summary.id, createdAt: summary.createdAt, map: summary.mapId,
            players: summary.players, squads: units, decks,
            first: rep.initial.activePlayerId,
            finished: final.phase === 'finished', winner: summary.winner, winReason: summary.winReason, vp: summary.vp,
            steps: rep.steps.length, valid: ok,
            record: { initial: rep.initial, steps: rep.steps, manualDice: rep.manualDice },
        }) + '\n')
        bar.update(n + 1, `${valid} válidas`)
    }
    fs.closeSync(fd)
    console.log(`${list.length} partidas físicas${ALL ? '' : ' terminadas'} (${valid} se reproducen bien) en ${OUT}`)
}

main().catch(e => { console.error(e); process.exit(1) })
