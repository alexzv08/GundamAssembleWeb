// Los datos del juego contra la copia de texto de la web oficial (docs/oficial):
// nombres, textos de armas, críticos y habilidades, rasgos, firmas y valores.
// Los números de las armas y los tipos de habilidad salen de las cartas impresas
// (fixtures/official_unit_cards.json, en engine.test.ts).
import { describe, it, expect } from 'vitest'
import { officialUnits, officialTactics } from './officialText'
import { loadUnitCatalog, loadTacticsCatalog } from '../catalog'

const norm = (s?: string) => (s ?? '').replace(/,(?=\S)/g, ', ').replace(/\s+/g, ' ').trim()

// Diferencias conocidas entre la web y la carta impresa (manda la carta)
const WEB_ERRATA: Record<string, string> = {
    // La web añade Challenge al Guncannon; la carta impresa solo tiene Stunning Shot y Firing Line
    'PA01-U02': 'Challenge',
}

// Unidades y cartas que la web ya tiene pero el juego todavía no
const PENDING_SETS: string[] = []

describe('Unidades contra la web oficial', () => {
    const lib = loadUnitCatalog()
    const units = officialUnits()

    it('la copia de la web se lee entera', () => {
        expect(units.length).toBeGreaterThanOrEqual(28)
        expect(units.every(u => u.weapons.length > 0 && u.abilities.length > 0)).toBe(true)
    })

    for (const o of units) {
        if (PENDING_SETS.some(s => o.cardId.startsWith(s))) continue
        it(`${o.cardId} ${o.name}`, () => {
            const u = lib.find(c => c.cardId === o.cardId)
            expect(u, 'falta en unit_library.json').toBeDefined()
            if (!u) return
            expect(norm(o.name).startsWith(norm(u.name))).toBe(true)
            // Zeong Head no tiene TL ("-"): usa la ficha de Zeong
            expect({ hp: u.hp, vp: u.vp, tl: Number.isNaN(o.tl) ? NaN : u.tl }).toEqual({ hp: o.hp, vp: o.vp, tl: o.tl })
            expect(u.signature).toBe(o.signature)
            expect(u.traits).toEqual(o.traits)
            expect(u.weapons.map(w => ({ name: w.name, effect: norm(w.effect), crit: norm(w.crit), area: !!w.area })))
                .toEqual(o.weapons.map(w => ({ name: w.name, effect: norm(w.effect), crit: norm(w.crit), area: w.area })))
            const official = o.abilities.filter(a => a.name !== WEB_ERRATA[o.cardId])
            expect(u.abilities.map(a => ({ name: a.name, effect: norm(a.effect) })))
                .toEqual(official.map(a => ({ name: a.name, effect: norm(a.effect) })))
        })
    }

    it('las unidades oficiales del juego están todas en la web', () => {
        // Los Reinforcement están en "otras cartas"
        const ids = new Set([...units.map(u => u.cardId), 'DX01-U05A', 'DX01-U11A'])
        expect(lib.filter(c => !c.cardId.startsWith('DM') && !ids.has(c.cardId)).map(c => c.cardId)).toEqual([])
    })
})

describe('Cartas de Tactics contra la web oficial', () => {
    const lib = loadTacticsCatalog()
    const cards = officialTactics()

    it('la copia de la web se lee entera', () => {
        expect(cards.length).toBeGreaterThanOrEqual(81)
    })

    for (const o of cards) {
        if (PENDING_SETS.some(s => o.cardId.startsWith(s))) continue
        it(`${o.cardId} ${o.name}`, () => {
            const c = lib.find(k => k.id === o.cardId)
            expect(c, 'falta en card_library.json').toBeDefined()
            if (!c) return
            expect(c.source).toBe('oficial')
            expect(c.name).toBe(o.name)
            expect(c.type).toBe(o.type.toLowerCase())
            expect(c.signature ?? '').toBe(o.signature)
            expect(c.faction ? [c.faction] : []).toEqual(o.traits)
            if (c.weapon) {
                // La web da el nombre del arma y su efecto; el juego guarda el arma aparte
                const [weaponName, ...rest] = o.effect.split('\n')
                expect(c.weapon?.name).toBe(`${o.name} (${weaponName})`)
                const effect = norm(rest.join(' ').replace(/^-$/, ''))
                if (effect) expect(norm(c.effect).startsWith(effect)).toBe(true)
            } else {
                expect(norm(c.effect)).toBe(norm(o.effect))
            }
        })
    }
})
