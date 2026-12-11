// Daño, derrota y movimiento forzado (Push / Pull).
// Todas las funciones MUTAN el estado que reciben: el llamador debe pasar una
// copia (cloneState) — así una acción entera se aplica sobre una sola copia.
import type { GameState, PlayerId, HexCoord, ForcedMoveRequest } from '../types'
import { hexKey, keyToHex, getNeighbors, gridDistance } from './hexGrid'
import { advanceToken, getCurrentRound, removeToken } from './timeline'
import { otherPlayer, upgradeCount, rwsAt, baseOwnerAt, isEntrenched } from './queries'
import { loadUnitCatalog, buildUnit } from './catalog'
import { unitEndedMovement, dropCrate } from './tokens'

export function cloneState(state: GameState): GameState {
    return structuredClone(state)
}

export function pushLog(state: GameState, playerId: PlayerId, message: string,
    category: GameState['log'][number]['category'], hexes: string[] = []): void {
    state.log.push({ message, playerId, round: getCurrentRound(state.timeline), category, hexes })
}

// ─── DERROTA ──────────────────────────────────────────────────────────────────
// Core Rulebook "Defeated Units": el rival gana los VP, la unidad vuelve a la
// Reserva, su token avanza 2 en el Timeline, recupera todo el HP y pierde los
// estados. Conserva Energy y Upgrades. Si era la unidad activa, su activación
// termina inmediatamente (lo gestiona el motor con activeUnitDefeated).
export function defeatUnit(state: GameState, unitId: string): void {
    const unit = state.units[unitId]
    if (!unit) return
    const scorer = otherPlayer(unit.playerId)
    state.players[scorer].vp += unit.vp
    if (unit.position) {
        dropCrate(state, unitId)   // Azure Fang: la caja se queda en el hex donde cae
        const key = hexKey(unit.position)
        if (state.board[key]?.occupiedBy === unitId) state.board[key].occupiedBy = null
    }
    unit.position = null
    unit.currentHp = unit.maxHp
    unit.statusEffects = []
    // Sus RWS vuelven a su reserva ("RWS Return")
    for (const r of Object.values(state.rws ?? {})) if (r.ownerUnitId === unitId) r.position = null
    pushLog(state, scorer, `¡${unit.name} derrotado! (+${unit.vp} VP)`, 'attack')
    // Reinforcement: "After it is defeated, remove both the unit and its [Timeline] token from the game."
    if (unit.reinforcement) {
        unit.removed = true
        state.timeline = removeToken(state.timeline, unitId)
        return
    }
    // Basic Model: "When this unit is defeated: It takes 1 less [Timeline] penalty."
    const less = unit.abilities.reduce((n, a) => n + (a.abilityData?.type === 'basic_model' ? a.abilityData.amount ?? 1 : 0), 0)
    state.timeline = advanceToken(state.timeline, unitId, Math.max(0, 2 - less))
    // Vengeful Echo (Zeong Head): "After this unit is defeated: It Transforms into Zeong (return Zeong to your Reserve)."
    const echo = unit.abilities.find(a => a.abilityData?.type === 'transform_after_defeat')?.abilityData
    if (echo?.into) transformUnit(state, unitId, echo.into)
}

// Transform: la unidad pasa a ser su otra forma (Zeong ↔ Zeong Head). Conserva su id,
// su sitio (tablero o Reserva), su ficha del Timeline, Energy, Upgrades y estados;
// toma el resto de la carta nueva y queda sin daño.
let unitCatalog: ReturnType<typeof loadUnitCatalog> | null = null
export function transformUnit(state: GameState, unitId: string, intoCardId: string): void {
    const unit = state.units[unitId]
    unitCatalog ??= loadUnitCatalog()
    const card = unitCatalog.find(c => c.cardId === intoCardId)
    if (!unit || !card) return
    const form = buildUnit(card, unit.playerId, 1)
    const from = unit.name
    Object.assign(unit, {
        cardId: form.cardId, name: form.name, shortName: form.shortName, signature: form.signature, traits: form.traits,
        maxHp: form.maxHp, vp: form.vp, currentHp: form.maxHp, weapons: form.weapons, abilities: form.abilities,
    })
    pushLog(state, unit.playerId, `${from} se transforma en ${unit.name}`, 'ability', unit.position ? [hexKey(unit.position)] : [])
}

// ─── SHIELDS ──────────────────────────────────────────────────────────────────
// Cada Shield activo evita 1 de daño y se pone boca abajo. Se reactivan al
// inicio de la siguiente activación de la unidad (ver engine.beginActivation).
function absorbWithShields(state: GameState, unitId: string, amount: number): number {
    const unit = state.units[unitId]
    let remaining = amount
    for (const up of unit.upgrades) {
        if (remaining <= 0) break
        if (up.type !== 'shield' || up.active === false) continue
        up.active = false
        remaining -= Math.max(1, up.value)
    }
    return Math.max(0, remaining)
}

export function reactivateShields(state: GameState, unitId: string): void {
    for (const up of state.units[unitId]?.upgrades ?? []) {
        if (up.type === 'shield') up.active = true
    }
}

export function activeShields(state: GameState, unitId: string): number {
    const unit = state.units[unitId]
    return unit ? upgradeCount(unit, 'shield', true) : 0
}

// ─── DAÑO A UNIDADES ──────────────────────────────────────────────────────────
// combat=true para daño de ataque (activa Fracture). Devuelve el daño final.
export interface DamageResult { dealt: number; defeated: boolean }
export interface DamageOpts {
    /** Daño de un ataque (activa Fracture) */
    combat?: boolean
    /** Unidad que hace el daño (para Judgement of Zeon y "after an enemy unit is dealt non-combat damage") */
    source?: string
    /** Justo antes de que la unidad caiga (Last Shooting) */
    beforeDefeat?: () => void
}

// Judgement of Zeon: "Increase the non-combat [Damage] dealt to enemies by this unit and
// other allied Zeon units within 4 hexes of it by 1." (no se acumula)
export function noncombatBonus(state: GameState, sourceId: string | undefined, targetId: string): number {
    const src = sourceId ? state.units[sourceId] : null
    const target = state.units[targetId]
    if (!src || !target || src.playerId === target.playerId) return 0
    let best = 0
    for (const u of Object.values(state.units)) {
        if (u.playerId !== src.playerId || !u.position) continue
        for (const a of u.abilities) {
            const d = a.abilityData
            if (a.type !== 'ONG' || d?.type !== 'noncombat_damage_bonus') continue
            const near = u.id === src.id || (!!src.position && (!d.trait || src.traits.includes(d.trait)) && gridDistance(u.position, src.position) <= (d.range ?? 4))
            if (near) best = Math.max(best, d.amount ?? 1)
        }
    }
    return best
}

export function damageUnit(state: GameState, unitId: string, amount: number, opts: DamageOpts = {}): DamageResult {
    const unit = state.units[unitId]
    if (!unit?.position || amount <= 0) return { dealt: 0, defeated: false }
    if (!opts.combat) amount += noncombatBonus(state, opts.source, unitId)

    let dealt = absorbWithShields(state, unitId, amount)

    // Fracture: la próxima vez que reciba 3+ de daño de combate en un ataque,
    // recibe 3 adicionales. Solo daño de combate.
    if (opts.combat && dealt >= 3 && unit.statusEffects.some(e => e.type === 'fracture')) {
        dealt += 3
        unit.statusEffects = unit.statusEffects.filter(e => e.type !== 'fracture')
    }

    unit.currentHp = Math.max(0, unit.currentHp - dealt)
    // Para "After an allied unit is dealt [Damage]" (Sayla's Encouragement): cualquier daño
    if (dealt > 0) {
        state.pendingDamaged ??= []
        if (!state.pendingDamaged.includes(unitId)) state.pendingDamaged.push(unitId)
        // Colony Suppression: "After an enemy unit is dealt non-combat [Damage]"
        if (!opts.combat) {
            state.pendingNoncombat ??= []
            if (!state.pendingNoncombat.includes(unitId)) state.pendingNoncombat.push(unitId)
        }
    }
    if (unit.currentHp <= 0 && preventDefeat(state, unitId)) return { dealt, defeated: false }
    if (unit.currentHp <= 0 && escapeByTransform(state, unitId)) return { dealt, defeated: false }
    if (unit.currentHp <= 0) {
        opts.beforeDefeat?.()
        if (!state.units[unitId].position) return { dealt, defeated: true }   // ya cayó (otra vía)
        defeatUnit(state, unitId)
        return { dealt, defeated: true }
    }
    return { dealt, defeated: false }
}

// Emergency Escape (Zeong, Response con coste de Energy 1): "When this unit would be defeated:
// Remove all [Damage] from it and it Transforms into Zeong Head instead." Se usa sola si puede pagarla.
function escapeByTransform(state: GameState, unitId: string): boolean {
    const unit = state.units[unitId]
    const ability = unit.abilities.find(a => a.abilityData?.type === 'transform_on_defeat')
    const into = ability?.abilityData?.into
    if (!ability || !into || unit.energy < (ability.energyCost ?? 0)) return false
    unit.energy -= ability.energyCost ?? 0
    pushLog(state, unit.playerId, `${unit.name} usa "${ability.name}"`, 'ability')
    transformUnit(state, unitId, into)
    return true
}

// Iron-Blooded Tenacity: "When Gundam Barbatos Lupus Rex would be defeated: Set
// its HP to 1 instead. It Moves 2 and makes a Rex Claws attack at [Timeline 0]."
// Se juega sola si está en la mano (no se pierde nada). El movimiento y el
// ataque quedan pendientes (pendingFollowUp) hasta que acabe el ataque en curso;
// los elige el dueño del Barbatos con la acción FOLLOW_UP.
function preventDefeat(state: GameState, unitId: string): boolean {
    const unit = state.units[unitId]
    const tactics = state.players[unit.playerId].tactics
    const card = tactics.hand.find(c => c.effectData?.type === 'prevent_defeat' && (!c.signature || c.signature === unit.signature))
    if (!card) return false
    tactics.hand = tactics.hand.filter(c => c.id !== card.id)
    tactics.discarded.push(card)
    unit.currentHp = 1
    pushLog(state, unit.playerId, `${unit.name} resiste con "${card.name}" (queda a 1 HP)`, 'card')
    if (card.effectData?.weapon && !state.pendingFollowUp) {
        state.pendingFollowUp = { unitId, playerId: unit.playerId, move: card.effectData.amount ?? 0, weaponName: card.effectData.weapon, source: card.name }
    }
    return true
}

// ─── DAÑO A GARRISONS ─────────────────────────────────────────────────────────
// Las Garrisons tienen 1 HP. Quien destruye una Garrison enemiga gana 2 VP.
export function destroyGarrison(state: GameState, key: string, byPlayer: PlayerId): boolean {
    const hex = state.board[key]
    const garrison = hex?.garrisonToken
    if (!garrison) return false
    hex.garrisonToken = null
    if (garrison.owner !== byPlayer) {
        state.players[byPlayer].vp += 2
        state.players[byPlayer].garrisonsDefeated = (state.players[byPlayer].garrisonsDefeated ?? 0) + 1
        pushLog(state, byPlayer, 'Garrison enemiga destruida (+2 VP)', 'objective', [key])
    }
    return true
}

// RWS (1 HP): al destruirla vuelve a la reserva de su unidad; el rival gana sus VP.
export function destroyRws(state: GameState, rwsId: string, byPlayer: PlayerId): boolean {
    const rws = state.rws?.[rwsId]
    if (!rws?.position) return false
    const key = hexKey(rws.position)
    rws.position = null
    if (rws.owner !== byPlayer) {
        state.players[byPlayer].vp += rws.vp
        pushLog(state, byPlayer, `${rws.name} destruido (+${rws.vp} VP)`, 'attack', [key])
    }
    return true
}

// Daño "directo" a lo que haya en un hex (habilidades, colisiones). `source` = unidad que lo hace.
export function damageAt(state: GameState, key: string, amount: number, byPlayer: PlayerId, source?: string): void {
    const hex = state.board[key]
    if (!hex || amount <= 0) return
    const rws = rwsAt(state, key)
    if (rws) destroyRws(state, rws.id, byPlayer)
    if (hex.occupiedBy) damageUnit(state, hex.occupiedBy, amount, { source })
    else if (hex.garrisonToken) destroyGarrison(state, key, byPlayer)
}

// ─── PUSH / PULL ──────────────────────────────────────────────────────────────
// Core Rulebook "Push" / "Pull":
//  • Cada hex debe estar más lejos (Push) / más cerca (Pull) de la fuente.
//  • No se puede empujar a mayor elevación: choca con el terreno (2 de daño).
//  • Si choca con otra unidad o Garrison, todos los implicados reciben 2.
//  • Un enemigo ya adyacente a la misma elevación no puede ser atraído (Pull).
//  • Q&A 7: quien empuja elige cada hex y puede mover menos (incluso 0).
//
// Elección del jugador: si hay un contexto activo (lo pone engine.processAction
// con `choosePushes`), cada paso con hexes libres se toma de `plans`; si falta la
// elección, se lanza NeedForcedChoice y el motor pregunta al jugador. Sin
// contexto (tests, llamadas directas) se toma el primer hex libre a distancia máxima.

export class NeedForcedChoice {
    constructor(public request: ForcedMoveRequest, public forPlayerId: PlayerId, public planIndex: number) {}
}

interface ForcedCtx { plans: (HexCoord | null)[][]; index: number }
let forcedCtx: ForcedCtx | null = null

export function withForcedChoices<T>(plans: (HexCoord | null)[][] | null, fn: () => T): T {
    const prev = forcedCtx
    forcedCtx = plans ? { plans, index: 0 } : null
    try { return fn() } finally { forcedCtx = prev }
}

function isFreeForForcedMove(state: GameState, k: string, fromElevation: number): boolean {
    const h = state.board[k]
    return !!h && !h.occupiedBy && !h.garrisonToken && !rwsAt(state, k) && h.terrain !== 'impassable' &&
        h.elevation <= fromElevation && baseOwnerAt(state, k) === null
}

// Recoger el Upgrade o la Energy del hex donde la unidad termina un movimiento
// (también Push, Pull o desplazamientos de efectos: "ends any movement action").
export function collectAt(state: GameState, unitId: string): void {
    const unit = state.units[unitId]
    if (!unit?.position) return
    const key = hexKey(unit.position)
    const token = state.board[key]?.upgradeToken
    if (!token) return
    state.board[key].upgradeToken = null
    const n = token.value || 1
    if (token.type === 'energy') unit.energy += n
    else for (let i = 0; i < n; i++) unit.upgrades.push(token.type === 'shield' ? { type: 'shield', value: 1, active: true } : { type: token.type, value: 1 })
    pushLog(state, unit.playerId, `${unit.name} recoge un Upgrade (${token.type})`, 'move', [key])
}

// Hexes a los que puede ir la unidad en el siguiente paso (vacío si no puede moverse)
export function forcedMoveCandidates(state: GameState, sourceKey: string, unitId: string, mode: 'push' | 'pull'): { candidates: HexCoord[]; free: HexCoord[] } {
    const unit = state.units[unitId]
    if (!unit?.position) return { candidates: [], free: [] }
    const curHex = state.board[hexKey(unit.position)]
    const source = keyToHex(sourceKey)
    const curDist = gridDistance(source, unit.position)
    const srcHex = state.board[sourceKey]
    if (mode === 'pull' && curDist <= 1 && srcHex && srcHex.elevation === curHex.elevation) return { candidates: [], free: [] }
    // Q&A 16: nadie sale del tablero, y chocar con el borde no hace daño
    const candidates = getNeighbors(unit.position).filter(n => {
        if (!state.board[hexKey(n)]) return false
        const d = gridDistance(source, n)
        return mode === 'push' ? d > curDist : d < curDist && hexKey(n) !== sourceKey
    })
    return { candidates, free: candidates.filter(n => isFreeForForcedMove(state, hexKey(n), curHex.elevation)) }
}

// `pusherId` = unidad que empuja o atrae (hace el daño de colisión; Veteran Swing lo aumenta).
export function forceMove(
    state: GameState, sourceKey: string, unitId: string, hexes: number, mode: 'push' | 'pull', byPlayer: PlayerId, pusherId?: string,
): void {
    const target = state.units[unitId]
    // Entrenched: "can't be moved by enemies" mientras esté en un Objetivo o a su lado
    if (target && target.playerId !== byPlayer && isEntrenched(state, unitId)) return
    const ctx = forcedCtx
    const planIndex = ctx ? ctx.index++ : -1
    let moved = false
    if (target?.position && hexes > 0) dropCrate(state, unitId)   // Azure Fang: al ser empujada suelta la caja
    const act = state.activation
    const collision = 2 + (pusherId && act?.unitId === pusherId ? act.collisionBonus ?? 0 : 0)
    for (let i = 0; i < hexes; i++) {
        const unit = state.units[unitId]
        if (!unit?.position) return
        const curKey = hexKey(unit.position)
        const curHex = state.board[curKey]
        const { candidates, free } = forcedMoveCandidates(state, sourceKey, unitId, mode)
        if (candidates.length === 0) break
        const same = (a: HexCoord, b: HexCoord) => a.q === b.q && a.r === b.r
        const collisions = candidates.filter(c => !free.some(f => same(f, c)))

        // Quien empuja elige: un hex libre, chocar contra uno bloqueado (el ejemplo
        // del Knuckle Shield en el reglamento) o parar (Q&A 7). Sin contexto de
        // elección (tests, llamadas directas) se mueve al primer hex libre o, si no
        // hay, choca.
        let to: HexCoord = free[0] ?? candidates[0]
        if (ctx) {
            const plan = ctx.plans[planIndex] ?? []
            if (plan.length <= i) {
                throw new NeedForcedChoice({ unitId, mode, sourceKey, step: i + 1, total: hexes, options: free, collisions }, byPlayer, planIndex)
            }
            const chosen = plan[i]
            if (chosen === null) break   // el jugador decide parar aquí
            to = candidates.find(n => same(n, chosen)) ?? to
        }

        if (free.some(f => same(f, to))) {
            curHex.occupiedBy = null
            state.board[hexKey(to)].occupiedBy = unitId
            unit.position = to
            moved = true
            continue
        }

        // Colisión: con terreno o una estructura recibe 2 la unidad; con otra
        // unidad, Garrison o RWS reciben 2 todos los implicados.
        const blockedKey = hexKey(to)
        const blocked = state.board[blockedKey]
        if (blocked && baseOwnerAt(state, blockedKey) === null && (blocked.occupiedBy || blocked.garrisonToken || rwsAt(state, blockedKey))) {
            damageAt(state, blockedKey, collision, byPlayer, pusherId)
        }
        if (moved) unitEndedMovement(state, unitId, { forced: true })
        damageUnit(state, unitId, collision, { source: pusherId })
        pushLog(state, byPlayer, `${unit.name} colisiona (${collision} de daño)`, 'attack', [curKey])
        return
    }
    if (moved) unitEndedMovement(state, unitId, { forced: true })
}

// ─── ROBAR CARTAS ─────────────────────────────────────────────────────────────
// Roba n cartas del mazo. En el modo mesa el mazo real está barajado en la mesa:
// no se roba nada, solo se apunta cuántas ha robado y el jugador dice cuáles (MESA_DRAW).
export function drawTactics(state: GameState, player: PlayerId, n: number): void {
    const t = state.players[player].tactics
    const k = Math.min(n, t.deck.length - (state.mesa ? t.toPick ?? 0 : 0))
    if (k <= 0) return
    if (state.mesa) { t.toPick = (t.toPick ?? 0) + k; return }
    t.hand.push(...t.deck.splice(0, k))
}
