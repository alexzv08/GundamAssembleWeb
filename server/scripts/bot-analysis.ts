/**
 * bot-analysis.ts — analiza las decisiones del bot (npm run analisis-bot).
 *
 *   npm run analisis-bot -- [--games 200] [--a experto] [--b dificil] [--seed 1] [--out <dir>]
 *
 * Juega partidas entre dos niveles de bot y apunta, en cada decisión de cada
 * activación, lo que eligió y las mejores alternativas según el planificador (con su
 * valor desglosado), lo que esperaba (daño hecho y recibido) y lo que pasó de verdad.
 * Con eso calcula su perfil de juego (qué hace, de dónde saca los VP) y marca posibles
 * errores con ejemplos para revisarlos.
 *
 * Escribe en <out>:
 *   games.jsonl.gz      cada partida completa (estado inicial + acciones + dados), para repetirla
 *   decisions.jsonl.gz  cada decisión con sus alternativas y resultados
 *   summary.json        métricas, perfiles y ejemplos de posibles errores
 */
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import type { GameAction, GameState, PlayerId } from '../src/types'
import { createServerGame } from '../src/game/createServerGame'
import { startGame } from '../src/game/activation'
import { chooseBotAction, botFallback, randomSquad, randomDeck, type BotLevel } from '../src/game/bot'
import { actingPlayer, followUpReady, otherPlayer } from '../src/game/queries'
import { planActivation, type Plan } from '../src/game/planner'
import { previewAttack } from '../src/game/combat'
import { startRecording, recordedAction, REPLAY_OPTS } from '../src/game/replay'
import { hexKey, gridDistance, keyToHex } from '../src/game/hexGrid'
import { getUnitRound } from '../src/game/timeline'

const args = process.argv.slice(2)
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d }
const GAMES = Number(arg('games', '200'))
const LEVEL_A = arg('a', 'experto') as BotLevel, LEVEL_B = arg('b', 'dificil') as BotLevel
let seed = Number(arg('seed', '1'))
const OUT = path.resolve(arg('out', path.join(__dirname, '../data/runtime/analisis')))
const rand = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const d10 = () => Math.floor(rand() * 10) + 1

// JSON con las claves ordenadas, para comparar acciones
const canon = (x: unknown): string => JSON.stringify(x, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)
const r1 = (n: number) => Math.round(n * 10) / 10
const plansSummary = (ps: Plan[]) => ps.slice(0, 3).map(p => ({ steps: p.steps.map(a => a.type), score: r1(p.score), tl: p.tl, incoming: r1(p.incoming), end: p.end, parts: p.parts.map(x => `${x.value > 0 ? '+' : ''}${r1(x.value)} ${x.label}`) }))

// ─── Métricas por nivel ───────────────────────────────────────────────────────
interface Tally {
    games: number; wins: number; vp: number
    vpFrom: { kills: number; garrisons: number; objectives: number }
    activations: number; tlSpent: number
    primary: Record<string, number>              // primera acción principal de cada activación
    advanceDist: number; advances: number
    endNearObjective: number; endExposed: number
    attacks: number; expDamage: number; realDamage: number; kills: number
    killChanceSum: number
    predictedIncoming: number; realIncoming: number; incomingSamples: number
    deaths: number; deathsUnexpected: number; deathsKnown: number
    cardsPlayed: Record<string, number>; responsesPlayed: number; cardsLeftAtEnd: number
    abilities: Record<string, number>
    decisions: number; offPlanner: number; regretSum: number; regretCount: number; bigRegret: number
    objectiveLost: number
}
const tally = (): Tally => ({
    games: 0, wins: 0, vp: 0, vpFrom: { kills: 0, garrisons: 0, objectives: 0 }, activations: 0, tlSpent: 0, primary: {},
    advanceDist: 0, advances: 0, endNearObjective: 0, endExposed: 0, attacks: 0, expDamage: 0, realDamage: 0, kills: 0, killChanceSum: 0,
    predictedIncoming: 0, realIncoming: 0, incomingSamples: 0, deaths: 0, deathsUnexpected: 0, deathsKnown: 0,
    cardsPlayed: {}, responsesPlayed: 0, cardsLeftAtEnd: 0, abilities: {}, decisions: 0, offPlanner: 0, regretSum: 0, regretCount: 0, bigRegret: 0, objectiveLost: 0,
})
const byLevel: Record<string, Tally> = {}
const T = (lv: string) => (byLevel[lv] ??= tally())
const inc = (o: Record<string, number>, k: string, n = 1) => { o[k] = (o[k] ?? 0) + n }

// Ejemplos de posibles errores, para revisarlos a mano
interface Example { kind: string; level: string; game: number; step: number; round: number | null; unit: string; text: string; chosen?: unknown; best?: unknown }
const examples: Record<string, Example[]> = {}
const flag = (e: Example) => { const l = (examples[e.kind] ??= []); if (l.length < 25) l.push(e) }
const flagCount: Record<string, Record<string, number>> = {}
const deathCauses: Record<string, Record<string, number>> = {}
const unusedCommands: Record<string, Record<string, number>> = {}
const countFlag = (kind: string, lv: string) => { inc((flagCount[kind] ??= {}), lv) }

fs.mkdirSync(OUT, { recursive: true })
const gamesOut = zlib.createGzip(); gamesOut.pipe(fs.createWriteStream(path.join(OUT, 'games.jsonl.gz')))
const decOut = zlib.createGzip(); decOut.pipe(fs.createWriteStream(path.join(OUT, 'decisions.jsonl.gz')))

const t0 = Date.now()
for (let g = 0; g < GAMES; g++) {
    const sq1 = randomSquad(3, rand), sq2 = randomSquad(3, rand)
    const aSide: PlayerId = g % 2 === 0 ? 'player1' : 'player2'
    const level: Record<PlayerId, BotLevel> = aSide === 'player1' ? { player1: LEVEL_A, player2: LEVEL_B } : { player1: LEVEL_B, player2: LEVEL_A }
    // Mismo nivel en los dos bandos: se distinguen por bando
    const label = (p: PlayerId) => LEVEL_A === LEVEL_B ? `${level[p]} (${p === aSide ? 'A' : 'B'})` : level[p]
    let s: GameState = startGame(createServerGame('P1', 'P2', sq1, sq2, randomDeck(sq1, rand), randomDeck(sq2, rand), { rng: d10, random: rand, mapId: 'DemoMap' }))
    const rec = startRecording(s)

    // Activación en curso y lo que esperaba al terminarla, por unidad
    let actUnit: string | null = null, actStart: { round: number | null; pos: string | null; nearObj: string[] } | null = null
    let lastPlan: Plan | null = null
    const waiting = new Map<string, { hp: number; predicted: number; step: number; round: number | null; level: string; plan: unknown; enemiesOnBoard: Set<string>; hits: { attacker: string; damage: number }[] }>()
    let pendingAttack: { attacker: string; exp: number; kill: number; level: string; step: number } | null = null
    let lastAttackSig = ''
    const watchObj: { key: string; player: PlayerId; until: number; step: number; unit: string; level: string }[] = []

    let n = 0
    for (; n < 3000 && s.phase !== 'finished'; n++) {
        const p = actingPlayer(s)
        const decisionPoint = !!s.activeUnitId && !s.pendingResponse && !s.pendingForcedMove && !s.pendingAttack && !followUpReady(s) && p === s.activePlayerId
        const action: GameAction = chooseBotAction(s, p, rand, level[p])
        const lv = label(p)

        // Empieza una activación nueva: cerrar la anterior y comprobar lo que esperaba la unidad que vuelve a activar
        if (s.activeUnitId && s.activeUnitId !== actUnit) {
            if (actUnit) closeActivation(actUnit)
            actUnit = s.activeUnitId
            const u = s.units[actUnit]
            const w = waiting.get(actUnit)
            if (w && u.position) {
                const taken = Math.max(0, w.hp - u.currentHp)
                const t = T(w.level); t.predictedIncoming += w.predicted; t.realIncoming += taken; t.incomingSamples++
            }
            waiting.delete(actUnit)
            actStart = { round: getUnitRound(s.timeline, actUnit), pos: u.position ? hexKey(u.position) : null, nearObj: u.position ? objectivesNear(s, hexKey(u.position), u.playerId) : [] }
            T(lv).activations++
            lastPlan = null
        }

        let plans: Plan[] = []
        if (decisionPoint) {
            plans = planActivation(s, p)
            const t = T(lv); t.decisions++
            const chosenIdx = plans.findIndex(pl => canon(pl.steps[0]) === canon(action))
            const best = plans[0]
            let regret: number | null = null
            if (chosenIdx < 0) t.offPlanner++   // cartas, habilidades, RWS…: fuera de lo que planifica
            else {
                regret = best ? best.score - plans[chosenIdx].score : 0
                t.regretSum += regret; t.regretCount++
                if (regret > 2) {
                    t.bigRegret++
                    countFlag('mala_eleccion', lv)
                    flag({ kind: 'mala_eleccion', level: lv, game: g, step: n, round: s.timeline.currentRound, unit: s.units[s.activeUnitId!].name, text: `Eligió una jugada ${r1(regret)} VP peor que la mejor según el planificador`, chosen: plansSummary([plans[chosenIdx]])[0], best: plansSummary([best])[0] })
                }
                lastPlan = plans[chosenIdx]
            }
            // Primera acción principal de la activación
            if (!s.hasUsedPrimaryAction && ['ATTACK', 'ATTACK_GARRISON', 'ATTACK_RWS', 'DASH', 'ENERGIZE', 'RESCUE'].includes(action.type)) {
                inc(t.primary, action.type === 'ATTACK_GARRISON' || action.type === 'ATTACK_RWS' ? 'ATTACK (Garrison/RWS)' : action.type)
                // Energize o Dash habiendo un ataque que el planificador valoraba más
                if ((action.type === 'ENERGIZE' || action.type === 'DASH') && best && best.steps.some(a => a.type === 'ATTACK') && best.score - (plans[chosenIdx]?.score ?? best.score) > 1) {
                    countFlag('no_ataca', lv)
                    flag({ kind: 'no_ataca', level: lv, game: g, step: n, round: s.timeline.currentRound, unit: s.units[s.activeUnitId!].name, text: `Hizo ${action.type} pudiendo atacar`, chosen: chosenIdx >= 0 ? plansSummary([plans[chosenIdx]])[0] : action.type, best: plansSummary([best])[0] })
                }
            }
            decOut.write(JSON.stringify({ game: g, step: n, level: lv, round: s.timeline.currentRound, phase: s.phase, unit: s.units[s.activeUnitId!].cardId, hp: s.units[s.activeUnitId!].currentHp, action, chosenIdx, regret: regret === null ? null : r1(regret), plans: plansSummary(plans) }) + '\n')
        }

        // Habilidades Command que podía usar y no usó en toda la activación
        if (action.type === 'END_ACTIVATION' && s.activation) {
            const u = s.units[action.unitId]
            u?.abilities.forEach((a, i) => {
                if (a.type === 'CMD' && a.abilityData && !s.activation!.usedCommands.includes(i) && u.energy >= (a.energyCost ?? 0)) inc((unusedCommands[lv] ??= {}), a.name)
            })
        }
        // Daño esperado del ataque (para compararlo con el real)
        if (action.type === 'ATTACK' && s.activeUnitId) {
            const u = s.units[action.unitId], w = u?.weapons[action.weaponIndex], tg = s.units[action.targetId]
            const pv = u && w && tg?.position ? previewAttack(s, u.id, w, hexKey(tg.position)) : null
            if (pv) pendingAttack = { attacker: u.id, exp: pv.expectedDamage, kill: pv.killChance, level: lv, step: n }
        }
        if (action.type === 'PLAY_CARD' || action.type === 'PLAY_RESPONSE') {
            const card = s.players[p].tactics.hand.find(c => c.id === action.cardId)
            if (card) { inc(T(lv).cardsPlayed, card.name); if (action.type === 'PLAY_RESPONSE') T(lv).responsesPlayed++ }
        }
        if (action.type === 'USE_ABILITY' || action.type === 'USE_RESPONSE_ABILITY') {
            const ab = s.units[action.unitId]?.abilities[action.abilityIndex]
            if (ab) inc(T(lv).abilities, ab.name)
        }
        if (action.type === 'ADVANCE' && s.activeUnitId && s.units[s.activeUnitId].position) {
            T(lv).advanceDist += gridDistance(s.units[s.activeUnitId].position!, action.to); T(lv).advances++
        }

        const before = s
        let r = recordedAction(rec, s, action, p, d10, REPLAY_OPTS)
        if (!r.success) r = recordedAction(rec, s, botFallback(s), p, d10, REPLAY_OPTS)
        if (!r.success) break
        s = r.state!

        // Resultado real del ataque
        const sig = s.lastAttack ? canon(s.lastAttack) : ''
        if (sig && sig !== lastAttackSig) {
            lastAttackSig = sig
            const la = s.lastAttack!
            if (pendingAttack && la.attackerId === pendingAttack.attacker) {
                const t = T(pendingAttack.level)
                const dmg = la.targets.reduce((a, x) => a + x.damage, 0)
                t.attacks++; t.expDamage += pendingAttack.exp; t.realDamage += dmg; t.killChanceSum += pendingAttack.kill
                t.kills += la.targets.filter(x => x.kind === 'unit' && x.defeated).length
            }
            pendingAttack = null
            for (const x of la.targets) { const w = waiting.get(x.id); if (w && x.damage > 0) w.hits.push({ attacker: la.attackerId, damage: x.damage }) }
        }

        // Origen de los VP
        for (const pl of ['player1', 'player2'] as PlayerId[]) {
            const dv = s.players[pl].vp - before.players[pl].vp
            if (!dv) continue
            const killed = Object.values(before.units).filter(u => u.playerId !== pl && u.position && !s.units[u.id].position).reduce((a, u) => a + u.vp, 0)
            const garr = 2 * ((s.players[pl].garrisonsRescued - before.players[pl].garrisonsRescued) + ((s.players[pl].garrisonsDefeated ?? 0) - (before.players[pl].garrisonsDefeated ?? 0)))
            const k = Math.min(dv, killed), gg = Math.min(dv - k, Math.max(0, garr))
            const t = T(label(pl)); t.vpFrom.kills += k; t.vpFrom.garrisons += gg; t.vpFrom.objectives += dv - k - gg
        }

        // Unidades derrotadas que esperaban a volver a activar: ¿lo veía venir?
        for (const [id, w] of waiting) {
            if (s.units[id].position) continue
            const t = T(w.level); t.deaths++
            t.predictedIncoming += w.predicted; t.realIncoming += w.hp; t.incomingSamples++
            if (w.predicted >= w.hp) { t.deathsKnown++; countFlag('se_expuso_sabiendo', w.level); flag({ kind: 'se_expuso_sabiendo', level: w.level, game: g, step: w.step, round: w.round, unit: s.units[id].name, text: `Terminó donde esperaba ≈${r1(w.predicted)} de daño con ${w.hp} HP, y cayó`, chosen: w.plan }) }
            else if (w.predicted < w.hp * 0.5) {
                t.deathsUnexpected++; countFlag('muerte_inesperada', w.level)
                // ¿Por qué no lo vio venir?
                const fromHits = w.hits.reduce((a, h) => a + h.damage, 0)
                const reserve = w.hits.filter(h => s.units[h.attacker] && !w.enemiesOnBoard.has(h.attacker))
                const cause = fromHits < w.hp ? 'daño que no viene de un ataque (carta, habilidad, choque al empujar, RWS)'
                    : reserve.length ? `le atacó ${reserve.map(h => s.units[h.attacker].name).join(' y ')}, que estaba en la reserva al calcularlo`
                        : w.hits.length > 1 ? `varios ataques (${w.hits.map(h => `${s.units[h.attacker]?.name ?? h.attacker} ${h.damage}`).join(', ')})`
                            : `un ataque más fuerte de lo previsto (${w.hits.map(h => `${s.units[h.attacker]?.name ?? h.attacker} ${h.damage}`).join(', ')})`
                inc((deathCauses[w.level] ??= {}), cause.startsWith('le atacó') ? 'desde la reserva' : cause.startsWith('daño que') ? 'sin ataque' : cause.startsWith('varios') ? 'varios ataques' : 'ataque más fuerte')
                flag({ kind: 'muerte_inesperada', level: w.level, game: g, step: w.step, round: w.round, unit: s.units[id].name, text: `Esperaba ≈${r1(w.predicted)} de daño con ${w.hp} HP y cayó: ${cause}`, chosen: w.plan })
            }
            waiting.delete(id)
        }

        // Objetivos propios que se abandonaron y se perdieron enseguida
        for (const wo of [...watchObj]) {
            const ctrl = s.board[wo.key].objectiveToken?.controlledBy
            if (ctrl !== wo.player) {
                T(wo.level).objectiveLost++; countFlag('objetivo_abandonado', wo.level)
                flag({ kind: 'objetivo_abandonado', level: wo.level, game: g, step: wo.step, round: null, unit: wo.unit, text: `Se fue del Objetivo ${s.board[wo.key].objectiveToken?.id} y el rival lo ${ctrl ? 'capturó' : 'neutralizó'} antes de que volviera a activar` })
                watchObj.splice(watchObj.indexOf(wo), 1)
            } else if (n >= wo.until) watchObj.splice(watchObj.indexOf(wo), 1)
        }
        if (s.activeUnitId !== actUnit && actUnit && !s.activeUnitId) { closeActivation(actUnit); actUnit = null }
    }
    if (actUnit) closeActivation(actUnit)

    // Fin de la partida
    for (const pl of ['player1', 'player2'] as PlayerId[]) {
        const t = T(label(pl)); t.games++; t.vp += s.players[pl].vp
        if (s.winner === pl) t.wins++
        t.cardsLeftAtEnd += s.players[pl].tactics.hand.length
    }
    gamesOut.write(JSON.stringify({ game: g, levels: level, aSide, winner: s.winner, vp: { player1: s.players.player1.vp, player2: s.players.player2.vp }, squads: { player1: sq1, player2: sq2 }, replay: rec }) + '\n')
    if ((g + 1) % 20 === 0) console.log(`${g + 1}/${GAMES} partidas · ${((Date.now() - t0) / 1000 / (g + 1)).toFixed(1)} s/partida`)

    function closeActivation(unitId: string) {
        const u = s.units[unitId]
        const lv = label(u.playerId)
        const t = T(lv)
        const endRound = getUnitRound(s.timeline, unitId)
        if (actStart?.round != null && endRound != null) t.tlSpent += endRound - actStart.round
        if (!u.position) return
        const key = hexKey(u.position)
        if (objectivesNear(s, key, null).length) t.endNearObjective++
        const predicted = lastPlan?.incoming ?? 0
        if (predicted >= u.currentHp * 0.5) t.endExposed++
        waiting.set(unitId, { hp: u.currentHp, predicted, step: n, round: actStart?.round ?? null, level: lv, plan: lastPlan ? plansSummary([lastPlan])[0] : null, enemiesOnBoard: new Set(Object.values(s.units).filter(e => e.playerId !== u.playerId && e.position).map(e => e.id)), hits: [] })
        // Objetivos propios de los que se ha ido
        for (const ok of actStart?.nearObj ?? []) {
            if (gridDistance(keyToHex(ok), u.position) > 1 && s.board[ok].objectiveToken?.controlledBy === u.playerId) watchObj.push({ key: ok, player: u.playerId, until: n + 12, step: n, unit: u.name, level: lv })
        }
    }
}
gamesOut.end(); decOut.end()

function objectivesNear(s: GameState, key: string, owner: PlayerId | null): string[] {
    const c = keyToHex(key)
    return Object.entries(s.board).filter(([, h]) => h.objectiveToken && gridDistance(h.coord, c) <= 1 && (owner === null || h.objectiveToken.controlledBy === owner)).map(([k]) => k)
}

// ─── Resumen ─────────────────────────────────────────────────────────────────
const profile = Object.fromEntries(Object.entries(byLevel).map(([lv, t]) => {
    const pct = (a: number, b: number) => b ? r1(100 * a / b) : 0
    const per = (a: number, b: number) => b ? r1(a / b) : 0
    const prim = Object.values(t.primary).reduce((a, b) => a + b, 0)
    return [lv, {
        partidas: t.games, victorias: pct(t.wins, t.games), vpMedia: per(t.vp, t.games),
        origenVp: { derribos: per(t.vpFrom.kills, t.games), garrisons: per(t.vpFrom.garrisons, t.games), objetivos: per(t.vpFrom.objectives, t.games) },
        activacionesPorPartida: per(t.activations, t.games), tlPorActivacion: per(t.tlSpent, t.activations),
        accionPrincipal: Object.fromEntries(Object.entries(t.primary).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, pct(v, prim)])),
        avanceMedio: per(t.advanceDist, t.advances),
        terminaJuntoAObjetivo: pct(t.endNearObjective, t.activations), terminaExpuesta: pct(t.endExposed, t.activations),
        ataques: t.attacks, danoEsperadoPorAtaque: per(t.expDamage, t.attacks), danoRealPorAtaque: per(t.realDamage, t.attacks),
        derribosPorPartida: per(t.kills, t.games), derribosEsperados: per(t.killChanceSum, t.games),
        danoRecibidoPrevisto: per(t.predictedIncoming, t.incomingSamples), danoRecibidoReal: per(t.realIncoming, t.incomingSamples),
        unidadesPerdidasPorPartida: per(t.deaths, t.games), muertesInesperadas: t.deathsUnexpected, muertesSabiendo: t.deathsKnown,
        cartasJugadasPorPartida: per(Object.values(t.cardsPlayed).reduce((a, b) => a + b, 0), t.games), responsesPorPartida: per(t.responsesPlayed, t.games),
        cartasSinUsarAlFinal: per(t.cardsLeftAtEnd, t.games),
        cartasMasJugadas: Object.entries(t.cardsPlayed).sort((a, b) => b[1] - a[1]).slice(0, 10),
        habilidades: Object.entries(t.abilities).sort((a, b) => b[1] - a[1]),
        decisiones: t.decisions, fueraDelPlanificador: pct(t.offPlanner, t.decisions),
        perdidaMediaSegunPlanificador: per(t.regretSum, t.regretCount), eleccionesMuyPeores: t.bigRegret,
        objetivosAbandonadosYPerdidos: t.objectiveLost,
    }]
}))
const summary = { generated: new Date().toISOString(), games: GAMES, levels: [LEVEL_A, LEVEL_B], seconds: Math.round((Date.now() - t0) / 1000), profile, flags: flagCount, deathCauses, unusedCommands, examples }
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1))
console.log(JSON.stringify(profile, null, 1))
console.log('Posibles errores:', JSON.stringify(flagCount))
console.log('Causas de muertes inesperadas:', JSON.stringify(deathCauses))
console.log('Command sin usar:', JSON.stringify(unusedCommands))
console.log(`Guardado en ${OUT}`)
void otherPlayer
