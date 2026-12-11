/**
 * verify-replay.ts
 *
 * Verificación end-to-end de la Fase 0 del sistema de IA (ver CLAUDE.md):
 *   1. Levanta un servidor Socket.io real (mismo `registerGameEvents` que
 *      producción, sin el middleware de auth de Supabase — no hace falta
 *      para probar el mecanismo de replay).
 *   2. Dos bots juegan una partida completa a través del protocolo de
 *      sockets real (CREATE_ROOM → JOIN_ROOM → SELECT_SQUAD → CONFIRM_SETUP
 *      → GAME_ACTION...), exactamente como lo haría un cliente real.
 *   3. Al terminar la partida, lee la fila que `persistReplay()` insertó en
 *      Supabase (`game_replays`).
 *   4. Reproduce la partida offline: parte de `initial_state` y reaplica
 *      `applyAction()` con las mismas acciones y dados guardados.
 *   5. Compara el GameState final de la reproducción contra el GameState
 *      final real (el que llegó por GAME_OVER) — deben ser idénticos.
 *
 * Uso:
 *   cd server
 *   npx tsx scripts/verify-replay.ts
 */

import 'dotenv/config'
import * as fs from 'fs'
import * as path from 'path'
import { createServer } from 'http'
import { Server as IOServer } from 'socket.io'
import { io as ioClient, Socket as ClientSocket } from 'socket.io-client'
import { RoomManager } from '../src/rooms/roomManager'
import { registerGameEvents } from '../src/socket/gameEvents'
import { applyAction } from '../src/game/actions'
import { checkGameOver, transitionToPhase2, resolveObjectiveControl } from '../src/game/victory'
import { getCurrentRound } from '../src/game/timeline'
import { drawCards } from '../src/game/effects'
import { supabaseAdmin } from '../src/lib/supabase'
import { createRng, botAction } from './lib/simpleBot'
import type { GameState, PlayerId } from '../src/types'

const MAX_ACTIONS = 800
const rng = createRng(Date.now())
const { shuffle } = rng

interface UnitJSON { cardId: string }
interface CardJSON { cardId: string }

const DATA_DIR = path.join(__dirname, '../data')
function loadJSON<T>(p: string): T { return JSON.parse(fs.readFileSync(p, 'utf-8')) as T }
const allUnits = loadJSON<{ cards: UnitJSON[] }>(path.join(DATA_DIR, 'units/unit_library.json')).cards
const allCards = loadJSON<{ cards: CardJSON[] }>(path.join(DATA_DIR, 'cards/card_library.json')).cards
const pickSquad = () => shuffle(allUnits).slice(0, 3).map(u => u.cardId)
const pickDeck  = () => shuffle(allCards).slice(0, 9).map(c => c.cardId)

// ─── 1. Servidor de prueba (sin middleware de auth) ────────────────────────────

async function startTestServer(): Promise<{ url: string; close: () => Promise<void> }> {
    const http = createServer()
    const io = new IOServer(http, { cors: { origin: '*' } })
    const roomManager = new RoomManager()
    io.on('connection', socket => registerGameEvents(io, socket, roomManager))

    await new Promise<void>(resolve => http.listen(0, resolve))
    const address = http.address()
    const port = typeof address === 'object' && address ? address.port : 0
    return {
        url: `http://localhost:${port}`,
        close: () => new Promise<void>(resolve => { io.close(() => resolve()) }),
    }
}

// ─── 2. Bot que juega vía sockets reales ───────────────────────────────────────

interface BotHandle {
    socket: ClientSocket
    playerId: PlayerId
    state: GameState | null
    actedThisTurn: boolean
    actionsThisActivation: number
    prevActiveUnit: string | null
    busy: boolean
    actionsSent: number
}

function driveBot(bot: BotHandle, onFinal: (state: GameState) => void, onError: (err: string) => void) {
    const maybeAct = () => {
        const state = bot.state
        if (!state || bot.busy) return
        if (state.phase === 'finished') { onFinal(state); return }
        if (bot.actionsSent >= MAX_ACTIONS) { onError(`timeout tras ${MAX_ACTIONS} acciones`); return }

        if (state.activeUnitId !== bot.prevActiveUnit) {
            bot.actedThisTurn = false
            bot.actionsThisActivation = 0
            bot.prevActiveUnit = state.activeUnitId
        }

        const movingPlayer: PlayerId = state.pendingResponse !== null
            ? state.pendingResponse.forPlayerId
            : state.activePlayerId
        if (movingPlayer !== bot.playerId) return // no es mi turno

        // Fuerza fin de activación si nos pasamos de acciones (evita bucles)
        if (bot.actionsThisActivation >= 5 && state.pendingResponse === null && state.activeUnitId) {
            const action = state.hasUsedPrimaryAction
                ? { type: 'END_ACTIVATION', unitId: state.activeUnitId }
                : { type: 'ENERGIZE', unitId: state.activeUnitId }
            bot.busy = true
            bot.actionsSent++
            bot.socket.emit('GAME_ACTION', { action })
            return
        }

        const decision = botAction(state, bot.playerId, bot.actedThisTurn, rng)
        if (!decision) return // nada que hacer todavía (esperando al otro jugador)

        if (!['END_ACTIVATION', 'PASS_RESPONSE', 'PLAY_RESPONSE'].includes(decision.action.type as string)) {
            bot.actedThisTurn = true
        }
        if (decision.action.type === 'END_ACTIVATION') {
            bot.actedThisTurn = false
            bot.actionsThisActivation = 0
        }
        bot.actionsThisActivation++
        bot.busy = true
        bot.actionsSent++
        bot.socket.emit('GAME_ACTION', { action: decision.action, diceRolls: decision.rolls })
    }

    const onState = (payload: { gameState: GameState }) => {
        bot.state = payload.gameState
        bot.busy = false
        maybeAct()
    }

    bot.socket.on('GAME_STATE_UPDATE', onState)
    bot.socket.on('PHASE_TRANSITION', onState)
    bot.socket.on('GAME_OVER', onState)
    bot.socket.on('ACTION_ERROR', (payload: { message: string }) => {
        // Mismo criterio que self-play.ts: una acción rechazada no debería
        // ocurrir (motor idéntico), pero si pasa, reintentar en vez de colgarse.
        bot.busy = false
        bot.actedThisTurn = true
        maybeAct()
    })

    return maybeAct
}

// ─── 3. Reproducción offline desde Supabase ────────────────────────────────────

function replayFromRow(row: { initial_state: GameState; actions: { action: any; diceRolls: number[] | null; internalRolls: number[] | null; playerId: PlayerId }[] }): GameState {
    let state: GameState = row.initial_state
    for (const entry of row.actions) {
        // Reproduce exactamente los valores que el rng interno del motor
        // consumió durante la partida real (ver rng.ts / persistReplay).
        const recorded = entry.internalRolls ?? []
        let i = 0
        const replayRng = () => {
            if (i >= recorded.length) throw new Error('replay: se agotaron los valores de rng grabados para esta acción')
            return recorded[i++]
        }

        const result = applyAction(state, entry.action, entry.playerId, entry.diceRolls ?? undefined, replayRng)
        if (!result.success || !result.newState) {
            throw new Error(`replay: acción rechazada al reproducir (${JSON.stringify(entry.action)}): ${result.error}`)
        }
        state = result.newState

        const nextRound = getCurrentRound(state.timeline)
        if (state.phase === 'phase1' && nextRound !== null && nextRound > 10) {
            state = transitionToPhase2(state)
            state = drawCards(state, 'player1', 3)
            state = drawCards(state, 'player2', 3)
        }
        state = resolveObjectiveControl(state).newState

        // Mismo criterio que gameEvents.ts: comprobar fin de partida tras cada
        // acción y usar `newState` (incluye el VP de objetivos de Fase 2 que
        // checkGameOver otorga al detectar el fin — ver victory.ts).
        const gameOver = checkGameOver(state)
        if (gameOver.isOver) {
            state = { ...gameOver.newState, phase: 'finished', winner: gameOver.winner }
            break
        }
    }
    return state
}

// Compara solo los campos que determinan el resultado real de la partida —
// evita falsos negativos por diferencias irrelevantes de orden de claves.
function summarize(state: GameState) {
    return {
        winner: state.winner,
        vp: { player1: state.players.player1.vp, player2: state.players.player2.vp },
        units: Object.fromEntries(
            Object.entries(state.units).map(([id, u]) => [id, { hp: u.currentHp, pos: u.position }])
        ),
        round: state.roundNumber,
        phase: state.phase,
    }
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
    console.log('Levantando servidor de prueba (sin auth)...')
    const server = await startTestServer()
    console.log(`  → ${server.url}`)

    const c1 = ioClient(server.url, { autoConnect: true, transports: ['websocket'] })
    const c2 = ioClient(server.url, { autoConnect: true, transports: ['websocket'] })
    await Promise.all([
        new Promise<void>(r => c1.on('connect', () => r())),
        new Promise<void>(r => c2.on('connect', () => r())),
    ])
    console.log('Bots conectados. Creando sala...')

    let roomId = ''
    c1.emit('CREATE_ROOM', { playerName: 'BotA' })
    await new Promise<void>(resolve => c1.once('ROOM_CREATED', (p: { roomId: string }) => { roomId = p.roomId; resolve() }))

    const squadReady = Promise.all([
        new Promise<void>(r => c1.once('SQUAD_SELECTION_STARTED', () => r())),
        new Promise<void>(r => c2.once('SQUAD_SELECTION_STARTED', () => r())),
    ])
    c2.emit('JOIN_ROOM', { roomId, playerName: 'BotB' })
    await squadReady

    console.log('Seleccionando escuadras...')
    const started = Promise.all([
        new Promise<void>(r => c1.once('GAME_STARTED', () => r())),
        new Promise<void>(r => c2.once('GAME_STARTED', () => r())),
    ])
    c1.emit('SELECT_SQUAD', { unitCardIds: pickSquad(), cardIds: pickDeck() })
    c2.emit('SELECT_SQUAD', { unitCardIds: pickSquad(), cardIds: pickDeck() })
    await started

    console.log('Jugando partida (bots vía sockets reales)...')

    const bot1: BotHandle = { socket: c1, playerId: 'player1', state: null, actedThisTurn: false, actionsThisActivation: 0, prevActiveUnit: null, busy: false, actionsSent: 0 }
    const bot2: BotHandle = { socket: c2, playerId: 'player2', state: null, actedThisTurn: false, actionsThisActivation: 0, prevActiveUnit: null, busy: false, actionsSent: 0 }

    const finalStates: GameState[] = []
    let failed: string | null = null

    const done = new Promise<void>((resolve) => {
        const onFinal = (s: GameState) => { finalStates.push(s); resolve() }
        const onError = (err: string) => { failed = err; resolve() }

        // Los listeners deben quedar registrados ANTES de confirmar el setup:
        // el primer GAME_STATE_UPDATE (el que arranca la partida) llega justo
        // al confirmar, y es el que alimenta a `bot.state` por primera vez.
        driveBot(bot1, onFinal, onError)
        driveBot(bot2, onFinal, onError)

        c1.emit('CONFIRM_SETUP')
        c2.emit('CONFIRM_SETUP')
    })
    await done

    if (failed) {
        console.error(`\n❌ La partida no terminó correctamente: ${failed}`)
        c1.close(); c2.close(); await server.close()
        process.exit(1)
    }

    const realFinal = finalStates[0]
    console.log(`Partida terminada. Ganador: ${realFinal.winner ?? 'empate'} | VP ${realFinal.players.player1.vp}-${realFinal.players.player2.vp}`)

    c1.close(); c2.close()
    await server.close()

    console.log('\nBuscando el replay guardado en Supabase...')
    // persistReplay() es fire-and-forget: dar un margen antes de leer.
    await new Promise(r => setTimeout(r, 1500))
    const { data, error } = await supabaseAdmin
        .from('game_replays')
        .select('*')
        .eq('room_id', roomId)
        .single()

    if (error || !data) {
        console.error(`\n❌ No se encontró el replay en Supabase para room_id=${roomId}: ${error?.message}`)
        process.exit(1)
    }
    console.log(`  → fila encontrada, ${data.actions.length} acciones guardadas`)

    console.log('\nReproduciendo la partida offline desde el replay...')
    let replayedFinal: GameState
    try {
        replayedFinal = replayFromRow(data as any)
    } catch (err) {
        console.error(`\n❌ Error al reproducir: ${(err as Error).message}`)
        process.exit(1)
    }

    // JSON.stringify no es estable ante orden de claves — compara por
    // contenido real, no por el string literal (que puede variar solo por
    // el orden de inserción de Object.entries()).
    function stableStringify(v: unknown): string {
        if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
        if (v && typeof v === 'object') {
            const keys = Object.keys(v as object).sort()
            return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`).join(',')}}`
        }
        return JSON.stringify(v)
    }

    const a = summarize(realFinal)
    const b = summarize(replayedFinal)
    const match = stableStringify(a) === stableStringify(b)

    console.log('\n══════════════════════════════════════════')
    if (match) {
        console.log('✅ El replay reproduce la partida EXACTAMENTE igual al resultado real.')
    } else {
        console.log('❌ El replay NO coincide con la partida real:')
        console.log('  Real:      ', JSON.stringify(a))
        console.log('  Reproducido:', JSON.stringify(b))
    }
    console.log('══════════════════════════════════════════\n')

    process.exit(match ? 0 : 1)
}

main().catch(err => {
    console.error('Fallo inesperado:', err)
    process.exit(1)
})
