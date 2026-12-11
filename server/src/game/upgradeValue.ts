// Cuánto le sirve a cada unidad cada Upgrade (en VP equivalentes), medido con las
// mismas reglas de ataque del motor (getAttackModifiers, isHit) sobre una copia de la
// unidad sin posición ni estados, para que dependa solo de la carta y sus Upgrades:
//   • ataque: daño esperado del mejor arma (Strength Upgrades, [Strength +1] por cada
//     Speed del Delta Plus, umbrales de "2 o más Upgrades", [Damage +1] por Upgrade en
//     los críticos del Unicorn y del Torohachi…);
//   • Speed: +1 al Advance, y Hover si alguna habilidad lo da con Upgrades (Jet Through);
//   • Shield: daño que evita (boca abajo vale menos);
//   • Psycho-Frame Synchrony: cada Strength da dados a otro atacante.
// Lo usan la evaluación del táctico (los Upgrades valen según quién los lleva), Material
// Transfer y el planificador (qué Upgrade recoger, a quién acercarse para repartirlos).
import type { GameState, Unit, Upgrade } from '../types'
import { getAttackModifiers } from './effects'
import { isHit } from './combat'
import { upgradeCount, hasHover } from './queries'

export type UpgradeKind = 'attack' | 'movement' | 'shield'
export const UPGRADE_KINDS: UpgradeKind[] = ['attack', 'movement', 'shield']

const DMG = 1            // por punto de daño esperado de un ataque
const SPEED = 0.55       // por hex más de Advance
const HOVER = 0.6
const SHIELD = 0.7, SHIELD_DOWN = 0.4
const PSYCHO = 0.35      // por Strength Upgrade con Psycho-Frame Synchrony
const ENERGY = 0.5
const CRIT_EFFECT = 0.6    // un crítico que no es daño (Slow, Push, Disarm…)

const cache = new Map<string, number>()

// Interruptor para comparar en npm run duelo (--ua 0 / --ub 0): apagado, cada Upgrade vale lo
// mismo en cualquier unidad (como antes), sin Material Transfer ni movimientos de aliados
let AFFINITY = true
export function setUpgradeAffinity(on: boolean): void { AFFINITY = on }
export const upgradeAffinityOn = () => AFFINITY

// Daño esperado del mejor arma de la unidad tal como está (sin bonos de la activación)
function offense(unit: Unit): number {
    const probe = { units: { [unit.id]: unit }, board: {}, activation: null, rws: {}, tokens: {} } as unknown as GameState
    let best = 0
    for (const w of unit.weapons) {
        const mods = getAttackModifiers(probe, unit.id, w.name, null)
        const e = w.effectData
        let dice = w.strength + mods.strengthBonus
        if (e?.type === 'strength_per_upgrade') dice += upgradeCount(unit, (e.upgradeType ?? 'any') as UpgradeKind | 'any')
        dice = Math.max(0, dice)
        const acc = mods.accuracyBonus + (e?.type === 'accuracy_bonus' ? e.amount ?? 1 : 0)
        let hits = 0
        for (let r = 1; r <= 10; r++) if (isHit(r, acc, mods.critThreshold)) hits++
        let p = hits / 10
        if (mods.rerollMisses) p += (1 - p) * p * Math.min(1, mods.rerollMisses / Math.max(1, dice))
        const pc = Math.max(0, (11 - mods.critThreshold) / 10)
        const critChance = 1 - (1 - pc) ** dice
        const c = w.critData
        let critBonus = 0
        if (c?.type === 'bonus_damage') critBonus = c.amount ?? 0
        if (c?.type === 'damage_per_upgrade') {
            const n = c.upgradeType && c.upgradeType !== 'any' && c.upgradeType !== 'energy' ? upgradeCount(unit, c.upgradeType) : unit.upgrades.length
            critBonus = Math.min(n, c.max ?? 4)
        } else if (c && c.type !== 'bonus_damage') critBonus = CRIT_EFFECT   // estados, empujes…: algo valen
        best = Math.max(best, dice * p + critChance * critBonus)
    }
    return best
}

function rawWorth(unit: Unit, ups: Upgrade[]): number {
    const u: Unit = { ...unit, upgrades: ups, position: null, currentHp: unit.maxHp, statusEffects: [], energy: 0 }
    let v = DMG * offense(u)
    v += SPEED * upgradeCount(u, 'movement')
    if (hasHover(u)) v += HOVER
    for (const x of ups) {
        if (x.type === 'shield') v += (x.active === false ? SHIELD_DOWN : SHIELD) * (x.value || 1)
        if (x.type === 'energy') v += ENERGY * (x.value || 1)
    }
    if (unit.abilities.some(a => a.abilityData?.type === 'psycho_frame')) v += PSYCHO * upgradeCount(u, 'attack')
    return v
}

const sig = (ups: Upgrade[]) => ups.map(x => `${x.type}${x.value || 1}${x.active === false ? '-' : ''}`).sort().join(',')

// Lo que valen para la unidad estos Upgrades (por defecto los suyos), frente a no tener ninguno
export function upgradeWorth(unit: Unit, ups: Upgrade[] = unit.upgrades): number {
    if (ups.length === 0) return 0
    if (!AFFINITY) return ups.reduce((n, x) => n + (x.type === 'shield' && x.active === false ? 0.4 : 0.7), 0)
    const key = `${unit.cardId}|${sig(ups)}`
    let v = cache.get(key)
    if (v === undefined) {
        v = rawWorth(unit, ups) - rawWorth(unit, [])
        cache.set(key, v)
    }
    return v
}

const fresh = (kind: UpgradeKind): Upgrade => kind === 'shield' ? { type: 'shield', value: 1, active: true } : { type: kind, value: 1 }

// Lo que gana la unidad con un Upgrade más de este tipo
export function upgradeGain(unit: Unit, kind: UpgradeKind | 'energy'): number {
    if (kind === 'energy') return ENERGY
    return upgradeWorth(unit, [...unit.upgrades, fresh(kind)]) - upgradeWorth(unit)
}

// Tabla de la escuadra: lo que gana cada unidad con el primer Upgrade de cada tipo
export function upgradeProfile(unit: Unit): Record<UpgradeKind, number> {
    const base: Unit = { ...unit, upgrades: [] }
    return { attack: upgradeGain(base, 'attack'), movement: upgradeGain(base, 'movement'), shield: upgradeGain(base, 'shield') }
}

// Material Transfer: todos los repartos distintos de los Upgrades de las dos unidades
// (lo que cuenta es cuántos de cada tipo acaba teniendo cada una). Devuelve, para cada
// reparto, la lista 'self' | 'ally' por Upgrade (en el orden de redistribute: primero los
// de `self`), ordenados de mejor a peor por el valor total para las dos.
export function upgradeSplits(self: Unit, ally: Unit, limit = 60): { choices: string[]; gain: number }[] {
    const all = [...self.upgrades, ...ally.upgrades]
    if (all.length === 0 || !AFFINITY) return []
    const groups = new Map<string, number[]>()
    all.forEach((u, i) => {
        const k = `${u.type}${u.value || 1}${u.active === false ? '-' : ''}`
        groups.set(k, [...(groups.get(k) ?? []), i])
    })
    const current = upgradeWorth(self) + upgradeWorth(ally)
    const out: { choices: string[]; gain: number }[] = []
    const lists = [...groups.values()]
    const rec = (gi: number, choices: string[]) => {
        if (out.length > 4000) return
        if (gi === lists.length) {
            const mine = all.filter((_, i) => choices[i] === 'self')
            const theirs = all.filter((_, i) => choices[i] === 'ally')
            // Las Shields que cambian de unidad se reactivan (Q&A 45)
            const up = (list: Upgrade[], idx: number[], fromSelf: boolean) => list.map((u, j) => {
                const wasSelf = idx[j] < self.upgrades.length
                return u.type === 'shield' && wasSelf !== fromSelf ? { ...u, active: true } : u
            })
            const mineIdx = all.map((_, i) => i).filter(i => choices[i] === 'self')
            const theirIdx = all.map((_, i) => i).filter(i => choices[i] === 'ally')
            const gain = upgradeWorth(self, up(mine, mineIdx, true)) + upgradeWorth(ally, up(theirs, theirIdx, false)) - current
            out.push({ choices: [...choices], gain })
            return
        }
        const idx = lists[gi]
        for (let k = 0; k <= idx.length; k++) {
            idx.forEach((i, j) => { choices[i] = j < k ? 'self' : 'ally' })
            rec(gi + 1, choices)
        }
    }
    rec(0, new Array(all.length).fill('self'))
    return out.sort((a, b) => b.gain - a.gain).slice(0, limit)
}
