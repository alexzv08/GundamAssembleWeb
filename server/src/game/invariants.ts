// Invariantes del estado de una partida: lo que debe cumplirse siempre tras
// cualquier acción. Los usan el self-play y los tests (invariants.test.ts).
// Devuelve la lista de problemas encontrados (vacía si el estado es coherente).
import type { GameState } from '../types'
import { hexKey } from './hexGrid'

export function checkInvariants(s: GameState, cardTotals?: Record<string, number>): string[] {
    const out: string[] = []
    const units = Object.values(s.units)
    // Unidad sobre una Base ocupada que aún debe hacer Advance (despliegue): no ocupa el hex
    const deploying = s.activation?.mustAdvance ? s.activation.unitId : null

    for (const u of units) {
        if (u.position) {
            const hex = s.board[hexKey(u.position)]
            if (!hex) out.push(`${u.id} está fuera del tablero`)
            else if (hex.occupiedBy !== u.id && u.id !== deploying) out.push(`${u.id} no ocupa su hex ${hexKey(u.position)}`)
            if (hex?.terrain === 'impassable') out.push(`${u.id} está en un hex Impassable`)
            if (hex?.garrisonToken) out.push(`${u.id} comparte hex con una Garrison`)
            if (u.currentHp < 1 || u.currentHp > u.maxHp) out.push(`HP inválido para ${u.id}: ${u.currentHp}/${u.maxHp}`)
        } else {
            if (u.currentHp !== u.maxHp) out.push(`${u.id} está en la Reserva sin todo el HP`)
            if (u.statusEffects.length) out.push(`${u.id} está en la Reserva con estados`)
        }
        if (!Number.isInteger(u.energy) || u.energy < 0) out.push(`Energy inválida para ${u.id}: ${u.energy}`)
        if (new Set(u.statusEffects.map(e => e.type)).size !== u.statusEffects.length) out.push(`${u.id} tiene un estado repetido`)
        if (u.upgrades.some(x => !['attack', 'movement', 'shield'].includes(x.type))) out.push(`${u.id} tiene una Upgrade desconocida`)
    }

    for (const [key, hex] of Object.entries(s.board)) {
        if (hex.occupiedBy && s.units[hex.occupiedBy]?.position && hexKey(s.units[hex.occupiedBy].position!) !== key) {
            out.push(`El hex ${key} apunta a ${hex.occupiedBy}, que está en otro sitio`)
        }
        if (hex.occupiedBy && !s.units[hex.occupiedBy]?.position) out.push(`El hex ${key} apunta a ${hex.occupiedBy}, que está en la Reserva`)
    }

    const rwsHexes = new Set<string>()
    for (const r of Object.values(s.rws ?? {})) {
        if (!r.position) continue
        const key = hexKey(r.position)
        if (rwsHexes.has(key)) out.push(`Dos RWS en ${key}`)
        rwsHexes.add(key)
        if (s.board[key]?.occupiedBy || s.board[key]?.garrisonToken) out.push(`RWS ${r.id} comparte hex`)
        if (!s.units[r.ownerUnitId]?.position) out.push(`RWS ${r.id} en el tablero sin su unidad`)
    }

    // Cada unidad tiene como mucho una ficha en el Timeline (las que pasan de la ronda 20 se descartan)
    const tokens = new Map<string, number>()
    for (const slot of s.timeline.slots) for (const t of slot.tokens) tokens.set(t.unitId, (tokens.get(t.unitId) ?? 0) + 1)
    for (const [id, n] of tokens) {
        if (n > 1) out.push(`${id} tiene ${n} fichas en el Timeline`)
        if (!s.units[id]) out.push(`Ficha de una unidad que no existe: ${id}`)
    }

    for (const p of ['player1', 'player2'] as const) {
        const pl = s.players[p]
        if (pl.vp < 0) out.push(`VP negativos para ${p}`)
        const t = pl.tactics
        const n = t.deck.length + t.hand.length + t.discarded.length
        if (cardTotals && cardTotals[p] !== undefined && n !== cardTotals[p]) out.push(`${p} tiene ${n} cartas entre mazo, mano y descarte (debería tener ${cardTotals[p]})`)
    }

    if (s.phase === 'phase1' || s.phase === 'phase2') {
        if (s.activation && s.activation.unitId !== s.activeUnitId) out.push('La activación no es de la unidad activa')
        if (s.activeUnitId && s.units[s.activeUnitId]?.playerId !== s.activePlayerId) out.push('La unidad activa no es del jugador activo')
    }
    if (s.pendingResponse && !['player1', 'player2'].includes(s.pendingResponse.forPlayerId)) out.push('Ventana de Response sin jugador')
    return out
}

export function cardTotals(s: GameState): Record<string, number> {
    const n = (p: 'player1' | 'player2') => { const t = s.players[p].tactics; return t.deck.length + t.hand.length + t.discarded.length }
    return { player1: n('player1'), player2: n('player2') }
}
