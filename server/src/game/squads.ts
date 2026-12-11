// Escuadras predefinidas (unidades + mazo) para el bot, el self-play y las simulaciones:
// las 94 escuadras de la comunidad ALPHASIDE (server/data/squads/alphaside.json),
// todas legales con las reglas de construcción (test en engine.test.ts).
import fs from 'fs'
import path from 'path'

export interface PresetSquad { id: string; name: string; author?: string; units: string[]; cards: string[] }

let cache: PresetSquad[] | null = null
export function presetSquads(): PresetSquad[] {
    if (!cache) {
        const dir = path.join(__dirname, '../../data/squads')
        cache = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
            .flatMap(f => (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')).squads ?? []) as PresetSquad[])
    }
    return cache
}

export function randomPreset(rand: () => number = Math.random): PresetSquad {
    const all = presetSquads()
    return all[Math.floor(rand() * all.length)]
}
