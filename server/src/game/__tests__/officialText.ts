// Lectura de la copia de texto de la web oficial (docs/oficial/units.txt y tactics.txt)
// para comparar nombres, textos, rasgos y firmas con los datos del juego.
import fs from 'fs'
import path from 'path'

const DOCS = path.resolve(__dirname, '../../../../docs/oficial')

export interface OfficialUnit {
    cardId: string
    name: string
    hp: number
    vp: number
    tl: number
    signature: string
    traits: string[]
    weapons: { name: string; effect: string; crit: string; area: boolean }[]
    abilities: { name: string; effect: string }[]
}

export interface OfficialTactic {
    cardId: string
    name: string
    type: string
    signature: string
    traits: string[]
    effect: string
    crit: string
}

const clean = (s: string) => (s === '-' ? '' : s.trim())

export function officialUnits(): OfficialUnit[] {
    const txt = fs.readFileSync(path.join(DOCS, 'units.txt'), 'utf8').replace(/\r/g, '')
    return txt.split(/^=+$/m).map(b => b.split('\n').map(l => l.trim()).filter(Boolean)).filter(l => l.length > 5).map(lines => {
        const at = (label: string, from = 0) => lines.indexOf(label, from)
        const after = (label: string) => lines[at(label) + 1]
        const u: OfficialUnit = {
            cardId: lines[0], name: lines[lines.indexOf('Card') + 1],
            hp: Number(after('HP')), vp: Number(after('VP')), tl: Number(after('TL')),
            signature: after('Signature Tag'), traits: [], weapons: [], abilities: [],
        }
        let i = at('Trait') + 1
        while (i < lines.length && !/^(Weapon \d|Ability\d)/.test(lines[i]) && lines[i] !== 'Where to get it') u.traits.push(lines[i++])
        while (i < lines.length && lines[i] !== 'Where to get it') {
            const head = lines[i]
            if (/^Weapon \d/.test(head)) {
                // Weapon N / nombre / Effect / texto / Critical / texto / [AoE Pattern]
                const w = { name: lines[i + 1], effect: clean(lines[i + 3]), crit: clean(lines[i + 5]), area: lines[i + 6] === 'AoE Pattern' }
                u.weapons.push(w)
                i += w.area ? 7 : 6
            } else if (/^Ability\d/.test(head)) {
                u.abilities.push({ name: lines[i + 1], effect: clean(lines[i + 3]) })
                i += 4
            } else i++
        }
        return u
    })
}

export function officialTactics(): OfficialTactic[] {
    const txt = fs.readFileSync(path.join(DOCS, 'tactics.txt'), 'utf8').replace(/\r/g, '')
    const lines = txt.split('\n').map(l => l.trim()).filter(Boolean)
    const out: OfficialTactic[] = []
    for (let i = 0; i < lines.length; i++) {
        if (!/^[A-Z]{2}\d{2}-T\d{2}$/.test(lines[i])) continue
        const end = lines.indexOf('Where to get it', i)
        const block = lines.slice(i, end)
        const after = (label: string) => block[block.indexOf(label) + 1]
        const ti = block.indexOf('Trait'), ei = block.indexOf('Effect'), ci = block.indexOf('Critical')
        out.push({
            cardId: block[0], name: block[1], type: after('Effect Type'), signature: clean(after('Signature Tag')),
            traits: block.slice(ti + 1, ei).filter(t => t !== '-'),
            effect: block.slice(ei + 1, ci).join('\n'), crit: clean(block.slice(ci + 1).join(' ')),
        })
        i = end
    }
    return out
}
