// AUTO-GENERADO por scripts/sync-shared.mjs desde server/src — NO EDITAR AQUÍ.
import type { Timeline, TimelineSlot, TimelineToken, PlayerId } from '../types'

// ─── CREAR TIMELINE VACÍO ─────────────────────────────────────────────────────
export function createEmptyTimeline(): Timeline {
    const slots: TimelineSlot[] = []
    for (let i = 1; i <= 20; i++) {
        slots.push({ round: i, tokens: [] })
    }
    return { slots, currentRound: 1 }
}

// ─── COLOCAR TOKEN INICIAL ────────────────────────────────────────────────────
// Al inicio del juego cada unidad se coloca en su startingTl
// Si ya hay tokens en ese slot, el nuevo va DEBAJO (al final del array)
export function placeInitialToken(
    timeline: Timeline,
    token: TimelineToken,
    round: number
): Timeline {
    const slots = timeline.slots.map(slot => {
        if (slot.round !== round) return slot
        return { ...slot, tokens: [...slot.tokens, token] }
    })
    return { ...timeline, slots }
}

// ─── QUIÉN ACTIVA AHORA ───────────────────────────────────────────────────────
// Busca el slot con round más bajo que tenga tokens
// Devuelve el token que está en la cima (índice 0) de ese slot
export function getNextActivation(timeline: Timeline): TimelineToken | null {
    for (const slot of timeline.slots) {
        if (slot.tokens.length > 0) {
            return slot.tokens[0]
        }
    }
    return null  // no quedan tokens → fase terminada
}

// Devuelve el round del próximo token activo
export function getCurrentRound(timeline: Timeline): number | null {
    for (const slot of timeline.slots) {
        if (slot.tokens.length > 0) return slot.round
    }
    return null
}

// ─── AVANZAR TOKEN ────────────────────────────────────────────────────────────
// Cuando una unidad usa Attack / Dash / Energize / Rescue,
// su token avanza tlCost posiciones en el Timeline.
// Si el slot destino ya tiene tokens, el nuevo va DEBAJO de los existentes.
// Si pasa de round 20 → se descarta (la unidad no activa más en toda la partida)
// Rounds 1–10 = Fase 1, rounds 11–20 = Fase 2 (flujo continuo, sin reset)
export function advanceToken(
    timeline: Timeline,
    unitId: string,
    tlCost: number
): Timeline {
    // 1. Encontrar el slot actual del token
    let currentSlot: TimelineSlot | null = null
    let tokenIndex = -1

    for (const slot of timeline.slots) {
        const idx = slot.tokens.findIndex(t => t.unitId === unitId)
        if (idx !== -1) {
            currentSlot = slot
            tokenIndex = idx
            break
        }
    }

    if (!currentSlot || tokenIndex === -1) return timeline  // token no encontrado

    const token = currentSlot.tokens[tokenIndex]
    const newRound = currentSlot.round + tlCost

    // 2. Quitar el token del slot actual
    const slots = timeline.slots.map(slot => {
        if (slot.round !== currentSlot!.round) return slot
        return {
            ...slot,
            tokens: slot.tokens.filter((_, i) => i !== tokenIndex)
        }
    })

    // 3. Si newRound > 20, el token se descarta definitivamente
    if (newRound > 20) {
        return { ...timeline, slots }
    }

    // 4. Colocar el token en el nuevo slot (debajo de los existentes)
    const finalSlots = slots.map(slot => {
        if (slot.round !== newRound) return slot
        return { ...slot, tokens: [...slot.tokens, token] }
    })

    return { ...timeline, slots: finalSlots }
}

// ─── RETROCEDER TOKEN ─────────────────────────────────────────────────────────
// Efectos que "mueven hacia atrás" una ficha en el Timeline (Q&A 2, 22 y 28):
// nunca antes de la ronda actual, y en el slot destino va DEBAJO de las que haya
// (igual que al avanzar). Ninguna carta publicada lo usa todavía.
export function retreatToken(
    timeline: Timeline,
    unitId: string,
    amount: number,
    currentRound: number,
): Timeline {
    const slot = timeline.slots.find(s => s.tokens.some(t => t.unitId === unitId))
    if (!slot || amount <= 0) return timeline
    const target = Math.max(currentRound, slot.round - amount)
    if (target === slot.round) return timeline
    const token = slot.tokens.find(t => t.unitId === unitId)!
    return {
        ...timeline,
        slots: timeline.slots.map(s =>
            s.round === slot.round ? { ...s, tokens: s.tokens.filter(t => t.unitId !== unitId) }
                : s.round === target ? { ...s, tokens: [...s.tokens, token] }
                    : s),
    }
}

// ─── AVANZAR TOKEN AL SER DERROTADO ──────────────────────────────────────────
// Cuando una unidad es derrotada su token avanza +2
export function advanceTokenOnDefeat(
    timeline: Timeline,
    unitId: string
): Timeline {
    return advanceToken(timeline, unitId, 2)
}

// ─── RESOLVER DESEMPATE ───────────────────────────────────────────────────────
// Si dos tokens del mismo round son de jugadores distintos,
// activa primero el jugador que NO actuó en el turno anterior.
// Devuelve el playerId que debe activar primero.
export function resolveInitiativeTie(
    slot: TimelineSlot,
    lastActivePlayer: PlayerId | null
): PlayerId {
    const players = slot.tokens.map(t => t.playerId)
    const bothPresent = players.includes('player1') && players.includes('player2')

    if (!bothPresent) {
        return slot.tokens[0].playerId
    }

    // El que NO actuó último va primero
    if (lastActivePlayer === 'player1') return 'player2'
    if (lastActivePlayer === 'player2') return 'player1'

    // Si nadie ha actuado aún, player1 va primero
    return 'player1'
}

// ─── REORDENAR SLOT POR DESEMPATE ─────────────────────────────────────────────
// Intercala tokens de ambos jugadores: first[0], second[0], first[1], second[1]...
// El jugador que NO actuó último va primero.
export function reorderSlotForTie(
    timeline: Timeline,
    round: number,
    lastActivePlayer: PlayerId | null
): Timeline {
    const slots = timeline.slots.map(slot => {
        if (slot.round !== round) return slot

        const hasP1 = slot.tokens.some(t => t.playerId === 'player1')
        const hasP2 = slot.tokens.some(t => t.playerId === 'player2')

        if (!hasP1 || !hasP2) return slot  // solo un jugador, no reordenar

        const firstPlayer = resolveInitiativeTie(slot, lastActivePlayer)
        const secondPlayer: PlayerId = firstPlayer === 'player1' ? 'player2' : 'player1'

        const first = slot.tokens.filter(t => t.playerId === firstPlayer)
        const second = slot.tokens.filter(t => t.playerId === secondPlayer)

        // Intercalar: first[0], second[0], first[1], second[1], ...
        const interleaved: TimelineToken[] = []
        const maxLen = Math.max(first.length, second.length)
        for (let i = 0; i < maxLen; i++) {
            if (i < first.length) interleaved.push(first[i])
            if (i < second.length) interleaved.push(second[i])
        }

        return { ...slot, tokens: interleaved }
    })

    return { ...timeline, slots }
}

// ─── REORDENAR TOKENS PROPIOS EN UN SLOT (fase de setup) ─────────────────────
// El jugador elige el orden de activación de sus propias unidades dentro de un slot
export function reorderSlotTokens(
    timeline: Timeline,
    slotRound: number,
    playerId: PlayerId,
    unitIds: string[]
): Timeline {
    return {
        ...timeline,
        slots: timeline.slots.map(slot => {
            if (slot.round !== slotRound) return slot
            const myTokens = slot.tokens.filter(t => t.playerId === playerId)
            const orderedMine = unitIds
                .map(uid => myTokens.find(t => t.unitId === uid))
                .filter((t): t is TimelineToken => t !== undefined)
            if (orderedMine.length !== myTokens.length) return slot // orden inválido
            let ptr = 0
            return { ...slot, tokens: slot.tokens.map(t => t.playerId !== playerId ? t : orderedMine[ptr++]) }
        })
    }
}

// ─── HELPERS DE CONSULTA ──────────────────────────────────────────────────────

// ¿En qué round está el token de una unidad?
// Quita la ficha de una unidad del Timeline (Reinforcement derrotado)
export function removeToken(timeline: Timeline, unitId: string): Timeline {
  return { ...timeline, slots: timeline.slots.map(sl => ({ ...sl, tokens: sl.tokens.filter(t => t.unitId !== unitId) })) }
}

export function getUnitRound(timeline: Timeline, unitId: string): number | null {
    for (const slot of timeline.slots) {
        if (slot.tokens.some(t => t.unitId === unitId)) {
            return slot.round
        }
    }
    return null  // unidad derrotada o fuera de la fase
}

// ¿Tiene una unidad token en el Timeline? (si no, está derrotada o esperando fase 2)
export function unitHasToken(timeline: Timeline, unitId: string): boolean {
    return getUnitRound(timeline, unitId) !== null
}

// Todos los tokens de un jugador en el Timeline
export function getPlayerTokens(
    timeline: Timeline,
    playerId: PlayerId
): { unitId: string; round: number }[] {
    const result: { unitId: string; round: number }[] = []
    for (const slot of timeline.slots) {
        for (const token of slot.tokens) {
            if (token.playerId === playerId) {
                result.push({ unitId: token.unitId, round: slot.round })
            }
        }
    }
    return result
}