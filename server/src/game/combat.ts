// Resolución de un ataque según "Attack Timing and Responses" (Core Rulebook v1.2):
//  1-3. Declarar, comprobar alcance/LoS (lo hace el llamador) y pagar TL.
//  4.   Efectos "Before Attack Roll" (p.ej. Pull) y ventana de Response.
//  5.   Tirar tantos d10 como Strength (arma + modificadores).
//  6.   Ventana de Response "After Attack Roll"; Disarm: se repiten los impactos
//       y no hay efectos de crit.
//  7.   Efectos de crítico (una sola vez por ataque).
//  8.   Daño = impactos (+ Damage+X − reducciones) − Shields; Fracture; derrota.
//  9.   Efectos "After Combat Damage" y su ventana de Response.
// En cada ventana responde primero el atacante y después el defensor. El
// ataque queda guardado en `state.pendingAttack` mientras una ventana está
// abierta y se reanuda con `closeResponseWindow`.
// Precisión: cada punto de Accuracy suma/resta al valor del dado, salvo 1 (fallo
// siempre) y 9-10 (crit siempre). Impacta con 4 o más.
// MUTA `state` (el llamador clona).
import type { AreaAim } from '../types'
import type {
    GameState, AttackReport, Weapon, WeaponEffect, PlayerId, PendingAttack, PendingResponse, TacticsCard, ResponseTrigger, AttackPreview,
} from '../types'
import type { CardEffect } from '../types/tactics'
import { hexKey, keyToHex, gridDistance, getReachableHexes } from './hexGrid'
import {
    terrainAccuracy, targetAt, enemiesAdjacentTo, upgradeCount, moveOptionsFor, attackTargets, otherPlayer, resolveAim,
    attackDefenders, canPlayResponseCard, checkAttackTargetWith, rwsAdjacentTo, alliedRws, challengeOptions, protectiveShooters, withinRange, type TargetRef,
    enemyMoveResponders,
} from './queries'
import { damageUnit, destroyGarrison, destroyRws, damageAt, forceMove, pushLog, drawTactics } from './damage'
import { unitEndedMovement } from './tokens'
import { getAttackModifiers, addStatus, destroyUpgrade, gainUpgrade, useResponseAbility, hasAbilityType } from './effects'
import { responseAbilityOptionsFor } from './queries'
import type { ResponseAbilityOption } from '../types'
import { advanceToken } from './timeline'
import { captureObjective } from './victory'

export { NeedDice, rollMany, type Rng } from './dice'
import { rollMany, type Rng } from './dice'

// Avisa de cuántos dados va a pedir el código que sigue (tiradas de uno en uno)
function needDice(rng: Rng, n: number, reason: string, player?: PlayerId): void {
    if (n > 0) rng.need?.(n, reason, player)
}

export function rollD10(): number {
    return Math.floor(Math.random() * 10) + 1
}

export function isHit(roll: number, accuracy: number, critThreshold: number): boolean {
    if (roll === 1) return false
    if (roll >= critThreshold) return true
    return roll + accuracy >= 4
}

// ─── PREVISIÓN ────────────────────────────────────────────────────────────────
// Lo que el atacante puede esperar antes de confirmar: mismos dados, Accuracy y
// umbral de crítico que usará la resolución real. No cuenta las Response (cartas
// ni habilidades con coste de Energy) porque aún no se han decidido. No muta.
export function previewAttack(state: GameState, attackerId: string, weapon: Weapon, targetKey: string, aim?: AreaAim): AttackPreview | null {
    const attacker = state.units[attackerId]
    if (!attacker?.position) return null
    const primary = targetAt(state, targetKey, attacker.playerId)
    if (!primary) return null
    const mods = getAttackModifiers(state, attackerId, weapon.name, primary.kind === 'unit' ? primary.id : null)
    const effect = weapon.effectData
    let dice = weapon.strength + mods.strengthBonus
    if (effect?.type === 'strength_per_upgrade') dice += upgradeCount(attacker, (effect.upgradeType ?? 'any') as 'attack' | 'movement' | 'shield' | 'any')
    if (effect?.type === 'strength_per_ally') dice += (effect.amount ?? 2) * nearbyAllyUnits(state, attackerId, effect.max ?? 3).length
    if (state.activation?.unitId === attackerId) dice += state.activation.nextAttackStrength ?? 0
    if (effect?.type === 'strength_per_rws_adjacent') dice += rwsAdjacentTo(state, targetKey, attacker.playerId).length * (effect.amount ?? 1)
    dice += targetStrengthBonus(state, weapon, primary.kind === 'unit' ? primary.id : null)
    dice = Math.max(0, dice)
    const terrain = terrainAccuracy(state.board, attacker.position, keyToHex(targetKey))
    const corax = rwsAdjacentTo(state, targetKey, attacker.playerId, 'corax').length > 0 ? 1 : 0
    const accuracy = mods.accuracyBonus + terrain + corax + weaponAccuracy(weapon)
    const crit = mods.critThreshold
    let hits = 0
    for (let r = 1; r <= 10; r++) if (isHit(r, accuracy, crit)) hits++
    const p = hits / 10
    const pc = Math.max(0, (11 - crit) / 10)
    const target = primary.kind === 'unit' ? state.units[primary.id] : null
    const shields = target ? target.upgrades.filter(u => u.type === 'shield' && u.active !== false).reduce((n, u) => n + (u.value ?? 1), 0) : 0
    const damageBonus = (state.activation?.unitId === attackerId ? state.activation.damageBonus : 0)
    const hp = target ? target.currentHp : 1
    // Probabilidad de derrotarlo: P(impactos + bonus − Shields ≥ HP), binomial exacta
    let kill = 0, comb = 1
    for (let k = 0; k <= dice; k++) {
        if (k > 0) comb = comb * (dice - k + 1) / k
        if (Math.max(0, k + damageBonus - shields) >= hp) kill += comb * p ** k * (1 - p) ** (dice - k)
    }
    return {
        dice, accuracy, critThreshold: crit, hitChance: p,
        expectedHits: dice * p, critChance: 1 - (1 - pc) ** dice,
        shields, damageBonus, expectedDamage: Math.max(0, dice * p + damageBonus - shields),
        killChance: target ? kill : 0,
        targets: attackTargets(state, attackerId, weapon, targetKey, aim).length,
    }
}

function isCritEffect(e: WeaponEffect | null | undefined, timing: 'roll' | 'damage'): boolean {
    if (!e) return false
    const afterDamage = e.trigger === 'after_combat_damage'
    return timing === 'damage' ? afterDamage : !afterDamage
}

function refs(state: GameState, pa: PendingAttack): TargetRef[] {
    const player = state.units[pa.attackerId].playerId
    return pa.targetKeys.map(k => targetAt(state, k, player)).filter((t): t is TargetRef => t !== null)
}

function accuracyFor(state: GameState, pa: PendingAttack, key: string): number {
    const attacker = state.units[pa.attackerId]
    const primary = targetAt(state, pa.primaryKey, attacker.playerId)
    const mods = getAttackModifiers(state, pa.attackerId, pa.weapon.name, primary?.kind === 'unit' ? primary.id : null)
    const terrain = attacker.position ? terrainAccuracy(state.board, attacker.position, keyToHex(key)) : 0
    // Corax "Hold In Position": aliados +1 Accuracy contra enemigos adyacentes a ella
    const corax = rwsAdjacentTo(state, key, attacker.playerId, 'corax').length > 0 ? 1 : 0
    return mods.accuracyBonus + pa.bonusAccuracy + terrain + corax + weaponAccuracy(pa.weapon)
}

// [Accuracy +N] del arma (Beam Spray Gun, Head Mega Particle Cannon)
function weaponAccuracy(weapon: Weapon): number {
    return weapon.effectData?.type === 'accuracy_bonus' ? weapon.effectData.amount ?? 1 : 0
}

// Strength del arma según el objetivo: Hyper Bazooka (enemigos de 9 VP o más) y
// Twin Mega Particle Gun (Carriers)
function targetStrengthBonus(state: GameState, weapon: Weapon, targetId: string | null): number {
    const e = weapon.effectData
    const t = targetId ? state.units[targetId] : null
    if (!e || !t) return 0
    if (e.type === 'strength_vs_vp' && t.vp >= (e.threshold ?? 9)) return e.amount ?? 3
    if (e.type === 'strength_vs_carrier' && t.traits.includes('Carrier')) return e.amount ?? 3
    return 0
}

export function primaryAccuracy(state: GameState): number {
    const pa = state.pendingAttack!
    return accuracyFor(state, pa, pa.primaryKey)
}

// ─── INICIO ───────────────────────────────────────────────────────────────────

export function startAttack(
    state: GameState, attackerId: string, weapon: Weapon, primaryKey: string, rng: Rng,
    opts: { isRepeat?: boolean; aim?: AreaAim; bonusStrength?: number; extraKeys?: string[] } = {},
): void {
    const attacker = state.units[attackerId]
    const player = attacker.playerId
    const effect = weapon.effectData
    let key = primaryKey

    // 4. Before Attack Roll del arma (Pull / Push al objetivo principal)
    const primary = targetAt(state, key, player)
    if (effect?.trigger === 'before_attack_roll' && primary?.kind === 'unit' && attacker.position &&
        (effect.type === 'pull' || effect.type === 'push')) {
        forceMove(state, hexKey(attacker.position), primary.id, effect.amount ?? 1, effect.type, player, attackerId)
        const moved = state.units[primary.id]
        if (moved?.position) key = hexKey(moved.position)
    }

    // Plantilla de área: la colocación elegida (o la mejor) queda fija para todo el ataque
    const aim = weapon.area && attacker.position ? resolveAim(state, attacker.position, weapon, key, opts.aim) : undefined
    state.pendingAttack = {
        attackerId, weapon, primaryKey: key, aim,
        targetKeys: [...attackTargets(state, attackerId, weapon, key, aim).map(t => t.key), ...(opts.extraKeys ?? [])],
        stage: 'before_roll', isRepeat: !!opts.isRepeat,
        bonusStrength: opts.bonusStrength ?? 0, bonusAccuracy: 0, bonusDamage: 0, reductions: {}, destroyTargetUpgrades: false,
        rolls: [], rerolled: [], disarmed: false, critThreshold: 9, queue: [], targetIds: [], damagedIds: [],
    }
    // Bonos "solo el siguiente ataque" de la activación (Systematic Elimination)
    const act = state.activation
    if (act?.unitId === attackerId && act.nextAttackStrength) {
        state.pendingAttack.bonusStrength += act.nextAttackStrength
        act.nextAttackStrength = 0
    }
    if (!opts.isRepeat && openAttackWindows(state, 'before_attack_roll')) return
    continueAttack(state, rng)
}

// Avanza el ataque pendiente hasta la siguiente ventana de Response o hasta el final.
export function continueAttack(state: GameState, rng: Rng): void {
    const pa = state.pendingAttack
    if (!pa) return
    if (pa.stage === 'after_damage') {   // ya se cerraron las ventanas tras el daño
        state.pendingAttack = null
        return
    }
    if (pa.stage === 'before_roll') {
        rollDice(state, pa, rng)
        pa.stage = 'after_roll'
        if (!pa.isRepeat && openAttackWindows(state, 'after_attack_roll')) return
    }
    finishAttack(state, rng)
}

// ─── 5-6. TIRADA ──────────────────────────────────────────────────────────────

function rollDice(state: GameState, pa: PendingAttack, rng: Rng): void {
    const attacker = state.units[pa.attackerId]
    const weapon = pa.weapon
    const effect = weapon.effectData
    const primary = targetAt(state, pa.primaryKey, attacker.playerId)
    const mods = getAttackModifiers(state, pa.attackerId, weapon.name, primary?.kind === 'unit' ? primary.id : null)

    let strength = weapon.strength + mods.strengthBonus + pa.bonusStrength + targetStrengthBonus(state, weapon, primary?.kind === 'unit' ? primary.id : null)
    if (effect?.type === 'strength_per_upgrade') strength += upgradeCount(attacker, (effect.upgradeType ?? 'any') as 'attack' | 'movement' | 'shield' | 'any')
    const nearbyAllies = (range: number) => nearbyAllyUnits(state, pa.attackerId, range).length
    if (effect?.type === 'strength_per_ally') strength += (effect.amount ?? 2) * nearbyAllies(effect.max ?? 3)
    if (effect?.type === 'strength_per_rws_adjacent') strength += rwsAdjacentTo(state, pa.primaryKey, attacker.playerId).length * (effect.amount ?? 1)
    // (Psycho-Frame Synchrony y Coordinated Payload se suman a pa.bonusStrength si el jugador las usa)

    pa.rolls = rollMany(rng, Math.max(0, strength), `${attacker.name} ataca con ${pa.weapon.name}`, attacker.playerId)
    pa.critThreshold = mods.critThreshold
    const acc = accuracyFor(state, pa, pa.primaryKey)
    pa.accuracy = acc

    if (mods.rerollMisses > 0) {
        needDice(rng, Math.min(mods.rerollMisses, pa.rolls.filter(r => !isHit(r, acc, pa.critThreshold)).length), 'Repetir fallos', attacker.playerId)
        let left = mods.rerollMisses
        for (let i = 0; i < pa.rolls.length && left > 0; i++) {
            if (!isHit(pa.rolls[i], acc, pa.critThreshold)) { pa.rolls[i] = rng(); pa.rerolled.push(i); left-- }
        }
    }

    // Disarm se resuelve en finishAttack, tras las habilidades [After Attack Roll] del atacante
    pa.disarmed = attacker.statusEffects.some(e => e.type === 'disarm')
}

// ─── 6b-9. EFECTOS, DAÑO Y FINAL ─────────────────────────────────────────────

function finishAttack(state: GameState, rng: Rng): void {
    const pa = state.pendingAttack!
    const attacker = state.units[pa.attackerId]
    const player = attacker.playerId
    const weapon = pa.weapon
    const effect = weapon.effectData
    const crit = weapon.critData
    // (Inspiring Presence, Permet Burst y Toss Away se usan en la ventana [After Attack Roll]: applyResponseAbility)
    // 6a. Disarm (Q&A 35): después de las habilidades [After Attack Roll] del atacante
    //     se repiten todos los impactos y la unidad no puede hacer efectos de crítico.
    if (pa.disarmed) {
        const acc = accuracyFor(state, pa, pa.primaryKey)
        needDice(rng, pa.rolls.filter(r => isHit(r, acc, pa.critThreshold)).length, `${attacker.name} está Disarmed: repite los impactos`, player)
        for (let i = 0; i < pa.rolls.length; i++) {
            if (isHit(pa.rolls[i], acc, pa.critThreshold)) { pa.rolls[i] = rng(); pa.rerolled.push(i) }
        }
        attacker.statusEffects = attacker.statusEffects.filter(e => e.type !== 'disarm')
        pushLog(state, player, `${attacker.name} está Disarmed: repite sus impactos y no puede hacer críticos`, 'attack')
    }
    // 7. Crítico "Roll N additional dice" (los dados extra no vuelven a activar el crit, Q&A 13)
    if (!pa.disarmed && crit?.type === 'extra_dice' && pa.rolls.some(r => r >= pa.critThreshold)) {
        pa.rolls.push(...rollMany(rng, crit.amount ?? 2, `Crítico de ${weapon.name}: dados adicionales`, player))
    }
    const critTriggered = !pa.disarmed && pa.rolls.some(r => r >= pa.critThreshold)
    // Los objetivos se siguen por id: un Push / Pull durante el ataque no los quita (Q&A 23)
    const tracked = pa.targetKeys.map(k => targetAt(state, k, player)).filter((t): t is TargetRef => t !== null)
    const firstPrimary = targetAt(state, pa.primaryKey, player)
    if (firstPrimary && !tracked.some(t => t.id === firstPrimary.id)) tracked.unshift(firstPrimary)
    const relocate = (t: TargetRef): TargetRef | null => {
        if (t.kind === 'unit') { const p = state.units[t.id]?.position; return p ? { ...t, key: hexKey(p) } : null }
        if (t.kind === 'rws') { const p = state.rws[t.id]?.position; return p ? { ...t, key: hexKey(p) } : null }
        return state.board[t.key]?.garrisonToken?.id === t.id ? t : null
    }
    const follow = () => { const p = firstPrimary ? relocate(firstPrimary) : null; if (p) pa.primaryKey = p.key; return p }
    let primary = firstPrimary
    const primaryUnit = primary?.kind === 'unit' ? state.units[primary.id] : null

    // 6b. After Attack Roll del arma y de la activación
    if (primaryUnit) {
        if (effect?.trigger === 'after_attack_roll') applyOnTarget(state, pa.attackerId, primaryUnit.id, effect)
        if (state.activation?.unitId === pa.attackerId && state.activation.destroyUpgradeOnHit) destroyUpgrade(state, primaryUnit.id, 'any', 1)
    }
    if (pa.destroyTargetUpgrades) for (const t of refs(state, pa)) if (t.kind === 'unit') destroyUpgrade(state, t.id, 'any', 1)
    if (effect?.type === 'capture_objective_near_target') {
        const center = keyToHex(pa.primaryKey)
        for (const [k, h] of Object.entries(state.board)) {
            if (h.objectiveToken && gridDistance(h.coord, center) <= 1) captureObjective(state, k, player)
        }
    }
    follow()
    if (effect?.type === 'move_toward_target' && attacker.position) stepToward(state, pa.attackerId, pa.primaryKey, effect.amount ?? 1)

    // 7. Crit previo al daño
    primary = follow()
    if (critTriggered && crit && isCritEffect(crit, 'roll') && primary?.kind === 'unit') applyOnTarget(state, pa.attackerId, primary.id, crit)

    // 8. Daño
    const report: AttackReport = { attackerId: pa.attackerId, weaponName: weapon.name, rolls: [...pa.rolls], rerolled: pa.rerolled, targets: [] }
    const actBonus = state.activation?.unitId === pa.attackerId ? state.activation.damageBonus : 0
    const targets = tracked.map(relocate).filter((t): t is TargetRef => t !== null)
    for (const t of targets) {
        const acc = accuracyFor(state, pa, t.key)
        const hits = pa.rolls.filter(r => isHit(r, acc, pa.critThreshold)).length
        const crits = pa.rolls.filter(r => r >= pa.critThreshold).length
        if (t.kind === 'garrison') {
            const destroyed = hits > 0 && destroyGarrison(state, t.key, player)
            report.targets.push({ id: t.id, kind: 'garrison', hits, crits, damage: hits > 0 ? 1 : 0, defeated: destroyed })
            continue
        }
        if (t.kind === 'rws') {
            const destroyed = hits > 0 && destroyRws(state, t.id, player)
            report.targets.push({ id: t.id, kind: 'rws', hits, crits, damage: hits > 0 ? 1 : 0, defeated: destroyed })
            continue
        }
        // BIT Stave "Blocking BIT": los aliados adyacentes reciben −1 de daño de ataques enemigos
        const bits = rwsAdjacentTo(state, t.key, state.units[t.id].playerId, 'bit_stave').length
        let damage = hits
        if (hits > 0 || critTriggered) damage += bonusDamage(state, pa.attackerId, weapon, critTriggered, crits, t) + pa.bonusDamage + actBonus
        // Las reducciones de daño se aplican antes que los Shields
        damage = Math.max(0, damage - (pa.reductions[t.id] ?? 0) - bits)
        const { dealt, defeated } = damageUnit(state, t.id, damage, { combat: true, beforeDefeat: () => lastShooting(state, t.id, pa.attackerId, rng) })
        report.targets.push({ id: t.id, kind: 'unit', hits, crits, damage: dealt, defeated })
    }
    // Zeon Fortification: "if it survives this attack, it deals [Damage 2] to the attacker"
    for (const [id, n] of Object.entries(pa.retaliations ?? {})) {
        if (state.units[id]?.position && attacker.position) damageUnit(state, pa.attackerId, n, { source: id })
    }

    // 9. After Combat Damage
    const primaryId = primary?.kind === 'unit' ? primary.id : null
    for (const t of report.targets) {
        if (t.kind !== 'unit') continue
        const alive = !!state.units[t.id]?.position
        if (effect?.trigger === 'after_combat_damage' && !isSelfEffect(effect) && t.damage > 0 && alive) applyOnTarget(state, pa.attackerId, t.id, effect)
        // Los efectos de crit se aplican aunque los Shields eviten todo el daño.
        if (critTriggered && crit && isCritEffect(crit, 'damage') && !isSelfEffect(crit) && crit.type !== 'repeat_attack' &&
            (t.id === primaryId || isStatusEffect(crit)) && alive) {
            applyOnTarget(state, pa.attackerId, t.id, crit)
        }
    }
    // Efectos sobre la propia unidad ("Make an additional Dash", "Gain 1 Upgrade",
    // "This unit Moves 2"): una vez por ataque, aunque el objetivo caiga o no reciba daño
    if (effect?.trigger === 'after_combat_damage' && isSelfEffect(effect)) applyOnTarget(state, pa.attackerId, pa.attackerId, effect, weapon.name)
    if (effect?.type === 'allies_converge' && primary) alliesConverge(state, pa.attackerId, primary, effect.amount ?? 2, effect.max ?? 3)
    if (critTriggered && crit && isCritEffect(crit, 'damage') && isSelfEffect(crit)) applyOnTarget(state, pa.attackerId, pa.attackerId, crit, weapon.name)
    // (Lockdown y Stunning Shot se usan en la ventana [After Combat Damage])
    // Crowd Control: si dañó a 2 o más enemigos, roba 1 carta.
    if (report.targets.filter(t => t.damage > 0).length >= 2) {
        const crowd = useResponseAbility(state, pa.attackerId, 'draw_on_multi_damage')
        if (crowd) drawCards(state, player, crowd.amount ?? 1)
    }

    const wasRepeat = pa.isRepeat
    state.pendingAttack = null
    logAttack(state, report, attacker.name, primary ? describe(state, primary) : 'el objetivo')

    // Repetir el ataque a TL 0 (Beam Sabers de Aerial, Handguns de Vidar), sin el efecto
    if (critTriggered && crit?.type === 'repeat_attack' && !wasRepeat) {
        const again = primary ? targetAt(state, pa.primaryKey, player) : null
        if (again && attacker.position) {
            pushLog(state, player, `${attacker.name} repite el ataque (${weapon.name}) a TL 0`, 'attack')
            startAttack(state, pa.attackerId, { ...weapon, critData: null }, pa.primaryKey, rng, { isRepeat: true })
            const second = state.lastAttack
            if (second) { report.rolls.push(...second.rolls); report.targets.push(...second.targets) }
        }
    }
    state.lastAttack = report

    // 9b. Ventanas de Response tras el daño (atacante y luego defensor)
    if (!wasRepeat) {
        state.pendingAttack = {
            ...pa, stage: 'after_damage', queue: [],
            targetIds: report.targets.filter(t => t.kind === 'unit').map(t => t.id),
            damagedIds: report.targets.filter(t => t.kind === 'unit' && t.damage > 0).map(t => t.id),
        }
        if (!openAttackWindows(state, 'after_combat_damage')) state.pendingAttack = null
    }
}

// Last Shooting: "When Gundam would be defeated by an attacker, before returning it to your
// Reserve, make this attack." Se juega sola si la tiene en la mano y el atacante está a tiro.
function lastShooting(state: GameState, defenderId: string, attackerId: string, rng: Rng): void {
    const defender = state.units[defenderId]
    const attacker = state.units[attackerId]
    if (!defender?.position || !attacker?.position || defender.playerId === attacker.playerId) return
    const tactics = state.players[defender.playerId].tactics
    const card = tactics.hand.find(c => c.effectData?.type === 'last_shooting' && c.weapon && (!c.signature || c.signature === defender.signature))
    const key = hexKey(attacker.position)
    if (!card?.weapon || !checkAttackTargetWith(state, defenderId, card.weapon, key).ok) return
    tactics.hand = tactics.hand.filter(c => c.id !== card.id)
    tactics.discarded.push(card)
    pushLog(state, defender.playerId, `${defender.name} responde con "${card.name}" antes de caer`, 'card', [key])
    const outer = state.pendingAttack
    const outerReport = state.lastAttack
    startAttack(state, defenderId, card.weapon, key, rng, { isRepeat: true })
    state.pendingAttack = outer
    state.lastAttack = outerReport
}

// Three-Pronged Assault: "Each other allied unit within [Range 3] of this unit Moves 2 towards
// the target, then may make an attack against the target." El ataque queda como ataque
// adicional de esa unidad contra el objetivo (paga el TL de su arma).
function alliesConverge(state: GameState, attackerId: string, target: TargetRef, steps: number, range: number): void {
    const attacker = state.units[attackerId]
    if (!attacker.position || target.kind !== 'unit' || !state.units[target.id]?.position) return
    for (const u of nearbyAllyUnits(state, attackerId, range)) {
        stepToward(state, u.id, hexKey(state.units[target.id].position!), steps)
        if (state.activation) {
            state.activation.extraAttacks = [...(state.activation.extraAttacks ?? []),
                ...u.weapons.map(w => ({ unitId: u.id, tl: w.tlCost, weapon: w.name, targetId: target.id, source: 'Three-Pronged Assault' }))]
        }
    }
}

function describe(state: GameState, t: TargetRef): string {
    return t.kind === 'unit' ? state.units[t.id].name : t.kind === 'rws' ? state.rws[t.id].name : 'una Garrison'
}

// Otros aliados a [Range N] (con línea de visión, como todo lo que tiene alcance)
function nearbyAllyUnits(state: GameState, unitId: string, range: number) {
    const unit = state.units[unitId]
    if (!unit?.position) return []
    return Object.values(state.units).filter(u => u.id !== unitId && u.playerId === unit.playerId && u.position &&
        withinRange(state, unit.playerId, unit.position!, u.position, range))
}

function logAttack(state: GameState, report: AttackReport, attackerName: string, targetName: string): void {
    const main = report.targets[0]
    const attacker = state.units[report.attackerId]
    pushLog(state, attacker.playerId,
        `${attackerName} atacó a ${targetName} con ${report.weaponName} [${report.rolls.join(', ')}]` +
        (main ? ` — ${main.hits} impactos, ${main.damage} de daño` : '') +
        (report.targets.length > 1 ? ` (+${report.targets.length - 1} objetivos)` : ''),
        'attack', attacker.position ? [hexKey(attacker.position)] : [])
}

function drawCards(state: GameState, player: PlayerId, n: number): void {
    drawTactics(state, player, n)
}

function isStatusEffect(e: WeaponEffect): boolean {
    return e.type === 'slow' || e.type === 'fracture' || e.type === 'disarm'
}

function isSelfEffect(e: WeaponEffect): boolean {
    return e.type === 'free_dash' || e.type === 'gain_upgrade' || e.type === 'self_move' || e.target === 'self'
}

function bonusDamage(
    state: GameState, attackerId: string, weapon: Weapon, critTriggered: boolean, crits: number, t: TargetRef,
): number {
    const attacker = state.units[attackerId]
    const crit = weapon.critData
    let bonus = 0
    if (critTriggered && crit) {
        if (crit.type === 'bonus_damage') bonus += crit.amount ?? 0
        if (crit.type === 'damage_per_crit') bonus += Math.min(crits, crit.max ?? 4)
        if (crit.type === 'damage_per_upgrade') {
            const n = crit.upgradeType && crit.upgradeType !== 'any' && crit.upgradeType !== 'energy'
                ? upgradeCount(attacker, crit.upgradeType) : attacker.upgrades.length
            bonus += Math.min(n, crit.max ?? 4)
        }
    }
    const effect = weapon.effectData
    if (effect?.type === 'bonus_damage_near_objective') {
        const pos = keyToHex(t.key)
        const near = Object.values(state.board).some(h => h.objectiveToken && gridDistance(h.coord, pos) <= 1)
        if (near) bonus += effect.amount ?? 0
    }
    return bonus
}

function applyOnTarget(state: GameState, attackerId: string, targetId: string, e: WeaponEffect, source = ''): void {
    const attacker = state.units[attackerId]
    switch (e.type) {
        case 'slow': case 'fracture': case 'disarm':
            addStatus(state, targetId, e.type); break
        case 'deactivate_shields':
            for (const u of state.units[targetId]?.upgrades ?? []) if (u.type === 'shield') u.active = false
            break
        case 'destroy_upgrade':
            destroyUpgrade(state, targetId, e.upgradeType ?? 'any', e.amount ?? 1); break
        case 'gain_upgrade':
            gainUpgrade(state, attackerId, e.upgradeType ?? 'attack', e.amount ?? 1); break
        case 'push': case 'pull':
            if (attacker.position) forceMove(state, hexKey(attacker.position), targetId, e.amount ?? 1, e.type, attacker.playerId, attackerId)
            break
        case 'damage_adjacent_to_rws': {
            // "Deal [Damage 2] to each enemy adjacent to this unit's Iśvara B Type"
            for (const r of alliedRws(state, attacker.playerId, 'isvara').filter(r => r.ownerUnitId === attackerId)) {
                for (const t of enemiesAdjacentTo(state, hexKey(r.position!), attacker.playerId)) damageAt(state, t.key, e.amount ?? 2, attacker.playerId, attackerId)
            }
            break
        }
        case 'free_dash':
            if (state.activation?.unitId === attackerId && attacker.position) state.activation.freeDashes += 1
            break
        case 'self_move':
            // "This unit Moves 2, ignoring Engagement.": el jugador elige el hex al acabar el ataque (FOLLOW_UP)
            if (attacker.position && !state.pendingFollowUp) {
                state.pendingFollowUp = { unitId: attackerId, playerId: attacker.playerId, move: e.amount ?? 2, weaponName: '', source: `crítico de ${source}` }
            }
            break
        case 'splash_damage': {
            const pos = state.units[targetId]?.position
            if (!pos) break
            for (const t of enemiesAdjacentTo(state, hexKey(pos), attacker.playerId)) {
                if (t.kind === 'unit') damageUnit(state, t.id, e.amount ?? 1, { source: attackerId })
            }
            break
        }
    }
}

// "Move 1 towards the target ignoring terrain penalties."
// "Moves N towards the target": de los hexes a los que puede llegar con N de movimiento
// (sin Engagement ni penalizaciones de terreno), el más cercano al objetivo; si ninguno
// lo acerca, no se mueve.
function stepToward(state: GameState, unitId: string, targetKey: string, steps: number): void {
    const unit = state.units[unitId]
    if (!unit.position) return
    const target = keyToHex(targetKey)
    const reach = getReachableHexes(unit.position, state.board, moveOptionsFor(state, unitId, { kind: 'move', base: steps, ignoreEngagement: true, ignoreTerrain: true }))
    let best: string | null = null
    let bestDist = gridDistance(unit.position, target)
    for (const [k, cost] of reach) {
        const d = gridDistance(state.board[k].coord, target)
        if (d < bestDist || (d === bestDist && best !== null && cost < (reach.get(best) ?? Infinity))) { best = k; bestDist = d }
    }
    if (!best) return
    state.board[hexKey(unit.position)].occupiedBy = null
    state.board[best].occupiedBy = unitId
    unit.position = state.board[best].coord
    unitEndedMovement(state, unitId)
}

// ─── VENTANAS DE RESPONSE ─────────────────────────────────────────────────────

const ATTACK_RESPONSE_TYPES = new Set<CardEffect['type']>(['attack_bonus', 'reduce_damage', 'set_crit', 'reroll_misses', 'counter_attack', 'self_and_targets_damage', 'gain_energy', 'grant_challenge', 'protective_shot', 'ambush'])

// Se resuelve dentro del ataque en curso (si lo hay) o con el efecto clásico.
export function isAttackResponse(effect: CardEffect, state?: GameState): boolean {
    if (effect.type === 'counter_attack') return !!state?.pendingAttack
    if (effect.type === 'protective_shot' || effect.type === 'ambush') return true
    return ATTACK_RESPONSE_TYPES.has(effect.type)
}

function defendersOf(state: GameState, _pa: PendingAttack, player: PlayerId): string[] {
    return attackDefenders(state, player)
}

export function canPlayAttackResponse(state: GameState, player: PlayerId, card: TacticsCard, trigger: ResponseTrigger): boolean {
    return canPlayResponseCard(state, player, card, trigger)
}

// Abre las ventanas de una fase del ataque: primero el atacante, luego el defensor.
export function openAttackWindows(state: GameState, trigger: ResponseTrigger): boolean {
    const pa = state.pendingAttack!
    const attackerPlayer = state.units[pa.attackerId].playerId
    const defender = refs(state, pa).find(t => t.kind === 'unit')
    const queue: PendingResponse[] = []
    for (const player of [attackerPlayer, otherPlayer(attackerPlayer)] as PlayerId[]) {
        const hand = state.players[player].tactics.hand
        const window: PendingResponse = {
            trigger, forPlayerId: player, side: player === attackerPlayer ? 'attacker' : 'defender',
            attackerUnitId: pa.attackerId, defenderUnitId: defender?.id,
        }
        const canAbility = responseAbilityOptionsFor(state, player, window).length > 0
        if (!canAbility && !hand.some(c => canPlayAttackResponse(state, player, c, trigger))) continue
        // Quien ya tiene la ventana tras el daño del ataque no la vuelve a tener al acabar la acción
        if (trigger === 'after_combat_damage') state.pendingDamaged = (state.pendingDamaged ?? []).filter(id => state.units[id]?.playerId !== player)
        queue.push(window)
    }
    if (queue.length === 0) return false
    state.pendingResponse = queue.shift()!
    pa.queue = queue
    return true
}

// Cierra la ventana actual (se jugó o se pasó) y sigue con la siguiente o con el ataque.
export function closeResponseWindow(state: GameState, rng: Rng): void {
    const pa = state.pendingAttack
    if (pa && pa.queue.length > 0) {
        state.pendingResponse = pa.queue.shift()!
        return
    }
    state.pendingResponse = null
    if (pa) { continueAttack(state, rng); return }
    // Fuera de un ataque: la siguiente ventana en espera (p.ej. la del rival tras moverse)
    if (state.responseQueue?.length) state.pendingResponse = state.responseQueue.shift()!
}

// Efecto de una carta Response jugada durante un ataque.
export function applyAttackResponse(state: GameState, player: PlayerId, card: TacticsCard, rng: Rng, targetId?: string): string | null {
    const e = card.effectData!
    if (e.type === 'protective_shot') return performProtectiveShot(state, player, card, rng)
    if (e.type === 'ambush') return performAmbush(state, player, card, rng, targetId)
    const pa = state.pendingAttack
    if (!pa) return 'No hay ningún ataque en curso'
    switch (e.type) {
        case 'grant_challenge': {
            // Interception: un aliado gana Challenge este ataque. Bold Stand: lo hace GM a [Range 4] y recibe −2.
            // targetId = unidad que hace el Challenge (por defecto, la primera que puede)
            const opts = challengeOptions(state, player, e.range2 ?? 2).filter(o => !e.self || state.units[o.challengerId].signature === card.signature)
            const opt = opts.find(o => o.challengerId === targetId) ?? opts[0]
            if (!opt) return 'Ningún aliado puede hacer Challenge'
            performChallenge(state, opt.challengerId, opt.defenderId)
            if (e.self && e.amount) pa.reductions[opt.challengerId] = (pa.reductions[opt.challengerId] ?? 0) + e.amount
            return null
        }
        case 'attack_bonus':
            if (e.perRwsAdjacentToTarget) pa.bonusStrength += e.perRwsAdjacentToTarget * rwsAdjacentTo(state, pa.primaryKey, player).length
            pa.bonusStrength += e.strength ?? 0
            pa.bonusAccuracy += e.accuracy ?? 0
            pa.bonusDamage += e.damage ?? 0
            if (e.destroyTargetUpgrades) pa.destroyTargetUpgrades = true
            return null
        case 'reduce_damage': {
            // "A defender" (targetId elige cuál; por defecto el primero) o "each defender" (allDefenders)
            const ids = defendersOf(state, pa, player).filter(id =>
                (!e.requiresActiveTrait || state.units[id].traits.includes(e.requiresActiveTrait)) &&
                (!e.ifLowerVp || state.units[id].vp < state.units[pa.attackerId].vp))
            const chosen = e.allDefenders ? ids : [ids.find(id => id === targetId) ?? ids[0]].filter(Boolean)
            if (chosen.length === 0) return 'No tienes un defensor válido en este ataque'
            for (const id of chosen) {
                const nearRws = e.perRwsWithin && state.units[id].position
                    ? alliedRws(state, player).filter(r => withinRange(state, player, state.units[id].position!, r.position!, e.perRwsWithin!)).length : 0
                pa.reductions[id] = (pa.reductions[id] ?? 0) + (e.amount ?? 0) + nearRws
                if (e.gainShield) gainUpgrade(state, id, 'shield')
                // Zeon Fortification: si sobrevive, 2 de daño al atacante (tras el daño del ataque)
                if (e.retaliate) pa.retaliations = { ...pa.retaliations, [id]: (pa.retaliations?.[id] ?? 0) + e.retaliate }
            }
            if (e.destroyAttackerUpgrade) destroyUpgrade(state, pa.attackerId, 'any', 1)
            return null
        }
        case 'set_crit': {
            // Se convierte en crítico el dado más bajo
            if (pa.rolls.length === 0) return 'No hay dados que cambiar'
            let idx = 0
            pa.rolls.forEach((r, i) => { if (r < pa.rolls[idx]) idx = i })
            pa.rolls[idx] = 10
            // Veteran Swing: "Increase collision [Damage] dealt by it this activation by 1."
            if (e.collisionBonus && state.activation?.unitId === pa.attackerId) state.activation.collisionBonus = (state.activation.collisionBonus ?? 0) + e.collisionBonus
            return null
        }
        case 'reroll_misses': {
            const acc = accuracyFor(state, pa, pa.primaryKey)
            let n = 0
            needDice(rng, pa.rolls.filter(r => !isHit(r, acc, pa.critThreshold)).length, `${card.name}: repite los fallos`, player)
            pa.rolls = pa.rolls.map((r, i) => {
                if (isHit(r, acc, pa.critThreshold)) return r
                n++; pa.rerolled.push(i)
                return rng()
            })
            if (e.drawIfAtLeast && n >= e.drawIfAtLeast) drawCards(state, player, 1)
            return null
        }
        case 'counter_attack': {
            // Counter Attack: el defensor superviviente ataca al atacante a [Timeline -1]
            const defenderId = defendersOf(state, pa, player).find(id => state.units[id].position)
            const attacker = state.units[pa.attackerId]
            if (!defenderId || !attacker.position) return 'No hay defensor o atacante en el tablero'
            const defender = state.units[defenderId]
            const key = hexKey(attacker.position)
            const options = defender.weapons.filter(w => checkAttackTargetWith(state, defenderId, w, key).ok)
            if (options.length === 0) return 'El atacante está fuera del alcance de todas sus armas'
            const weapon = options.reduce((a, b) => (b.strength > a.strength ? b : a))
            state.timeline = advanceToken(state.timeline, defenderId, Math.max(0, weapon.tlCost - 1))
            const outer = state.pendingAttack
            startAttack(state, defenderId, weapon, key, rng, { isRepeat: true })
            state.pendingAttack = outer
            return null
        }
        case 'self_and_targets_damage': {
            // Sacrificial Overload: 2 de daño a la propia unidad y a cada objetivo
            for (const id of pa.targetIds) if (state.units[id]?.position) damageUnit(state, id, e.amount ?? 2, { source: pa.attackerId })
            damageUnit(state, pa.attackerId, e.amount ?? 2)
            return null
        }
        case 'gain_energy': {
            // Sayla's Encouragement: la unidad aliada dañada gana Energy
            const id = pa.damagedIds.find(d => state.units[d]?.playerId === player && state.units[d].position)
            if (!id) return 'Ninguna unidad aliada ha recibido daño'
            state.units[id].energy += e.amount ?? 2
            return null
        }
        default:
            return 'Efecto de respuesta no implementado'
    }
}

// ─── HABILIDADES RESPONSE DE UNIDAD ───────────────────────────────────────────
// El jugador decide usarlas en la ventana de su momento (responseAbilityOptions).
// Devuelve un error si la elección no es válida. Paga la Energy el llamador.
export function applyResponseAbility(
    state: GameState, unitId: string, abilityIndex: number, opt: ResponseAbilityOption, pick: { targetId?: string; choice?: string }, rng: Rng,
): string | null {
    const unit = state.units[unitId]
    const d = unit.abilities[abilityIndex].abilityData!
    const pa = state.pendingAttack
    const pending = state.pendingResponse
    const player = unit.playerId
    switch (d.type) {
        case 'challenge': {
            const opt2 = challengeOptions(state, player).find(o => o.challengerId === unitId)
            if (!opt2) return 'Esa unidad no puede hacer Challenge'
            performChallenge(state, unitId, opt2.defenderId)
            return null
        }
        case 'psycho_frame':
            pa!.bonusStrength += upgradeCount(unit, 'attack')
            return null
        case 'strength_per_ally_nearby':
            pa!.bonusStrength += (d.amount ?? 2) * nearbyAllyUnits(state, unitId, d.range ?? 3).length
            return null
        case 'inspiring_presence': {
            const acc = accuracyFor(state, pa!, pa!.primaryKey)
            let left = d.amount ?? 3
            needDice(rng, Math.min(left, pa!.rolls.filter(r => !isHit(r, acc, pa!.critThreshold)).length), `${unit.name} (Inspiring Presence): repite hasta ${left} fallos`, player)
            pa!.rolls = pa!.rolls.map((r, i) => {
                if (left <= 0 || isHit(r, acc, pa!.critThreshold)) return r
                left--; pa!.rerolled.push(i)
                return rng()
            })
            return null
        }
        case 'permet_burst': {
            // El jugador elige el dado; sin elección, el más bajo
            const idx = pick.choice !== undefined ? Number(pick.choice) : pa!.rolls.indexOf(Math.min(...pa!.rolls))
            if (!Number.isInteger(idx) || idx < 0 || idx >= pa!.rolls.length) return 'Elige un dado de la tirada'
            if (pa!.rolls[idx] >= pa!.critThreshold) return 'Ese dado ya es un crítico'
            pa!.rolls[idx] = 10
            return null
        }
        case 'push_on_attack': {
            const target = targetAt(state, pa!.primaryKey, player)
            if (target?.kind !== 'unit' || !unit.position) return 'No hay objetivo que empujar'
            const before = pa!.primaryKey
            forceMove(state, hexKey(unit.position), target.id, d.amount ?? 2, 'push', player, unitId)
            const pos = state.units[target.id].position
            if (pos) {
                pa!.primaryKey = hexKey(pos)
                pa!.targetKeys = pa!.targetKeys.map(k => (k === before ? hexKey(pos) : k))
            }
            return null
        }
        case 'stun_on_damage':
            for (const id of pa!.targetIds) if (state.units[id]?.position) state.timeline = advanceToken(state.timeline, id, d.amount ?? 1)
            return null
        case 'slow_near_rws': {
            const target = targetAt(state, pa!.primaryKey, player)
            if (target?.kind === 'unit') addStatus(state, target.id, 'slow')
            return null
        }
        case 'damage_after_move':
            for (const k of pending?.newlyAdjacent ?? []) if (targetAt(state, k, player)) damageAt(state, k, d.amount ?? 1, player, unitId)
            return null
        // ── Deluxe Set 01 ──
        case 'set_crits': {
            // Newtype Reflexes: choice = índices de los dados ("0,3"); sin elección, los más bajos
            const free = pa!.rolls.map((r, i) => [r, i] as const).filter(([r]) => r < pa!.critThreshold)
            const n = Math.min(d.amount ?? 2, free.length)
            const idx = pick.choice !== undefined ? pick.choice.split(',').map(Number) : [...free].sort((a, b) => a[0] - b[0]).slice(0, n).map(([, i]) => i)
            if (idx.length !== n || new Set(idx).size !== n || idx.some(i => !free.some(([, j]) => j === i))) return `Elige ${n} dados que no sean crítico`
            for (const i of idx) pa!.rolls[i] = 10
            return null
        }
        case 'slow_on_attack': {
            const target = targetAt(state, pa!.primaryKey, player)
            if (target?.kind === 'unit') addStatus(state, target.id, 'slow')
            return null
        }
        case 'guard':
            gainUpgrade(state, unitId, d.upgradeType ?? 'shield', d.amount ?? 1)
            return null
        case 'tri_star':
            damageUnit(state, pa!.attackerId, d.amount ?? 3, { source: unitId })
            return null
        case 'artillery_support':
            for (const id of pa!.targetIds) {
                const t = state.units[id]
                if (t?.position && t.playerId !== player && withinRange(state, player, unit.position!, t.position, d.range ?? 3)) damageUnit(state, id, d.amount ?? 1, { source: unitId })
            }
            return null
        case 'damage_enemy_moved_adjacent': {
            const moved = pending?.movedUnitId
            if (moved) damageUnit(state, moved, d.amount ?? 2, { source: unitId })
            return null
        }
        case 'damage_after_dash': {
            const keys = opt.targets ?? []
            const key = pick.targetId ? keys.find(k => targetAt(state, k, player)?.id === pick.targetId) : keys[0]
            if (!key) return 'Elige un enemigo adyacente'
            damageAt(state, key, d.amount ?? 1, player, unitId)
            return null
        }
        default:
            return 'Esta habilidad no se usa así'
    }
}

// Challenge: intercambia posiciones con el aliado defensor; el que se mete pasa
// a ser el defensor (los objetivos del ataque se resuelven por hex).
export function performChallenge(state: GameState, challengerId: string, defenderId: string): void {
    const c = state.units[challengerId]
    const d = state.units[defenderId]
    const cPos = c.position!
    const dPos = d.position!
    state.board[hexKey(cPos)].occupiedBy = defenderId
    state.board[hexKey(dPos)].occupiedBy = challengerId
    c.position = dPos
    d.position = cPos
    if (state.pendingAttack) state.pendingAttack.challengers = [...(state.pendingAttack.challengers ?? []), challengerId]
    pushLog(state, c.playerId, `${c.name} hace Challenge y se cambia por ${d.name}`, 'ability', [hexKey(cPos), hexKey(dPos)])
}

// Zaku Ambush Tactics: "That allied unit makes an attack against that enemy." Ataque normal
// (paga el TL de su arma) de la unidad Zeon elegida (targetId) con su arma más fuerte a tiro.
export function performAmbush(state: GameState, player: PlayerId, card: TacticsCard, rng: Rng, unitId?: string): string | null {
    const options = enemyMoveResponders(state, player, card)
    const shooterId = options.find(id => id === unitId) ?? options[0]
    const moved = state.pendingResponse?.movedUnitId ? state.units[state.pendingResponse.movedUnitId] : null
    if (!shooterId || !moved?.position) return 'Ninguna unidad puede atacar'
    const key = hexKey(moved.position)
    const shooter = state.units[shooterId]
    const weapon = shooter.weapons.filter(w => checkAttackTargetWith(state, shooterId, w, key).ok).reduce((a, b) => (b.strength > a.strength ? b : a))
    state.timeline = advanceToken(state.timeline, shooterId, weapon.tlCost)
    pushLog(state, player, `${shooter.name} embosca a ${moved.name} con ${weapon.name}`, 'attack', [key])
    const outer = state.pendingAttack
    startAttack(state, shooterId, weapon, key, rng, { isRepeat: true })
    state.pendingAttack = outer
    return null
}

// Protective Shot: la unidad dispara a la que acaba de moverse, a [Timeline 1].
export function performProtectiveShot(state: GameState, player: PlayerId, card: TacticsCard, rng: Rng): string | null {
    const shooter = protectiveShooters(state, player, card)[0]
    const moved = state.pendingResponse?.movedUnitId ? state.units[state.pendingResponse.movedUnitId] : null
    if (!shooter || !moved?.position) return 'Ninguna unidad puede disparar'
    state.timeline = advanceToken(state.timeline, shooter.unitId, card.effectData?.amount ?? 1)
    const outer = state.pendingAttack
    startAttack(state, shooter.unitId, shooter.weapon, hexKey(moved.position), rng, { isRepeat: true })
    state.pendingAttack = outer
    return null
}
