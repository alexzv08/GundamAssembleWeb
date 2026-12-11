// Tabla de lo que gana cada unidad con su primer Upgrade de cada tipo (npx tsx scripts/upgrade-profile.ts)
import { loadUnitCatalog, buildUnit } from '../src/game/catalog'
import { upgradeProfile, upgradeWorth } from '../src/game/upgradeValue'

const f = (n: number) => n.toFixed(2).padStart(6)
console.log('unidad'.padEnd(34), 'Strength', '  Speed', ' Shield', '  2×Str', '  2×Spd')
for (const c of loadUnitCatalog()) {
    if (c.set === 'DEMO' || (c as { source?: string }).source === 'demo') continue
    const u = buildUnit(c, 'player1', 1)
    const p = upgradeProfile(u)
    const two = (t: 'attack' | 'movement') => upgradeWorth(u, [{ type: t, value: 1 }, { type: t, value: 1 }])
    console.log(`${c.cardId} ${c.name}`.slice(0, 34).padEnd(34), f(p.attack), ' ', f(p.movement), f(p.shield), ' ', f(two('attack')), f(two('movement')))
}
