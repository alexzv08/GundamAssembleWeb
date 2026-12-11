// Táctico del bot (niveles difícil y experto): decide lo que el planificador no ve —
// habilidades Command, cartas de Tactics, Response, Push/Pull, movimientos pendientes y
// ataques adicionales de otras unidades — simulando cada opción con el motor real.
//
//  • evaluate(s, p): valor del estado para el jugador p en "VP equivalentes" (VP, daño
//    según el valor de cada unidad, estados, Upgrades, Energy, Objetivos y cajas según las
//    fases que quedan, Timeline, cartas en mano, fichas en el tablero).
//  • simulate(): aplica la acción con processAction sobre una copia ligera (sin registro)
//    y deja que el resto se resuelva solo (los dos pasan las ventanas que se abran), con
//    dados de una semilla fija. Las opciones con dados se promedian con varias semillas,
//    las mismas para todas las opciones (así se comparan en igualdad de condiciones).
//  • Un Command o una carta se juega si lo que gana ya (evaluate) más lo que mejora el
//    resto de la activación (planActivation) supera su coste (la carta gastada).
// No usa información oculta: la mano del rival solo cuenta por su número de cartas.
import type { GameState, GameAction, PlayerId, Unit, HexCoord, PendingResponse } from '../types'
import type { TacticsCard } from '../types/tactics'
import { processAction } from './engine'
import { planActivation, positionScorer } from './planner'
import {
    otherPlayer, reachableFor, withinRange, targetAt, responseAbilityOptions, canPlayResponseCard, rwsDeployHexes, attackableHexes, followUpReady,
} from './queries'
import { hexKey, keyToHex, gridDistance, getNeighbors } from './hexGrid'
import { getUnitRound } from './timeline'
import { emptyForToken } from './tokens'
import { upgradeWorth, upgradeSplits, upgradeAffinityOn } from './upgradeValue'

type Rng = () => number
const seeded = (seed: number): Rng => {
    let x = seed * 2654435761 % 4294967296
    return () => { x = (x * 1664525 + 1013904223) % 4294967296; return Math.floor(x / 4294967296 * 10) + 1 }
}

// ─── EVALUACIÓN ───────────────────────────────────────────────────────────────

export function evaluate(s: GameState, p: PlayerId): number {
    const o = otherPlayer(p)
    if (s.phase === 'finished') return s.winner === p ? 1000 : -1000
    let v = s.players[p].vp - s.players[o].vp
    const phasesLeft = s.phase === 'phase1' ? 2 : 1
    for (const u of Object.values(s.units)) {
        if (u.removed) continue
        const sign = u.playerId === p ? 1 : -1
        if (u.position) {
            v -= sign * (u.maxHp - u.currentHp) / u.maxHp * u.vp * 0.6
            for (const e of u.statusEffects) v -= sign * (e.type === 'disarm' ? 0.8 : e.type === 'fracture' ? 0.6 : 0.5)
            if (u.carrying) v += sign * (s.scenarioRules?.supplyCrates?.vp ?? 5) * phasesLeft * 0.8
        }
        v += sign * upgradeWorth(u)      // según lo que le sirven a esa unidad (upgradeValue.ts)
        v += sign * Math.min(u.energy, 4) * 0.35
        v += sign * ((u.supply?.fusion_charge ?? 0) * 0.3)
        const r = getUnitRound(s.timeline, u.id)
        v -= sign * 0.45 * (r ?? 21)
    }
    for (const h of Object.values(s.board)) {
        const obj = h.objectiveToken
        if (!obj?.controlledBy || s.scenarioRules?.supplyCrates) continue
        v += (obj.controlledBy === p ? 1 : -1) * obj.vpValue * phasesLeft * 0.45
    }
    for (const t of Object.values(s.tokens ?? {})) {
        if (!t.owner) continue
        v += (t.owner === p ? 1 : -1) * (t.kind === 'space_mine' ? 0.6 : 0.4)
    }
    v += (s.players[p].tactics.hand.length - s.players[o].tactics.hand.length) * 0.8
    return v
}

// Valor del resto de la activación (mejor plan del planificador), si sigue siendo de p
function planValue(s: GameState, p: PlayerId): number {
    if (s.activePlayerId !== p || !s.activation || s.pendingResponse || s.pendingAttack) return 0
    return planActivation(s, p)[0]?.score ?? 0
}

// ─── SIMULACIÓN ───────────────────────────────────────────────────────────────

const lite = (s: GameState): GameState => ({ ...s, log: [], actionLog: [] })

// Aplica la acción y resuelve lo pendiente sin más decisiones (todos pasan, Push/Pull al
// primer hex válido, el movimiento pendiente se queda quieto). null si el motor la rechaza.
export function simulate(s: GameState, action: GameAction, actor: PlayerId, rng: Rng): GameState | null {
    const r = processAction(lite(s), action, actor, rng, { choosePushes: true })
    if (!r.success || !r.state) return null
    let st = r.state
    for (let i = 0; i < 40; i++) {
        if (st.pendingForcedMove) {
            const pf = st.pendingForcedMove
            const n = processAction(st, { type: 'CHOOSE_FORCED_MOVE', to: pf.request.options[0] ?? pf.request.collisions?.[0] ?? null }, pf.forPlayerId, rng, { choosePushes: true })
            if (!n.success) break
            st = n.state!
        } else if (st.pendingResponse) {
            const n = processAction(st, { type: 'PASS_RESPONSE' }, st.pendingResponse.forPlayerId, rng, { choosePushes: true })
            if (!n.success) break
            st = n.state!
        } else if (followUpReady(st)) {
            const n = processAction(st, { type: 'FOLLOW_UP', to: null, targetId: null }, st.pendingFollowUp!.playerId, rng, { choosePushes: true })
            if (!n.success) break
            st = n.state!
        } else break
    }
    return st
}

// Valor medio de la acción con varias tiradas (las mismas semillas para todas las opciones)
function averageValue(s: GameState, action: GameAction, actor: PlayerId, p: PlayerId, samples: number): number | null {
    let total = 0
    for (let k = 1; k <= samples; k++) {
        const after = simulate(s, action, actor, seeded(k))
        if (!after) return null
        total += evaluate(after, p)
    }
    return total / samples
}

// ─── CANDIDATOS: COMMANDS Y CARTAS ────────────────────────────────────────────

type Params = { targetId?: string; targetHex?: HexCoord; choice?: string; choices?: string[] }

const UPGRADES = ['attack', 'movement', 'shield']

// Parámetros a probar para un efecto: generados por tipo (objetivos, hexes, elecciones).
// El motor valida cada combinación; las que no valen se descartan al simular.
type EffectLike = { amount?: number; range?: number; trait?: string; max?: number }
function paramOptions(s: GameState, p: PlayerId, unit: Unit, type: string, d: EffectLike): Params[] {
    const pos = unit.position
    if (!pos) return [{}]
    const enemies = Object.values(s.units).filter(u => u.playerId !== p && u.position && gridDistance(pos, u.position) <= 6)
    const allies = Object.values(s.units).filter(u => u.playerId === p && u.position && u.id !== unit.id)
    const moveHexes = (amount: number, id = unit.id, extra: { ignoreEngagement?: boolean; ignoreTerrain?: boolean } = {}) =>
        [...reachableFor(s, id, { kind: 'move', base: amount, ...extra }).keys()].map(keyToHex)
    switch (type) {
        // Un enemigo
        case 'status_enemy': case 'push_and_damage': case 'damage_per_own_upgrade': case 'status_adjacent': case 'push_adjacent':
        case 'destroy_upgrades': case 'dismantle': case 'slow_and_energize': case 'damage_enemy': case 'destroy_upgrade_and_slow':
        case 'destroy_upgrade_and_fracture':
            return enemies.map(e => ({ targetId: e.id }))
        case 'steal_upgrade':
            return [...enemies, ...allies].flatMap(e => [...new Set(e.upgrades.map(u => u.type))].map(t => ({ targetId: e.id, choice: t })))
        // Un aliado
        case 'repair_ally': case 'repair_ally_per_rescue':
            return allies.filter(a => a.currentHp < a.maxHp).map(a => ({ targetId: a.id }))
        case 'upgrade_ally_choice':
            return allies.flatMap(a => UPGRADES.map(c => ({ targetId: a.id, choice: c })))
        case 'ally_deals_damage':
            return allies.flatMap(a => enemies.filter(e => gridDistance(a.position!, e.position!) <= 2).map(e => ({ targetId: a.id, choice: e.id })))
        case 'move_ally':
            return allies.filter(a => gridDistance(pos, a.position!) <= (d.range ?? 4)).flatMap(a => moveHexes(d.amount ?? 2, a.id).map(h => ({ targetId: a.id, targetHex: h })))
        // Un hex
        case 'move': case 'self_damage_move': case 'move_and_rescue':
            return moveHexes(d.amount ?? (type === 'self_damage_move' ? d.range ?? 2 : 2)).map(h => ({ targetHex: h }))
        case 'move_toward_damaged':
            return moveHexes(d.amount ?? 5, unit.id, { ignoreTerrain: true }).map(h => ({ targetHex: h }))
        case 'mine_thrusters':
            return [{}, ...moveHexes(d.amount ?? 1).map(h => ({ targetHex: h }))]
        case 'move_then_push':
            return [undefined, ...moveHexes(d.amount ?? 1)].flatMap(h => {
                const from = h ?? pos
                return enemies.filter(e => gridDistance(from, e.position!) === 1).map(e => ({ ...(h ? { targetHex: h } : {}), targetId: e.id }))
            })
        case 'deploy_rws':
            return rwsDeployHexes(s, unit.id, d.range ?? 3).map(k => ({ targetHex: keyToHex(k) }))
        case 'reposition_near_rws': {
            const rws = Object.values(s.rws).find(r => r.ownerUnitId === unit.id && r.position)
            return rws ? getNeighbors(rws.position!).map(n => ({ targetHex: n })) : []
        }
        case 'gain_upgrade_choice':
            return UPGRADES.map(c => ({ choice: c }))
        case 'deploy_mines': {
            // Hexes vacíos a [Range 3] junto a enemigos (o en su camino): parejas de los mejores
            const keys = Object.keys(s.board).filter(k => emptyForToken(s, k) && withinRange(s, p, pos, s.board[k].coord, d.range ?? 3))
            const near = keys.map(k => ({ k, d: Math.min(99, ...enemies.map(e => gridDistance(s.board[k].coord, e.position!))) })).sort((a, b) => a.d - b.d).slice(0, 4)
            const out: Params[] = near.map(x => ({ choices: [x.k] }))
            for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) out.push({ choices: [near[i].k, near[j].k] })
            return out
        }
        case 'faction_damage': {
            // Cada unidad del rasgo dispara al enemigo con menos HP que tenga a [Range 2]
            const shots = Object.values(s.units).filter(u => u.playerId === p && u.position && (!d.trait || u.traits.includes(d.trait))).map(u => {
                const t = Object.values(s.units).filter(e => e.playerId !== p && e.position && withinRange(s, p, u.position!, e.position, d.range ?? 2)).sort((a, b) => a.currentHp - b.currentHp)[0]
                return t ? `${u.id}>${hexKey(t.position!)}` : null
            }).filter((x): x is string => !!x)
            return shots.length ? [{ choices: shots }] : []
        }
        case 'faction_move':
            return factionMoves(s, p, unit, d)
        case 'damage_near_objective': {
            const objs = Object.values(s.board).filter(h => h.objectiveToken?.controlledBy === p)
            const ids = enemies.filter(e => objs.some(h => withinRange(s, p, h.coord, e.position!, d.range ?? 3))).sort((a, b) => a.currentHp - b.currentHp).slice(0, d.max ?? 2).map(e => e.id)
            return ids.length ? [{ choices: ids }] : []
        }
        case 'mine_cascade': {
            const blasts = Object.values(s.tokens ?? {}).filter(t => t.kind === 'space_mine' && t.owner === p &&
                Object.values(s.units).some(e => e.playerId !== p && e.position && gridDistance(e.position, t.position) <= 1)).map(t => `!${t.id}`)
            return blasts.length ? [{ choices: blasts }] : []
        }
        case 'garrison_move_rescue': case 'garrison_move_damage': {
            const gs = Object.values(s.board).filter(h => h.garrisonToken?.owner === p)
            const out: Params[] = []
            for (const g of gs) {
                const dests = Object.values(s.board).filter(h => gridDistance(h.coord, g.coord) <= (d.amount ?? 2) && !h.occupiedBy && !h.garrisonToken && h.terrain !== 'impassable')
                for (const h of dests) {
                    if (type === 'garrison_move_rescue' && !allies.concat(unit).some(a => gridDistance(a.position!, h.coord) === 1)) continue
                    if (type === 'garrison_move_damage' && !getNeighbors(h.coord).some(n => targetAt(s, hexKey(n), p))) continue
                    out.push({ targetId: g.garrisonToken!.id, targetHex: h.coord })
                }
            }
            return out.slice(0, 30)
        }
        case 'special_ops': {
            const lb = [unit, ...allies].filter(u => u.traits.includes('Londo Bell')).slice(0, 3)
            return lb.length ? [{ choices: lb.map((u, i) => `${u.id}=${['shield', 'attack', 'movement'][i]}`) }] : []
        }
        case 'redistribute_upgrades':
            // Material Transfer: los mejores repartos con cada aliado a alcance (según upgradeValue)
            return allies.filter(a => withinRange(s, p, pos, a.position!, d.range ?? 3))
                .flatMap(a => upgradeSplits(unit, a, 4).filter(x => x.gain > 0.05).map(x => ({ targetId: a.id, choices: x.choices })))
        case 'bit_assault':
            return []      // demasiadas combinaciones: el bot no la usa
        default:
            return [{}]
    }
}

// Lo que vale el sitio donde acaba una unidad que no es la activa (planner.positionScorer)
const NO_KILLS = new Map<string, number>()
function spotValue(s: GameState, p: PlayerId, unitId: string, key: string): number {
    return positionScorer(s, p, unitId)(key, 0, NO_KILLS)?.value ?? -3
}

// Cuánto mejoran de posición los aliados (no la unidad activa: eso lo mide planActivation)
// que la acción ha movido: Federation Advance, Federation Icon…
function allyMoveValue(before: GameState, after: GameState, p: PlayerId): number {
    let v = 0
    if (!upgradeAffinityOn()) return 0
    for (const u of Object.values(after.units)) {
        if (u.playerId !== p || u.id === before.activeUnitId || !u.position) continue
        const was = before.units[u.id]?.position
        if (!was || hexKey(was) === hexKey(u.position)) continue
        v += spotValue(after, p, u.id, hexKey(u.position)) - spotValue(before, p, u.id, hexKey(was))
    }
    return v
}

// Federation Advance: cada aliado del rasgo se mueve 1 solo si su posición mejora claramente
// (Objetivos, enemigos a tiro, menos peligro: no se expone por moverse); la unidad activa
// prueba quedarse y cada hex, porque lo que importa es desde dónde ataca después.
function factionMoves(s: GameState, p: PlayerId, unit: Unit, d: EffectLike): Params[] {
    const amount = d.amount ?? 1
    if (!upgradeAffinityOn()) return [{ choices: [] }]
    const mates = Object.values(s.units).filter(u => u.playerId === p && u.position && u.id !== unit.id && (!d.trait || u.traits.includes(d.trait)))
    const taken = new Set<string>()
    const others: string[] = []
    for (const m of mates) {
        const here = hexKey(m.position!)
        const score = positionScorer(s, p, m.id)
        const stay = score(here, 0, NO_KILLS)?.value ?? -3
        let best = { k: here, v: stay + 0.1 }      // moverse tiene que compensar (sin exponerse)
        for (const k of reachableFor(s, m.id, { kind: 'move', base: amount, ignoreEngagement: true, ignoreTerrain: true }).keys()) {
            if (k === here || taken.has(k)) continue
            const v = score(k, 0, NO_KILLS)?.value
            if (v !== undefined && v > best.v) best = { k, v }
        }
        if (best.k !== here) { taken.add(best.k); others.push(m.id + "=" + best.k) }
    }
    const out: Params[] = [{ choices: others }]
    if (!d.trait || unit.traits.includes(d.trait)) {
        for (const k of reachableFor(s, unit.id, { kind: 'move', base: amount, ignoreEngagement: true, ignoreTerrain: true }).keys()) {
            if (k !== hexKey(unit.position!) && !taken.has(k)) out.push({ choices: [...others, `${unit.id}=${k}`] })
        }
    }
    return out
}

interface Candidate { action: GameAction; cost: number; label: string }

function commandCandidates(s: GameState, p: PlayerId): Candidate[] {
    const id = s.activeUnitId
    const act = s.activation
    if (!id || !act || s.activePlayerId !== p) return []
    const unit = s.units[id]
    if (!unit?.position) return []
    const out: Candidate[] = []
    unit.abilities.forEach((a, i) => {
        const d = a.abilityData
        if (a.type !== 'CMD' || !d || act.usedCommands.includes(i) || unit.energy < (a.energyCost ?? 0)) return
        for (const prm of paramOptions(s, p, unit, d.type, d)) out.push({ action: { type: 'USE_ABILITY', unitId: id, abilityIndex: i, ...prm }, cost: 0, label: a.name })
    })
    if (!act.cardPlayed) {
        for (const c of s.players[p].tactics.hand) {
            if (c.type !== 'command' || !c.effectData || (c.signature && c.signature !== unit.signature)) continue
            for (const prm of paramOptions(s, p, unit, c.effectData.type, c.effectData)) out.push({ action: { type: 'PLAY_CARD', unitId: id, cardId: c.id, ...prm }, cost: 0.4, label: c.name })
        }
    }
    // Fusion Charges recogidas (Gravedigger): colocarlas en el camino de los enemigos
    if ((unit.supply?.fusion_charge ?? 0) > 0 && !act.usedCommands.includes(-1)) {
        const keys = Object.keys(s.board).filter(k => emptyForToken(s, k) && withinRange(s, p, unit.position!, s.board[k].coord, 3))
        const enemies = Object.values(s.units).filter(u => u.playerId !== p && u.position)
        const best = keys.map(k => ({ k, d: Math.min(99, ...enemies.map(e => gridDistance(s.board[k].coord, e.position!))) })).sort((a, b) => a.d - b.d).slice(0, 2)
        if (best.length) out.push({ action: { type: 'PLACE_CHARGES', unitId: id, hexes: best.map(b => keyToHex(b.k)) }, cost: 0, label: 'Fusion Charges' })
    }
    return out
}

// ─── DECISIONES ───────────────────────────────────────────────────────────────

export interface TacticalChoice { action: GameAction; value: number; label: string }

// Mejor Command / carta Command (o Fusion Charges) para la unidad activa, si merece la pena
export function bestCommand(s: GameState, p: PlayerId, opts: { samples?: number; deep?: number } = {}): TacticalChoice | null {
    const cands = commandCandidates(s, p)
    if (cands.length === 0) return null
    const samples = opts.samples ?? 3
    const base = evaluate(s, p)
    const basePlan = planValue(s, p)
    const scored: { c: Candidate; now: number; after: GameState }[] = []
    for (const c of cands) {
        let total = 0, last: GameState | null = null
        for (let k = 1; k <= samples; k++) {
            const after = simulate(s, c.action, p, seeded(k))
            if (!after) { last = null; break }
            total += evaluate(after, p); last = after
        }
        if (last) scored.push({ c, now: total / samples - base - c.cost + allyMoveValue(s, last, p), after: last })
    }
    if (scored.length === 0) return null
    // El plan del resto de la activación, solo para los mejores (es lo caro)
    scored.sort((a, b) => b.now - a.now)
    let best: TacticalChoice | null = null
    for (const x of scored.slice(0, opts.deep ?? 5)) {
        // Ataques adicionales que concede a otras unidades (Three Man Team…): lo que vale el mejor
        const extra = (x.after.activation?.extraAttacks ?? []).some(e => e.unitId !== x.after.activeUnitId) ? Math.max(0, bestExtraAttack(x.after, p)?.value ?? 0) : 0
        const value = x.now + (planValue(x.after, p) - basePlan) + extra
        if (!best || value > best.value) best = { action: x.c.action, value, label: x.c.label }
    }
    return best && best.value > 0.25 ? best : null
}

// Ataques adicionales de otras unidades (Three Man Team, Three-Pronged Assault)
export function bestExtraAttack(s: GameState, p: PlayerId): TacticalChoice | null {
    const extras = (s.activation?.extraAttacks ?? []).filter(x => x.unitId !== s.activeUnitId)
    if (!extras.length || s.activePlayerId !== p) return null
    const base = evaluate(s, p)
    let best = null as TacticalChoice | null
    for (const id of new Set(extras.map(x => x.unitId))) {
        const u = s.units[id]
        if (!u?.position) continue
        u.weapons.forEach((w, wi) => {
            for (const key of attackableHexes(s, id, wi)) {
                const t = targetAt(s, key, p)
                if (t?.kind !== 'unit') continue
                const action: GameAction = { type: 'ATTACK', unitId: id, weaponIndex: wi, targetId: t.id }
                const v = averageValue(s, action, p, p, 4)
                if (v !== null && (!best || v - base > best.value)) best = { action, value: v - base, label: `${u.name}: ${w.name}` }
            }
        })
    }
    return best && best.value > 0 ? best : null
}

// Ventana de Response: pasar, usar una habilidad o jugar una carta (la mejor en promedio)
export function bestResponse(s: GameState, p: PlayerId, samples = 6): GameAction {
    const pass: GameAction = { type: 'PASS_RESPONSE' }
    const cands: { action: GameAction; cost: number }[] = [{ action: pass, cost: 0 }]
    for (const o of responseAbilityOptions(s, p)) {
        if (s.units[o.unitId].autoResponses === false) continue   // el jugador las ha desactivado para el bot
        const base = { type: 'USE_RESPONSE_ABILITY' as const, unitId: o.unitId, abilityIndex: o.abilityIndex }
        if (o.choose === 'target' && o.targets?.length) {
            for (const k of o.targets) { const t = targetAt(s, k, p); if (t) cands.push({ action: { ...base, targetId: t.id }, cost: 0 }) }
        } else cands.push({ action: base, cost: 0 })
    }
    for (const c of s.players[p].tactics.hand) if (canPlayResponseCard(s, p, c)) cands.push({ action: { type: 'PLAY_RESPONSE', cardId: c.id }, cost: 0.4 })
    if (cands.length === 1) return pass
    let best: GameAction = pass, bestV = -Infinity
    for (const c of cands) {
        const v = averageValue(s, c.action, p, p, samples)
        if (v === null) continue
        const score = v - c.cost
        if (score > bestV + 1e-9) { bestV = score; best = c.action }
    }
    return best
}

// Push / Pull: el hex (o el choque, o parar) que deja mejor el estado
export function bestForcedMove(s: GameState, p: PlayerId): GameAction {
    const pf = s.pendingForcedMove!
    const opts: (HexCoord | null)[] = [...pf.request.options, ...(pf.request.collisions ?? []), null]
    let best: GameAction = { type: 'CHOOSE_FORCED_MOVE', to: opts[0] }, bestV = -Infinity
    for (const to of opts) {
        const action: GameAction = { type: 'CHOOSE_FORCED_MOVE', to }
        const after = simulate(s, action, p, seeded(1))
        if (!after) continue
        const v = evaluate(after, p)
        if (v > bestV) { bestV = v; best = action }
    }
    return best
}

// Movimiento y ataque pendientes (Iron-Blooded Tenacity, críticos de movimiento,
// Cowardly Reflex, Attitude Control Vernier): el mejor hex y, si hay arma, el mejor objetivo
export function bestFollowUp(s: GameState, p: PlayerId): GameAction {
    const fu = s.pendingFollowUp!
    const unit = s.units[fu.unitId]
    const stay: GameAction = { type: 'FOLLOW_UP', to: null, targetId: null }
    if (!unit?.position) return stay
    const hexes: (HexCoord | null)[] = [null, ...[...reachableFor(s, unit.id, { kind: 'move', base: fu.move, ignoreEngagement: true }).keys()].map(keyToHex)]
    const enemies = Object.values(s.units).filter(e => e.playerId !== p && e.position)
    let best = stay, bestV = -Infinity
    for (const to of hexes.slice(0, 25)) {
        const targets: (string | null)[] = fu.weaponName ? [null, ...enemies.map(e => e.id)] : [null]
        for (const targetId of targets) {
            const action: GameAction = { type: 'FOLLOW_UP', to, targetId }
            const v = averageValue(s, action, p, p, targetId ? 3 : 1)
            if (v !== null && v > bestV) { bestV = v; best = action }
        }
    }
    return best
}

// Para el registro de decisiones en las pruebas
export function windowLabel(w: PendingResponse | null): string {
    return w ? `${w.trigger} (${w.forPlayerId})` : 'sin ventana'
}
export type { TacticsCard }

// ─── CONSEJERO ────────────────────────────────────────────────────────────────

// El mejor Command o carta Command como jugada sugerida (si el táctico ve que merece la pena)
export function commandSuggestion(s: GameState, p: PlayerId): import('../types').PlaySuggestion | null {
    const best = bestCommand(s, p)
    if (!best) return null
    const a = best.action
    const unit = s.activeUnitId ? s.units[s.activeUnitId] : null
    const target = 'targetId' in a && a.targetId ? s.units[a.targetId] : null
    const hex = 'targetHex' in a && a.targetHex ? hexKey(a.targetHex) : null
    const what = a.type === 'PLAY_CARD' ? `Juega "${best.label}"` : a.type === 'PLACE_CHARGES' ? 'Coloca las Fusion Charges' : `Usa "${best.label}"`
    const detail = target ? ` sobre ${target.shortName ?? target.name}` : hex ? ` hacia ${hex}` : ''
    const r1 = (n: number) => Math.round(n * 10) / 10
    return {
        steps: [`${what}${detail}`, 'Después, pide otra sugerencia para el resto de la activación'],
        actions: [a], score: r1(best.value),
        parts: [{ label: `${best.label}: mejora la situación y el resto de la activación`, value: r1(best.value) }],
        end: unit?.position ? hexKey(unit.position) : '', target: target?.position ? hexKey(target.position) : hex, tl: 0,
    }
}
