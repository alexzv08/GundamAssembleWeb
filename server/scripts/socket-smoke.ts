/**
 * socket-smoke.ts — prueba de humo de la capa Socket.IO sin Supabase.
 * Levanta el servidor de sockets con una autenticación falsa (userId en el
 * handshake), conecta dos clientes y juega hasta el final con acciones simples.
 *
 * Uso: cd server && npx tsx scripts/socket-smoke.ts
 * (necesita socket.io-client, que está en client/node_modules)
 */
import { createServer } from 'http'
import { Server } from 'socket.io'
import path from 'path'
import { RoomManager } from '../src/rooms/roomManager'
import { MemoryReplayStore } from '../src/rooms/gameStore'
import { registerGameEvents } from '../src/socket/gameEvents'
import { reachableFor, actingPlayer } from '../src/game/queries'
import { chooseBotAction } from '../src/game/bot'
import { keyToHex, getNeighbors, hexKey } from '../src/game/hexGrid'
import type { GameState } from '../src/types'
import { loadUnitCatalog, loadTacticsCatalog, eligibleCards, requiredDeckSize } from '../src/game/catalog'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { io: ioc } = require(path.join(__dirname, '../../client/node_modules/socket.io-client'))

const http = createServer()
const io = new Server(http)
const rm = new RoomManager()
rm.useReplayStore(new MemoryReplayStore())
io.use((socket, next) => { socket.data.userId = socket.handshake.auth.userId; socket.data.userName = socket.handshake.auth.userId; next() })
io.on('connection', s => { registerGameEvents(io, s, rm); s.on('disconnect', () => rm.handleDisconnect(s.id, io)) })

setTimeout(() => { console.error('FALLO: timeout de 90 s'); process.exit(1) }, 90000).unref()
http.listen(0, async () => {
    console.log('servidor de prueba escuchando')
    const port = (http.address() as { port: number }).port
    const url = `http://localhost:${port}`
    const a = ioc(url, { auth: { userId: 'ana' } })
    const b = ioc(url, { auth: { userId: 'bea' } })
    const intruder = ioc(url, { auth: { userId: 'intruso' } })
    let lastBotRoom = ''
    const wait = (sock: any, ev: string) => new Promise<any>(res => sock.once(ev, res))
    const fail = (msg: string): never => { console.error('FALLO:', msg); process.exit(1) }

    a.emit('CREATE_ROOM', { playerName: 'Ana' })
    const { roomId } = await wait(a, 'ROOM_CREATED')
    b.emit('JOIN_ROOM', { roomId, playerName: 'Bea' })
    await Promise.all([wait(a, 'SQUAD_SELECTION_STARTED'), wait(b, 'SQUAD_SELECTION_STARTED')])

    // El intruso no puede robar la plaza de Ana
    intruder.emit('RECONNECT', { roomId, playerId: 'player1' })
    await wait(intruder, 'RECONNECT_FAILED')
    console.log('✓ reconexión ajena rechazada')

    // Escuadra inválida rechazada
    a.emit('SELECT_SQUAD', { unitCardIds: ['ST01-U01', 'ST01-U01', 'ST01-U02'], cardIds: [] })
    const err = await wait(a, 'ACTION_ERROR')
    console.log('✓ escuadra inválida rechazada:', err.message)

    // Mazos legales construidos con las reglas oficiales
    const units = loadUnitCatalog(), tactics = loadTacticsCatalog()
    const deck = (squad: string[]) => eligibleCards(squad, units, tactics).slice(0, requiredDeckSize(squad, units, tactics)).map(c => c.id)
    const squadA = ['ST01-U01', 'PA01-U02', 'PA01-U03']
    const squadB = ['ST01-U04', 'DM01-U05', 'DM01-U05']
    const accepted = (sock: any) => new Promise<void>(res => {
        const onError = (e: any) => fail(`escuadra rechazada: ${e.message}`)
        sock.once('ACTION_ERROR', onError)
        sock.once('SQUAD_ACCEPTED', () => { sock.off('ACTION_ERROR', onError); res() })
    })
    a.emit('SELECT_SQUAD', { unitCardIds: squadA, cardIds: deck(squadA) })
    await accepted(a)
    const started = Promise.all([wait(a, 'GAME_STARTED'), wait(b, 'GAME_STARTED')])
    b.emit('SELECT_SQUAD', { unitCardIds: squadB, cardIds: deck(squadB) })
    await accepted(b)
    await started
    console.log('✓ partida creada (con dos copias Mass Produced)')

    let state: GameState | null = null
    let over = false
    for (const s of [a, b]) {
        s.on('GAME_STATE_UPDATE', (p: any) => { state = p.gameState })
        s.on('PHASE_TRANSITION', (p: any) => { state = p.gameState })
        s.on('GAME_OVER', (p: any) => { state = p.gameState; over = true })
        s.on('ACTION_ERROR', (p: any) => console.log('  error:', p.message))
    }
    a.emit('CONFIRM_SETUP'); b.emit('CONFIRM_SETUP')
    await wait(a, 'GAME_STATE_UPDATE')
    if (state!.phase !== 'phase1') fail('no empezó la fase 1')
    console.log('✓ fase 1 iniciada, primera unidad desplegada:', !!state!.units[state!.activeUnitId!].position)

    // Fuera de turno → error
    const other = state!.activePlayerId === 'player1' ? b : a
    other.emit('GAME_ACTION', { action: { type: 'ENERGIZE', unitId: state!.activeUnitId } })
    const ot = await wait(other, 'ACTION_ERROR')
    console.log('✓ acción fuera de turno rechazada:', ot.message)

    // Las acciones de los escenarios llegan al motor (antes la sala las rechazaba como "Acción no válida")
    const me = state!.activePlayerId === 'player1' ? a : b
    for (const action of [{ type: 'DROP_CRATE', unitId: state!.activeUnitId }, { type: 'PLACE_CHARGES', unitId: state!.activeUnitId, hexes: [] }]) {
        me.emit('GAME_ACTION', { action })
        const err = await wait(me, 'ACTION_ERROR')
        if (err.message === 'Acción no válida') fail(`${action.type} no llega al motor`)
    }
    console.log('✓ acciones de escenario (soltar caja, Fusion Charges) aceptadas por la sala')

    // Jugar: avanzar, energize, terminar
    let steps = 0
    while (!over && steps < 400) {
        const s: GameState = state!
        const sock = s.activePlayerId === 'player1' ? a : b
        const id = s.activeUnitId!
        let action
        if (s.pendingResponse) { (s.pendingResponse.forPlayerId === 'player1' ? a : b).emit('GAME_ACTION', { action: { type: 'PASS_RESPONSE' } }); await wait(a, 'GAME_STATE_UPDATE'); continue }
        if (!s.activation!.advanced) {
            const reach = [...reachableFor(s, id, { kind: 'advance' }).keys()]
            action = reach.length ? { type: 'ADVANCE', unitId: id, to: keyToHex(reach[0]) } : { type: 'ENERGIZE', unitId: id }
            if (!reach.length) s.activation!.advanced = true
        } else if (!s.hasUsedPrimaryAction) action = { type: 'ENERGIZE', unitId: id }
        else action = { type: 'END_ACTIVATION', unitId: id }
        const next = new Promise(res => { a.once('GAME_STATE_UPDATE', res); a.once('PHASE_TRANSITION', res); a.once('GAME_OVER', res) })
        sock.emit('GAME_ACTION', { action })
        await Promise.race([next, new Promise(r => setTimeout(r, 500))])
        steps++
    }
    if (!over) fail('la partida no terminó')
    console.log(`✓ partida terminada en ${steps} acciones. Ganador: ${state!.winner} (${state!.winReason})`)

    // ── Partida contra la máquina ──
    const h = ioc(url, { auth: { userId: 'humano' } })
    h.emit('PLAY_BOT', { playerName: 'Humano', squadSize: 3, level: 'experto' })
    lastBotRoom = (await wait(h, 'SQUAD_SELECTION_STARTED')).roomId
    const squadH = ['ST01-U01', 'ST01-U02', 'ST01-U03']
    h.emit('SELECT_SQUAD', { unitCardIds: squadH, cardIds: deck(squadH) })
    await wait(h, 'GAME_STARTED')
    let bs: GameState | null = null
    let botOver = false
    let replayId: string | null = null
    h.on('GAME_STATE_UPDATE', (p: any) => { bs = p.gameState })
    h.on('PHASE_TRANSITION', (p: any) => { bs = p.gameState })
    h.on('GAME_OVER', (p: any) => { bs = p.gameState; botOver = true; replayId = p.replayId })
    h.emit('CONFIRM_SETUP')
    await wait(h, 'GAME_STATE_UPDATE')

    // Un espectador entra con el código de la sala y recibe las actualizaciones
    const viewer = ioc(url, { auth: { userId: 'mirona' } })
    let viewerUpdates = 0
    viewer.on('GAME_STATE_UPDATE', () => viewerUpdates++)
    viewer.emit('SPECTATE', { roomId: lastBotRoom })
    const spec = await wait(viewer, 'SPECTATE_STARTED')
    if (!spec.gameState) fail('el espectador no recibió el estado')
    viewer.emit('GAME_ACTION', { action: { type: 'END_ACTIVATION', unitId: 'x' } })
    await wait(viewer, 'ACTION_ERROR')
    console.log('✓ espectador dentro (y sin poder actuar)')
    let botActions = 0
    let advised = false
    for (let i = 0; i < 3000 && !botOver; i++) {
        const s: GameState = bs!
        const mine = (s.pendingForcedMove?.forPlayerId ?? s.pendingResponse?.forPlayerId ?? (s.pendingFollowUp && !s.pendingAttack ? s.pendingFollowUp.playerId : null) ?? s.activePlayerId) === 'player1'
        if (!mine) { await new Promise(r => setTimeout(r, 5)); botActions++; continue }
        const id = s.activeUnitId!
        // Consejero: la primera vez que es nuestra activación, pide las mejores jugadas
        if (!advised && !s.pendingResponse && !s.pendingAttack && !s.pendingForcedMove && !s.hasUsedPrimaryAction) {
            const r: any = await new Promise(res => h.emit('SUGGEST_PLAYS', {}, res))
            if (r.error || !r.plays?.length || !r.plays[0].steps.length) fail(`el consejero no propuso jugadas: ${r.error ?? 'vacío'}`)
            console.log(`✓ consejero: ${r.plays.length} jugadas; la mejor: ${r.plays[0].steps.join(' → ')}`)
            advised = true
        }
        let action: object
        if (s.pendingFollowUp && !s.pendingAttack && !s.pendingResponse) action = { type: 'FOLLOW_UP', to: null, targetId: null }
        else if (s.pendingResponse) action = { type: 'PASS_RESPONSE' }
        else if (!s.activation!.advanced) {
            const reach = [...reachableFor(s, id, { kind: 'advance' }).keys()]
            action = reach.length ? { type: 'ADVANCE', unitId: id, to: keyToHex(reach[0]) } : { type: 'ENERGIZE', unitId: id }
        } else if (!s.hasUsedPrimaryAction) action = { type: 'ENERGIZE', unitId: id }
        else action = { type: 'END_ACTIVATION', unitId: id }
        const next = new Promise(res => { h.once('GAME_STATE_UPDATE', res); h.once('PHASE_TRANSITION', res); h.once('GAME_OVER', res); h.once('ACTION_ERROR', res) })
        h.emit('GAME_ACTION', { action })
        await next
    }
    if (!botOver) fail('la partida contra el bot no terminó')
    if (!advised) fail('no se probó el consejero')
    const botMoves = bs!.log.filter(l => l.playerId === 'player2').length
    if (botMoves === 0) fail('el bot no hizo nada')
    console.log(`✓ partida contra el bot terminada (${botMoves} entradas del bot en el registro). Ganador: ${bs!.winner}`)
    if (viewerUpdates === 0) fail('el espectador no recibió actualizaciones')

    // Repetición: se reconstruye en el servidor y acaba igual que la partida
    if (!replayId) fail('GAME_OVER sin repetición')
    const opened: any = await new Promise(res => h.emit('REPLAY_OPEN', { id: replayId }, res))
    if (!opened || opened.frames < 2) fail('la repetición no se abrió')
    const lastFrame: GameState = await new Promise(res => h.emit('REPLAY_FRAME', { id: replayId, index: opened.frames - 1 }, res))
    if (lastFrame.winner !== bs!.winner || lastFrame.players.player1.vp !== bs!.players.player1.vp) fail('la repetición no acaba como la partida')
    const list: any[] = await new Promise(res => h.emit('REPLAY_LIST', {}, res))
    if (!list.some(r => r.id === replayId)) fail('la repetición no aparece en la lista del jugador')
    console.log(`✓ repetición de ${opened.frames} pasos idéntica al final de la partida`)

    // Revancha contra la máquina: vuelve a la selección de escuadra
    h.emit('REMATCH')
    const again = await wait(h, 'SQUAD_SELECTION_STARTED')
    if (!again.vsBot) fail('la revancha no es contra la máquina')
    console.log('✓ revancha')

    // ── Modo mesa (registro de partidas físicas): un solo cliente lleva los dos bandos,
    // dice las cartas que roba cada uno y mete los dados a mano; al acabar se guarda ──
    const table = ioc(url, { auth: { userId: 'mesera' } })
    table.emit('CREATE_MESA', { playerName: 'Yo', rivalName: 'Pepe', squadSize: 3 })
    const ms = await wait(table, 'SQUAD_SELECTION_STARTED')
    if (!ms.mesa) fail('la sala de mesa no se marcó como tal')
    const squadR = ['ST01-U04', 'ST01-U05', 'ST01-U06']
    table.emit('MESA_RIVAL', { unitCardIds: squadR, cardIds: [], first: 'player2' })
    const noDeck = await wait(table, 'ACTION_ERROR')
    if (!/Mazo del rival/.test(noDeck.message)) fail(`el modo mesa aceptó al rival sin mazo: ${noDeck.message}`)
    table.emit('MESA_RIVAL', { unitCardIds: squadR, cardIds: deck(squadR), first: 'player2' })
    await wait(table, 'MESA_RIVAL_ACCEPTED')
    table.emit('SELECT_SQUAD', { unitCardIds: squadH, cardIds: deck(squadH) })
    const mStart = await wait(table, 'GAME_STARTED')
    const mg: GameState = mStart.gameState
    if (!mg.mesa || mg.players.player2.tactics.toPick !== 3 || mg.players.player1.tactics.toPick !== 3) fail('en la mesa los dos bandos deberían elegir 3 cartas robadas')
    table.emit('CONFIRM_SETUP')
    let ts: GameState = (await wait(table, 'GAME_STATE_UPDATE')).gameState
    let mesaOver = false, diceAsked = 0, undone = false, rivalAdvice = false, sides = new Set<string>(), mesaReplay: string | null = null
    table.on('GAME_OVER', (p: any) => { ts = p.gameState; mesaOver = true; mesaReplay = p.replayId })
    const send = (ev: string, payload: object) => new Promise<any>(res => {
        const done = (p: any) => { table.off('GAME_STATE_UPDATE', done); table.off('PHASE_TRANSITION', done); table.off('GAME_OVER', done); table.off('ACTION_ERROR', done); res(p) }
        table.on('GAME_STATE_UPDATE', done); table.on('PHASE_TRANSITION', done); table.on('GAME_OVER', done); table.on('ACTION_ERROR', done)
        table.emit(ev, payload)
    })
    // Cartas robadas del rival
    const drew: any = await send('GAME_ACTION', { action: { type: 'MESA_DRAW', cardIds: ts.players.player2.tactics.deck.slice(0, 3).map(c => c.id), player: 'player2' } })
    if (drew.gameState?.players.player2.tactics.hand.length !== 3) fail(`no se apuntaron las cartas robadas del rival: ${drew.message}`)
    ts = drew.gameState
    let seedM = 5
    const randM = () => { seedM = (seedM * 1103515245 + 12345) & 0x7fffffff; return seedM / 0x7fffffff }
    for (let i = 0; i < 4000 && !mesaOver; i++) {
        let r: any
        if (ts.pendingDice) {
            diceAsked++
            r = await send('GAME_ACTION', { action: { type: 'SUBMIT_DICE', values: Array.from({ length: ts.pendingDice.count }, () => 1 + Math.floor(randM() * 10)) } })
        } else {
            const p = actingPlayer(ts)
            sides.add(p)
            if (!rivalAdvice && p === 'player2' && ts.activePlayerId === 'player2' && !ts.pendingResponse && !ts.pendingForcedMove && !ts.pendingAttack && !ts.hasUsedPrimaryAction) {
                const adv: any = await new Promise(res => table.emit('SUGGEST_PLAYS', {}, res))
                if (adv.error || !adv.plays.length) fail(`el consejero no analizó al rival: ${adv.error}`)
                rivalAdvice = true
            }
            r = await send('GAME_ACTION', { action: chooseBotAction(ts, p, randM, 'normal') })
            if (!undone && r?.gameState && ts.activePlayerId === 'player1' && r.gameState.log.length > ts.log.length) {
                const back = await send('MESA_UNDO', {})
                if (JSON.stringify(back.gameState.units) !== JSON.stringify(ts.units)) fail('Deshacer no devolvió el estado anterior')
                undone = true
                r = back
            }
        }
        if (r?.gameState) ts = r.gameState
    }
    if (!mesaOver) fail('la partida en modo mesa no terminó')
    if (!diceAsked) fail('el modo mesa no pidió dados')
    if (sides.size < 2) fail('el modo mesa no dejó actuar por los dos bandos')
    if (!undone || !rivalAdvice) fail('no se probaron Deshacer o el consejero del rival')
    // Guardada como partida física y la repetición (con los dados de la mesa y sin lo deshecho) llega al mismo final
    if (!mesaReplay) fail('la partida física no se guardó')
    const mOpen: any = await new Promise(res => table.emit('REPLAY_OPEN', { id: mesaReplay }, res))
    if (!mOpen?.summary.physical) fail('la repetición no está marcada como partida física')
    const mLast: GameState = await new Promise(res => table.emit('REPLAY_FRAME', { id: mesaReplay, index: mOpen.frames - 1 }, res))
    if (JSON.stringify(mLast.units) !== JSON.stringify(ts.units) || mLast.winner !== ts.winner) fail('la repetición de la partida física no reproduce el final')
    console.log(`✓ registro de partida física: dados a mano (${diceAsked} tiradas), robos de los dos bandos, Deshacer, consejero para el rival y repetición exacta (${mOpen.frames} pasos). Ganador: ${ts.winner}`)
    table.disconnect()
    viewer.disconnect()

    // ── Sandbox de pruebas: un cliente lleva los dos bandos y edita la partida ──
    const lab = ioc(url, { auth: { userId: 'laboratorio' } })
    const labSend = (ev: string, payload: object) => new Promise<any>(res => {
        const done = (p: any) => { lab.off('GAME_STATE_UPDATE', done); lab.off('ACTION_ERROR', done); lab.off('PHASE_TRANSITION', done); res(p) }
        lab.on('GAME_STATE_UPDATE', done); lab.on('ACTION_ERROR', done); lab.on('PHASE_TRANSITION', done)
        lab.emit(ev, payload)
    })
    lab.emit('CREATE_SANDBOX', { p1: ['ST01-U01'], p2: [] })
    if (!(await wait(lab, 'ACTION_ERROR')).message) fail('el sandbox aceptó un bando vacío')
    lab.emit('CREATE_SANDBOX', { p1: ['ST01-U01', 'ST01-U01'], p2: ['ST01-U04'] })
    let sb: GameState = (await wait(lab, 'GAME_STARTED')).gameState
    if (!sb.sandbox || sb.phase !== 'phase1') fail('el sandbox no empezó jugando')
    // La unidad activa ataca a un enemigo colocado al lado, con los dados forzados a crítico
    const actor = sb.units[sb.activeUnitId!]
    const enemy = Object.values(sb.units).find(u => u.playerId !== actor.playerId)!
    const next = getNeighbors(actor.position!).map(hexKey).find(k => sb.board[k] && !sb.board[k].occupiedBy && !sb.board[k].garrisonToken && sb.board[k].terrain !== 'impassable' && Math.abs(sb.board[k].elevation - sb.board[hexKey(actor.position!)].elevation) === 0)!
    sb = (await labSend('SANDBOX_EDIT', { edit: { op: 'move_unit', unitId: enemy.id, to: keyToHex(next) } })).gameState ?? fail('no se pudo colocar al enemigo')
    sb = (await labSend('SANDBOX_EDIT', { edit: { op: 'set_dice', dice: [10, 10, 10, 10, 10, 10, 10, 10] } })).gameState
    const saber = actor.weapons.findIndex(w => w.range === 1)
    const hit: any = await labSend('GAME_ACTION', { action: { type: 'ATTACK', unitId: actor.id, weaponIndex: saber, targetId: enemy.id } })
    if (!hit.gameState) fail(`el ataque del sandbox falló: ${hit.message}`)
    sb = hit.gameState
    while (sb.pendingResponse) sb = (await labSend('GAME_ACTION', { action: { type: 'PASS_RESPONSE' } })).gameState
    if (sb.lastAttack?.rolls.some((r: number) => r !== 10)) fail('no se usaron los dados forzados')
    if (sb.units[enemy.id].currentHp === enemy.currentHp && sb.units[enemy.id].position) fail('el ataque con dados forzados no hizo daño')
    // Editar HP, deshacer, guardar y cargar el escenario
    const before = sb.units[enemy.id].currentHp
    sb = (await labSend('SANDBOX_EDIT', { edit: { op: 'set_unit', unitId: enemy.id, hp: 1 } })).gameState
    if (sb.units[enemy.id].position && sb.units[enemy.id].currentHp !== 1) fail('no se editó el HP')
    sb = (await labSend('MESA_UNDO', {})).gameState
    if (sb.units[enemy.id].currentHp !== before) fail('Deshacer no devolvió el HP')
    const scenario: any = await new Promise(res => lab.emit('SANDBOX_EXPORT', {}, res))
    if (scenario?.version !== 1) fail('no se exportó el escenario')
    sb = (await labSend('SANDBOX_EDIT', { edit: { op: 'set_vp', playerId: 'player1', vp: 77 } })).gameState
    sb = (await labSend('SANDBOX_IMPORT', { scenario })).gameState
    if (sb.players.player1.vp === 77) fail('no se cargó el escenario')
    // Dados a mano: la acción espera los dados
    sb = (await labSend('SANDBOX_EDIT', { edit: { op: 'reset_activation' } })).gameState
    sb = (await labSend('SANDBOX_EDIT', { edit: { op: 'set_dice', dice: [], manualDice: true } })).gameState
    const target = Object.values(sb.units).find(u => u.playerId !== sb.activePlayerId && u.position)
    const attacker = sb.units[sb.activeUnitId!]
    const w = target ? attacker.weapons.findIndex(x => x.range >= 1) : -1
    if (target && attacker.position) {
        const asked: any = await labSend('GAME_ACTION', { action: { type: 'ATTACK', unitId: attacker.id, weaponIndex: w, targetId: target.id } })
        if (asked.gameState && !asked.gameState.pendingDice && !asked.gameState.pendingResponse) fail('el sandbox con dados a mano no pidió dados')
    }
    // Un jugador que no está en un sandbox no puede editar
    h.emit('SANDBOX_EDIT', { edit: { op: 'set_vp', playerId: 'player1', vp: 99 } })
    if (!(await wait(h, 'ACTION_ERROR')).message.includes('sandbox')) fail('se aceptó una edición fuera del sandbox')
    console.log('✓ sandbox: partida al instante, edición, dados forzados y a mano, Deshacer, guardar y cargar escenario')
    lab.disconnect()

    // ── Reloj de turno: un jugador que no hace nada pasa solo y, a la tercera, pierde ──
    const idle = ioc(url, { auth: { userId: 'dormido' } })
    idle.emit('PLAY_BOT', { playerName: 'Dormido', squadSize: 3 })
    await wait(idle, 'SQUAD_SELECTION_STARTED')
    idle.emit('SELECT_SQUAD', { unitCardIds: squadH, cardIds: deck(squadH) })
    await wait(idle, 'GAME_STARTED')
    let sawTimeout = false
    idle.on('GAME_STATE_UPDATE', (p: any) => { if (p.gameState.log.some((l: any) => l.message.includes('Tiempo agotado'))) sawTimeout = true })
    const idleOver = new Promise<any>(res => idle.once('GAME_OVER', res))
    idle.emit('CONFIRM_SETUP')
    const first = await wait(idle, 'GAME_STATE_UPDATE')
    if (!first.gameState.turnClock && first.gameState.activePlayerId === 'player1') fail('no llegó el reloj de turno')
    const end = await idleOver
    if (!sawTimeout) fail('no se pasó el turno automáticamente')
    if (end.winner !== 'player2' || !String(end.reason).includes('agotar el tiempo')) fail(`fin inesperado: ${end.reason}`)
    console.log(`✓ reloj de turno: pase automático y derrota tras 3 tiempos agotados (${end.reason})`)
    process.exit(0)
})
