// AUTO-GENERADO por scripts/sync-shared.mjs desde server/src — NO EDITAR AQUÍ.
// Consultas puras sobre el GameState que comparten servidor (validación) y
// cliente (resaltado de hexes). Así lo que la UI ofrece coincide siempre con lo
// que el servidor acepta.
import type { GameState, PlayerId, Unit, HexCoord, BoardMap, Weapon, TacticsCard, ResponseTrigger, RemoteWeapon, RwsKind, AreaAim, CardEffect, PendingResponse, ResponseAbilityOption } from '../types'
import {
  hexKey, keyToHex, getNeighbors, gridDistance, checkLineOfSight, getReachableHexes, coneHexes, patternHexes,
  type MoveOptions,
} from './hexGrid'

export function otherPlayer(p: PlayerId): PlayerId {
  return p === 'player1' ? 'player2' : 'player1'
}

// ─── UPGRADES ─────────────────────────────────────────────────────────────────

export function upgradeCount(unit: Unit, type: 'attack' | 'movement' | 'shield' | 'energy' | 'any', onlyActive = false): number {
  if (type === 'energy') return unit.energy
  return unit.upgrades
    .filter(u => type === 'any' || u.type === type)
    .filter(u => !onlyActive || u.type !== 'shield' || u.active !== false)
    .reduce((n, u) => n + (u.value || 1), 0)
}

// ─── OCUPACIÓN ────────────────────────────────────────────────────────────────

// Bases de cada jugador (hex de despliegue). Cuentan como estructura.
export function baseOwnerAt(state: GameState, key: string): PlayerId | null {
  for (const p of ['player1', 'player2'] as const) {
    const base = state.players[p].deployHex
    if (base && hexKey(base) === key) return p
  }
  return null
}

// Hexes con enemigos de `playerId`: unidades desplegadas, Garrisons y Bases.
export function enemyHexes(state: GameState, playerId: PlayerId): Set<string> {
  const keys = new Set<string>()
  for (const u of Object.values(state.units)) {
    if (u.playerId !== playerId && u.position) keys.add(hexKey(u.position))
  }
  for (const [key, hex] of Object.entries(state.board)) {
    if (hex.garrisonToken && hex.garrisonToken.owner !== playerId) keys.add(key)
  }
  const enemyBase = state.players[otherPlayer(playerId)].deployHex
  if (enemyBase) keys.add(hexKey(enemyBase))
  return keys
}

// ─── ALCANCE DE HABILIDADES ───────────────────────────────────────────────────
// Core Rulebook "Within Range [x] versus Within [x] Hexes": todo lo que tiene un
// alcance [Range N] exige además línea de visión (salvo a un hex adyacente);
// "within N hexes" no la exige (usar gridDistance directamente).
export function hasLosFor(state: GameState, player: PlayerId, from: HexCoord, to: HexCoord): boolean {
  if (gridDistance(from, to) <= 1) return true
  const blockers = enemyHexes(state, player)
  blockers.delete(hexKey(to))
  return checkLineOfSight(from, to, state.board, blockers).clear
}

export function withinRange(state: GameState, player: PlayerId, from: HexCoord, to: HexCoord, range: number): boolean {
  return gridDistance(from, to) <= range && hasLosFor(state, player, from, to)
}

// ─── RWS ──────────────────────────────────────────────────────────────────────

export function rwsAt(state: GameState, key: string): RemoteWeapon | null {
  return Object.values(state.rws ?? {}).find(r => r.position && hexKey(r.position) === key) ?? null
}

export function alliedRws(state: GameState, player: PlayerId, kind?: RwsKind): RemoteWeapon[] {
  return Object.values(state.rws ?? {}).filter(r => r.owner === player && r.position && (!kind || r.kind === kind))
}

// RWS aliadas de `player` adyacentes a `key`
export function rwsAdjacentTo(state: GameState, key: string, player: PlayerId, kind?: RwsKind): RemoteWeapon[] {
  const near = new Set(getNeighbors(keyToHex(key)).map(hexKey))
  return alliedRws(state, player, kind).filter(r => near.has(hexKey(r.position!)))
}

// Hex vacío: sin unidades, Garrisons, RWS, estructuras ni fichas (Q&A 87).
export function isEmptyHex(state: GameState, key: string): boolean {
  const hex = state.board[key]
  if (!hex || hex.occupiedBy || hex.garrisonToken || hex.upgradeToken || hex.objectiveToken) return false
  if (hex.terrain === 'impassable') return false
  if (baseOwnerAt(state, key) !== null) return false
  return rwsAt(state, key) === null
}

// Hexes vacíos donde la unidad puede desplegar o recolocar su RWS (a [Range N], con LoS).
export function rwsDeployHexes(state: GameState, unitId: string, range: number): string[] {
  const unit = state.units[unitId]
  if (!unit?.position) return []
  const blockers = enemyHexes(state, unit.playerId)
  return Object.keys(state.board).filter(k => {
    if (!isEmptyHex(state, k)) return false
    const h = keyToHex(k)
    const d = gridDistance(unit.position!, h)
    if (d === 0 || d > range) return false
    return d <= 1 || checkLineOfSight(unit.position!, h, state.board, blockers).clear
  })
}

// Hexes donde no se puede terminar un movimiento (cualquier unidad, Garrison, Base o RWS).
export function occupiedHexes(state: GameState, exceptUnitId?: string): Set<string> {
  const keys = new Set<string>()
  for (const r of Object.values(state.rws ?? {})) if (r.position) keys.add(hexKey(r.position))
  for (const u of Object.values(state.units)) {
    if (u.id !== exceptUnitId && u.position) keys.add(hexKey(u.position))
  }
  for (const [key, hex] of Object.entries(state.board)) {
    if (hex.garrisonToken) keys.add(key)
  }
  for (const p of ['player1', 'player2'] as const) {
    const base = state.players[p].deployHex
    if (base) keys.add(hexKey(base))
  }
  return keys
}

// ─── ENGAGEMENT ───────────────────────────────────────────────────────────────
// Una unidad está Engaged si está adyacente a una unidad o Garrison enemiga a
// la misma elevación (las Bases no causan Engagement).

export function engagedEnemyKeys(state: GameState, unitId: string): string[] {
  const unit = state.units[unitId]
  if (!unit?.position) return []
  const myHex = state.board[hexKey(unit.position)]
  if (!myHex) return []
  const result: string[] = []
  for (const n of getNeighbors(unit.position)) {
    const key = hexKey(n)
    const hex = state.board[key]
    if (!hex || hex.elevation !== myHex.elevation) continue
    const occupant = hex.occupiedBy ? state.units[hex.occupiedBy] : null
    const enemyUnit = occupant && occupant.playerId !== unit.playerId && occupant.position
    const enemyGarrison = hex.garrisonToken && hex.garrisonToken.owner !== unit.playerId
    if (enemyUnit || enemyGarrison) result.push(key)
  }
  return result
}

export function isEngaged(state: GameState, unitId: string): boolean {
  return engagedEnemyKeys(state, unitId).length > 0
}

// ─── HABILIDADES PASIVAS QUE AFECTAN AL MOVIMIENTO ───────────────────────────

export function hasHover(unit: Unit, state?: GameState): boolean {
  if (unit.traits.includes('Hover')) return true
  if (state?.activation?.unitId === unit.id && state.activation.hover) return true
  return unit.abilities.some(a => {
    const d = a.abilityData
    if (a.type !== 'ONG' || d?.type !== 'hover') return false
    if (!d.requiredUpgrades) return true
    return upgradeCount(unit, d.upgradeType ?? 'any') >= d.requiredUpgrades
  })
}

export function dashBonus(unit: Unit): number {
  return unit.abilities
    .filter(a => a.type === 'ONG' && a.abilityData?.type === 'dash_range_bonus')
    .reduce((n, a) => n + (a.abilityData?.amount ?? 0), 0)
}

// ─── MOVIMIENTO ───────────────────────────────────────────────────────────────

export type MoveKind = 'advance' | 'dash' | 'move'

export interface MoveRequest {
  kind: MoveKind
  base?: number              // para 'move' (habilidades "Move N")
  ignoreEngagement?: boolean
  ignoreTerrain?: boolean
}

// Distancia máxima de un movimiento, aplicando las penalizaciones al iniciar:
// Engaged −1; empezar en agua o Debris Field −1 (Hover las ignora).
export function movementBudget(state: GameState, unitId: string, req: MoveRequest): number {
  const unit = state.units[unitId]
  if (!unit?.position) return 0
  let budget =
    req.kind === 'advance' ? 3 + upgradeCount(unit, 'movement') + (state.activation?.unitId === unitId ? state.activation.speedBonus : 0)
      : req.kind === 'dash' ? 2 + dashBonus(unit)
        : (req.base ?? 0)
  if (!req.ignoreEngagement && isEngaged(state, unitId)) budget -= 1
  const terrain = state.board[hexKey(unit.position)]?.terrain
  if ((terrain === 'water' || terrain === 'debris') && !hasHover(unit, state) && !req.ignoreTerrain) budget -= 1
  return Math.max(0, budget)
}

export function moveOptionsFor(state: GameState, unitId: string, req: MoveRequest): MoveOptions {
  const unit = state.units[unitId]
  return {
    budget: movementBudget(state, unitId, req),
    enemyHexes: enemyHexes(state, unit.playerId),
    occupiedHexes: occupiedHexes(state, unitId),
    hover: hasHover(unit, state),
    ignoreTerrain: req.ignoreTerrain,
  }
}

export function reachableFor(state: GameState, unitId: string, req: MoveRequest): Map<string, number> {
  const unit = state.units[unitId]
  if (!unit?.position) return new Map()
  return getReachableHexes(unit.position, state.board, moveOptionsFor(state, unitId, req))
}

// ─── ATAQUE ───────────────────────────────────────────────────────────────────

export interface TargetRef {
  kind: 'unit' | 'garrison' | 'rws'
  id: string
  key: string
}

export function targetAt(state: GameState, key: string, attackerPlayer: PlayerId): TargetRef | null {
  const hex = state.board[key]
  if (!hex) return null
  if (hex.occupiedBy) {
    const u = state.units[hex.occupiedBy]
    if (u && u.position && u.playerId !== attackerPlayer) return { kind: 'unit', id: u.id, key }
  }
  if (hex.garrisonToken && hex.garrisonToken.owner !== attackerPlayer) {
    return { kind: 'garrison', id: hex.garrisonToken.id, key }
  }
  const rws = rwsAt(state, key)
  if (rws && rws.owner !== attackerPlayer) return { kind: 'rws', id: rws.id, key }
  return null
}

// Enemigos adyacentes a `key` (para armas que "also target each enemy adjacent to the target")
export function enemiesAdjacentTo(state: GameState, key: string, attackerPlayer: PlayerId): TargetRef[] {
  return getNeighbors(keyToHex(key))
    .map(n => targetAt(state, hexKey(n), attackerPlayer))
    .filter((t): t is TargetRef => t !== null)
}

export interface TargetCheck { ok: boolean; reason?: string }

// Hexes de una plantilla de área ("SP").
//  cone:   cuña de 60° con tantos hexes de fondo como el alcance del arma, girada
//          según aim.facing (forma del diagrama de las cartas; ver coneHexes).
//  flower: el hex central (aim.center, o el objetivo) y sus 6 vecinos.
export function templateHexes(state: GameState, from: HexCoord, weapon: Weapon, aim: AreaAim): string[] {
  if (weapon.area === 'cone') return coneHexes(from, aim.facing ?? 0, weapon.range).map(hexKey).filter(k => state.board[k])
  if (weapon.area === 'pattern') return patternHexes(from, aim.facing ?? 0, weapon.areaCells ?? []).map(hexKey).filter(k => state.board[k])
  if (weapon.area === 'flower' && aim.center) {
    const c = aim.center
    return [hexKey(c), ...getNeighbors(c).map(hexKey)].filter(k => state.board[k])
  }
  return []
}

// Colocación usada: la indicada o, si falta (bot, contraataques, llamadas
// antiguas), la que incluye el objetivo y alcanza más enemigos.
export function resolveAim(state: GameState, from: HexCoord, weapon: Weapon, targetKey: string, aim?: AreaAim): AreaAim {
  if (weapon.area === 'flower') return { center: aim?.center ?? keyToHex(targetKey) }
  if (weapon.area !== 'cone' && weapon.area !== 'pattern') return {}
  if (aim?.facing !== undefined) return { facing: ((aim.facing % 6) + 6) % 6 }
  const player = state.units[state.board[targetKey]?.occupiedBy ?? '']?.playerId
  let best = 0, bestCount = -1
  for (let f = 0; f < 6; f++) {
    const keys = templateHexes(state, from, weapon, { facing: f })
    if (!keys.includes(targetKey)) continue
    const n = keys.filter(k => { const u = state.units[state.board[k]?.occupiedBy ?? '']; return u && u.playerId === player }).length
    if (n > bestCount) { best = f; bestCount = n }
  }
  return { facing: best }
}

export function areaHexes(state: GameState, from: HexCoord, weapon: Weapon, targetKey: string, aim?: AreaAim): string[] {
  if (!weapon.area) return [targetKey]
  return templateHexes(state, from, weapon, resolveAim(state, from, weapon, targetKey, aim))
}

// Objetivos reales de un ataque apuntado a `targetKey`: el principal más los
// adicionales de la plantilla o del efecto "also targets each enemy adjacent".
// El arma con los cambios de la activación: Long Range Assault ([Range +3] e ignora la LoS)
// y Through the Debris (el siguiente ataque ignora la LoS).
export function effectiveWeapon(state: GameState, unitId: string, weapon: Weapon): Weapon {
  const act = state.activation?.unitId === unitId ? state.activation : null
  const buff = act?.weaponBuffs?.[weapon.name]
  const ignore = !!buff?.ignoreLos || !!act?.nextAttackIgnoreLos
  if (!buff && !ignore) return weapon
  return { ...weapon, range: weapon.range + (buff?.range ?? 0), ...(ignore ? { ignoreLos: true } : {}) }
}

export function ignoresLos(weapon: Weapon): boolean {
  return !!weapon.ignoreLos || weapon.effectData?.type === 'ignore_los'
}

export function attackTargets(state: GameState, unitId: string, weapon: Weapon, targetKey: string, aim?: AreaAim): TargetRef[] {
  const unit = state.units[unitId]
  if (!unit?.position) return []
  weapon = effectiveWeapon(state, unitId, weapon)
  const primary = targetAt(state, targetKey, unit.playerId)
  const keys = weapon.area ? areaHexes(state, unit.position, weapon, targetKey, aim) : [targetKey]
  const result: TargetRef[] = []
  for (const k of keys) {
    const t = targetAt(state, k, unit.playerId)
    if (!t) continue
    // Las áreas de efecto ignoran unidades y Garrisons para la línea de visión
    if (weapon.area && k !== targetKey && !ignoresLos(weapon) &&
        !checkLineOfSight(unit.position, keyToHex(k), state.board).clear) continue
    result.push(t)
  }
  if (primary && !result.some(t => t.key === targetKey)) result.unshift(primary)
  if (weapon.effectData?.type === 'also_target_adjacent' && primary) {
    for (const t of enemiesAdjacentTo(state, targetKey, unit.playerId)) if (!result.some(r => r.key === t.key)) result.push(t)
  }
  return result
}

// ¿Puede `unitId` atacar el hex `targetKey` con `weapon`?
// Comprueba alcance, línea de visión y la restricción de Engagement.
export function checkAttackTargetWith(state: GameState, unitId: string, weapon: Weapon, targetKey: string, aim?: AreaAim): TargetCheck {
  const unit = state.units[unitId]
  if (!unit?.position) return { ok: false, reason: 'Unidad no válida' }
  weapon = effectiveWeapon(state, unitId, weapon)
  const target = targetAt(state, targetKey, unit.playerId)
  if (!target) return { ok: false, reason: 'No hay un enemigo en ese hex' }

  const from = unit.position
  // Plantilla de área: el objetivo debe quedar dentro (la colocada a mano o, sin
  // ella, la mejor). La cuña y las plantillas fijas no tienen otro alcance; la flor
  // se centra en un hex a alcance y con línea de visión.
  if (weapon.area) {
    if (aim?.facing !== undefined && (!Number.isInteger(aim.facing) || aim.facing < 0 || aim.facing > 5)) return { ok: false, reason: 'Orientación de la plantilla no válida' }
    if (aim?.center && !state.board[hexKey(aim.center)]) return { ok: false, reason: 'Centro de la plantilla fuera del tablero' }
    if (!areaHexes(state, from, weapon, targetKey, aim).includes(targetKey)) return { ok: false, reason: 'El objetivo no está dentro de la plantilla' }
  }
  const to = weapon.area === 'flower' && aim?.center ? aim.center : keyToHex(targetKey)
  if (weapon.area !== 'cone' && weapon.area !== 'pattern' && gridDistance(from, to) > weapon.range) return { ok: false, reason: 'Objetivo fuera de alcance' }

  if (!ignoresLos(weapon)) {
    // Las áreas de efecto ignoran unidades y Garrisons para la línea de visión
    const blockers = weapon.area ? new Set<string>() : enemyHexes(state, unit.playerId)
    blockers.delete(hexKey(to))
    const los = checkLineOfSight(from, to, state.board, blockers)
    if (!los.clear) return { ok: false, reason: `Sin línea de visión: ${los.reason}` }
  }

  const engaged = engagedEnemyKeys(state, unitId)
  if (engaged.length > 0) {
    const included = new Set(attackTargets(state, unitId, weapon, targetKey, aim).map(t => t.key))
    if (!engaged.some(k => included.has(k))) {
      return { ok: false, reason: 'Engaged: debes atacar a un enemigo con el que estás trabado' }
    }
  }
  return { ok: true }
}

export function checkAttackTarget(state: GameState, unitId: string, weaponIndex: number, targetKey: string): TargetCheck {
  const weapon = state.units[unitId]?.weapons[weaponIndex]
  if (!weapon) return { ok: false, reason: 'Arma no válida' }
  return checkAttackTargetWith(state, unitId, weapon, targetKey)
}

export function attackableHexesWith(state: GameState, unitId: string, weapon: Weapon): string[] {
  if (!state.units[unitId]?.position) return []
  return Object.keys(state.board).filter(key => checkAttackTargetWith(state, unitId, weapon, key).ok)
}

export function attackableHexes(state: GameState, unitId: string, weaponIndex: number): string[] {
  const weapon = state.units[unitId]?.weapons[weaponIndex]
  return weapon ? attackableHexesWith(state, unitId, weapon) : []
}

// ─── ACCURACY POR TERRENO Y ELEVACIÓN ────────────────────────────────────────
// +1 si el objetivo está más bajo, −1 si está más alto.
// Agua / Debris: −1 si el objetivo está dentro, −1 si el atacante está dentro.
// Minovsky: −2 en ataques a no adyacentes si atacante u objetivo están dentro (no acumulable).
export function terrainAccuracy(board: BoardMap, from: HexCoord, to: HexCoord): number {
  const a = board[hexKey(from)]
  const t = board[hexKey(to)]
  if (!a || !t) return 0
  let acc = 0
  if (t.elevation < a.elevation) acc += 1
  if (t.elevation > a.elevation) acc -= 1
  for (const terrain of ['water', 'debris'] as const) {
    if (t.terrain === terrain) acc -= 1
    if (a.terrain === terrain) acc -= 1
  }
  if (gridDistance(from, to) > 1 && (a.terrain === 'minovsky' || t.terrain === 'minovsky')) acc -= 2
  return acc
}

// ─── RESPONSE DURANTE UN ATAQUE ───────────────────────────────────────────────

// Unidades atacadas de `player` en el ataque en curso.
export function attackDefenders(state: GameState, player: PlayerId): string[] {
  const pa = state.pendingAttack
  if (!pa) return []
  if (pa.stage === 'after_damage') {
    return pa.targetIds.filter(id => state.units[id]?.playerId === player && state.units[id].position)
  }
  const attacker = state.units[pa.attackerId]
  return pa.targetKeys
    .map(k => targetAt(state, k, attacker.playerId))
    .filter((t): t is TargetRef => t !== null && t.kind === 'unit' && state.units[t.id].playerId === player)
    .map(t => t.id)
}

// Newtype Destroyer: los enemigos no pueden usar Response mientras esa unidad ataca o es atacada.
function responsesBlocked(state: GameState, player: PlayerId): boolean {
  const pa = state.pendingAttack
  if (!pa) return false
  const attacker = state.units[pa.attackerId]
  const involved = [pa.attackerId, ...attackDefenders(state, otherPlayer(attacker.playerId))]
  return involved.some(id => state.units[id].playerId !== player &&
    state.units[id].abilities.some(a => a.abilityData?.type === 'block_enemy_responses'))
}

// ¿Responde la carta a este momento? Sayla's Encouragement ("After an allied unit is
// dealt [Damage]") vale tras el daño de un ataque y tras cualquier otro daño.
export function responseMatches(e: CardEffect, t: ResponseTrigger): boolean {
  return e.trigger === t || (e.type === 'gain_energy' && t === 'after_damage')
}

// Unidades propias en el tablero entre las que acaban de recibir daño
export function damagedAllies(state: GameState, player: PlayerId, ids: string[] = []): string[] {
  return ids.filter(id => state.units[id]?.playerId === player && state.units[id].position)
}

// ¿Puede `player` jugar `card` en la ventana de Response abierta (o en `trigger`)?
export function canPlayResponseCard(state: GameState, player: PlayerId, card: TacticsCard, trigger?: ResponseTrigger): boolean {
  const e = card.effectData
  const t = trigger ?? state.pendingResponse?.trigger
  if (!e || card.type !== 'response' || !t || !responseMatches(e, t)) return false
  if (t === 'after_damage') return damagedAllies(state, player, state.pendingResponse?.damagedUnitIds ?? state.pendingDamaged).length > 0
  if (e.type === 'protective_shot') return protectiveShooters(state, player, card).length > 0
  if (t === 'after_enemy_advance') return enemyMoveResponders(state, player, card).length > 0
  if (t === 'after_noncombat_damage') return noncombatVictims(state, player).length > 0
  if (t === 'on_defeat') return false   // Last Shooting se juega sola al caer Gundam (combat.ts)
  const duringAttack = t === 'before_attack_roll' || t === 'after_attack_roll' || t === 'after_combat_damage'
  const pa = state.pendingAttack
  if (!duringAttack || (!pa && t === 'after_combat_damage')) return true
  if (!pa || responsesBlocked(state, player)) return false
  if (player === state.activePlayerId && state.activation?.cardPlayed) return false
  const attacker = state.units[pa.attackerId]
  const side = attacker.playerId === player ? 'attacker' : 'defender'
  if (e.side && e.side !== side) return false
  const actors = side === 'attacker' ? [attacker.id] : attackDefenders(state, player)
  // Bold Stand: el Challenge lo hace la unidad de la firma (que no defiende), a [Range 4]
  if (e.type === 'grant_challenge' && e.self) {
    return challengeOptions(state, player, e.range2 ?? 2).some(o => state.units[o.challengerId].signature === card.signature)
  }
  if (actors.length === 0) return false
  if (e.requiresActiveTrait && !actors.some(id => state.units[id].traits.includes(e.requiresActiveTrait!))) return false
  if (card.signature && !actors.some(id => state.units[id].signature === card.signature)) return false
  if (e.ifLowerVp && !actors.some(id => state.units[id].vp < attacker.vp)) return false
  // Underdog Strike: el atacante vale menos VP que algún defensor
  if (e.ifFewerVp && !attackDefenders(state, otherPlayer(player)).some(id => state.units[id].vp > attacker.vp)) return false
  // Defensive Matrix: "If this attack is [Timeline 3] or less"
  if (e.maxAttackTl !== undefined && pa.weapon.tlCost > e.maxAttackTl) return false
  if (e.requiresAllyWithin && attacker.position && !Object.values(state.units).some(u => u.id !== attacker.id &&
      u.playerId === attacker.playerId && u.position && withinRange(state, attacker.playerId, attacker.position!, u.position, e.requiresAllyWithin!))) return false
  if (e.type === 'gain_energy' && !pa.damagedIds.some(id => state.units[id]?.playerId === player && state.units[id].position)) return false
  if (e.type === 'grant_challenge' && challengeOptions(state, player, e.range2 ?? 2).length === 0) return false
  // Counter Attack: algún defensor superviviente debe poder alcanzar al atacante
  if (e.type === 'counter_attack') {
    if (!attacker.position) return false
    const key = hexKey(attacker.position)
    if (!actors.some(id => state.units[id].weapons.some(w => checkAttackTargetWith(state, id, w, key).ok))) return false
  }
  return true
}

// Cowardly Reflex / Zaku Ambush Tactics / Iron Grip: unidades propias que pueden responder
// a la unidad enemiga que acaba de terminar su movimiento.
export function enemyMoveResponders(state: GameState, player: PlayerId, card: TacticsCard): string[] {
  const e = card.effectData
  const movedId = state.pendingResponse?.movedUnitId
  const moved = movedId ? state.units[movedId] : null
  if (!e || !moved?.position || moved.playerId === player) return []
  const mine = Object.values(state.units).filter(u => u.playerId === player && u.position)
  switch (e.type) {
    case 'move_after_enemy_move':   // Cowardly Reflex: el enemigo acaba a [Range 3] de Guncannon
      return mine.filter(u => u.signature === card.signature && withinRange(state, player, u.position!, moved.position!, e.range ?? 3)).map(u => u.id)
    case 'ambush': {                // Zaku Ambush Tactics: una unidad Zeon a [Range 3] que pueda atacarle
      const key = hexKey(moved.position)
      return mine.filter(u => (!e.requiresActiveTrait || u.traits.includes(e.requiresActiveTrait)) &&
        withinRange(state, player, u.position!, moved.position!, e.range ?? 3) &&
        u.weapons.some(w => checkAttackTargetWith(state, u.id, w, key).ok)).map(u => u.id)
    }
    case 'damage_on_adjacent_enemy':   // Iron Grip (demo): el enemigo acaba adyacente
      return mine.filter(u => gridDistance(u.position!, moved.position!) === 1).map(u => u.id)
    default:
      return []
  }
}

// Colony Suppression: enemigos (de `player`) que acaban de recibir daño que no es de combate
export function noncombatVictims(state: GameState, player: PlayerId): string[] {
  const ids = state.pendingResponse?.damagedUnitIds ?? state.pendingNoncombat ?? []
  return ids.filter(id => state.units[id]?.position && state.units[id].playerId !== player)
}

// ─── CHALLENGE Y RESPONSE FUERA DE TURNO ──────────────────────────────────────

// Challenge: una unidad propia que NO está defendiendo puede cambiarse por un
// aliado defensor a `range` hexes o menos (Q&A 21, 76). Devuelve las parejas posibles.
export function challengeOptions(state: GameState, player: PlayerId, range = 2): { challengerId: string; defenderId: string }[] {
  const pa = state.pendingAttack
  if (!pa || pa.stage !== 'before_roll' || responsesBlocked(state, player)) return []
  if (state.units[pa.attackerId].playerId === player) return []
  const defenders = attackDefenders(state, player)
  const out: { challengerId: string; defenderId: string }[] = []
  for (const u of Object.values(state.units)) {
    if (u.playerId !== player || !u.position || defenders.includes(u.id)) continue
    for (const d of defenders) {
      if (withinRange(state, player, u.position, state.units[d].position!, range)) out.push({ challengerId: u.id, defenderId: d })
    }
  }
  return out
}

// Habilidades Response de unidad que `player` puede usar en la ventana abierta.
// Las Response de unidad son decisiones del jugador: se ofrecen en la ventana del
// momento que dice su texto y cada una se usa como mucho una vez por ventana.
export function responseAbilityOptions(state: GameState, player: PlayerId): ResponseAbilityOption[] {
  const pending = state.pendingResponse
  if (!pending || pending.forPlayerId !== player) return []
  return responseAbilityOptionsFor(state, player, pending)
}

// Dado que falla con esta Accuracy (para Inspiring Presence)
function missed(roll: number, accuracy: number, critThreshold: number): boolean {
  return roll === 1 || (roll < critThreshold && roll + accuracy < 4)
}

export function responseAbilityOptionsFor(state: GameState, player: PlayerId, pending: PendingResponse): ResponseAbilityOption[] {
  const t = pending.trigger
  const pa = state.pendingAttack
  const duringAttack = t === 'before_attack_roll' || t === 'after_attack_roll' || t === 'after_combat_damage'
  if (duringAttack && (!pa || responsesBlocked(state, player))) return []
  const attacker = pa ? state.units[pa.attackerId] : null
  const ownAttack = !!attacker && attacker.playerId === player && !!attacker.position
  const primary = pa && attacker ? targetAt(state, pa.primaryKey, attacker.playerId) : null
  const challengers = t === 'before_attack_roll' ? new Set(challengeOptions(state, player).map(o => o.challengerId)) : new Set<string>()
  const out: ResponseAbilityOption[] = []
  for (const u of Object.values(state.units)) {
    if (u.playerId !== player || !u.position) continue
    u.abilities.forEach((a, i) => {
      const d = a.abilityData
      if (a.type !== 'RSP' || !d || u.energy < (a.energyCost ?? 0) || pending.used?.includes(`${u.id}:${i}`)) return
      const near = (range: number) => ownAttack && u.id !== attacker!.id && withinRange(state, player, u.position!, attacker!.position!, range)
      const add = (extra: Partial<ResponseAbilityOption> = {}) => out.push({ unitId: u.id, abilityIndex: i, ...extra })
      switch (d.type) {
        case 'challenge':
          if (challengers.has(u.id)) add()
          break
        case 'psycho_frame':           // [Before Attack Roll] otro atacante a [Range 3]: +1 Strength por Strength Upgrade
          if (t === 'before_attack_roll' && near(d.range ?? 3) && upgradeCount(u, 'attack') > 0) add()
          break
        case 'strength_per_ally_nearby':   // Coordinated Payload: esta unidad ataca con aliados a [Range 3]
          if (t === 'before_attack_roll' && ownAttack && u.id === attacker!.id &&
              Object.values(state.units).some(o => o.id !== u.id && o.playerId === player && o.position && withinRange(state, player, u.position!, o.position, d.range ?? 3))) add()
          break
        case 'inspiring_presence':     // [After Attack Roll] otro aliado a [Range 2] ataca: repite hasta 3 fallos
          if (t === 'after_attack_roll' && near(d.range ?? 2) && pa!.rolls.some(r => missed(r, pa!.accuracy ?? 0, pa!.critThreshold))) add()
          break
        case 'permet_burst':           // [After Attack Roll] esta unidad o un aliado a [Range 3] ataca: un dado pasa a crítico
          if (t === 'after_attack_roll' && ownAttack && (u.id === attacker!.id || near(d.range ?? 3)) && pa!.rolls.some(r => r < pa!.critThreshold)) add({ choose: 'die' })
          break
        case 'push_on_attack':         // Toss Away: [After Attack Roll] si ataca, Push 2 al objetivo
          if (t === 'after_attack_roll' && ownAttack && u.id === attacker!.id && primary?.kind === 'unit') add()
          break
        case 'stun_on_damage':         // Stunning Shot: [After Combat Damage] cada objetivo avanza 1 en el Timeline
          if (t === 'after_combat_damage' && ownAttack && u.id === attacker!.id && pa!.targetIds.some(id => state.units[id]?.position)) add()
          break
        case 'slow_near_rws': {        // Lockdown: [After Combat Damage] si atacó a un enemigo junto a su Corax, Slow
          const target = primary?.kind === 'unit' ? state.units[primary.id] : null
          if (t === 'after_combat_damage' && ownAttack && u.id === attacker!.id && target?.position &&
              alliedRws(state, player, d.rws ?? 'corax').some(r => r.ownerUnitId === u.id && gridDistance(r.position!, target.position!) === 1)) add()
          break
        }
        case 'damage_after_move':      // Blitzing Slash: daño a cada enemigo al que se ha puesto adyacente
          if (t === 'after_move' && pending.movedUnitId === u.id && (pending.newlyAdjacent ?? []).some(k => targetAt(state, k, player))) add()
          break
        // ── Deluxe Set 01 ──
        case 'set_crits':              // Newtype Reflexes: [After Attack Roll] si esta unidad ataca, 2 dados a crítico
          if (t === 'after_attack_roll' && ownAttack && u.id === attacker!.id && pa!.rolls.some(r => r < pa!.critThreshold)) add({ choose: 'die', count: d.amount ?? 2 })
          break
        case 'slow_on_attack': {       // Cowardly Shot: [After Combat Damage] si esta unidad atacó, Slow al objetivo
          const target = primary?.kind === 'unit' ? state.units[primary.id] : null
          if (t === 'after_combat_damage' && ownAttack && u.id === attacker!.id && target?.position) add()
          break
        }
        case 'guard':                  // Guard: [After Attack Roll] si hizo Challenge en este ataque, gana un Shield
          if (t === 'after_attack_roll' && (pa?.challengers ?? []).includes(u.id)) add()
          break
        case 'tri_star':               // Tri-Star Assault: un enemigo a [Range 4] atacó a otro aliado → 3 de daño
          if (t === 'after_combat_damage' && pa && attacker?.position && attacker.playerId !== player && !pa.targetIds.includes(u.id) &&
              pa.targetIds.some(id => state.units[id]?.playerId === player) && withinRange(state, player, u.position!, attacker.position, d.range ?? 4)) add()
          break
        case 'artillery_support':      // Artillery Support: daño a cada enemigo a [Range 3] atacado por otro aliado
          if (t === 'after_combat_damage' && ownAttack && u.id !== attacker!.id &&
              pa!.targetIds.some(id => state.units[id]?.position && state.units[id].playerId !== player && withinRange(state, player, u.position!, state.units[id].position!, d.range ?? 3))) add()
          break
        case 'damage_enemy_moved_adjacent': {   // Reactive Fire: el enemigo que acaba su movimiento a su lado recibe 2
          const moved = pending.movedUnitId ? state.units[pending.movedUnitId] : null
          if (t === 'after_enemy_advance' && moved?.position && moved.playerId !== player && gridDistance(moved.position, u.position!) === 1) add()
          break
        }
        case 'damage_after_dash': {    // Char Kick: tras un Dash, daño a un enemigo adyacente (a elegir)
          if (t !== 'after_move' || !pending.dashed || pending.movedUnitId !== u.id) break
          const targets = getNeighbors(u.position!).map(hexKey).filter(k => { const x = targetAt(state, k, player); return x && x.kind !== 'rws' })
          if (targets.length) add({ choose: 'target', targets })
          break
        }
      }
    })
  }
  return out
}

// Protective Shot: unidades propias que pueden disparar a la unidad enemiga que acaba de moverse.
export function protectiveShooters(state: GameState, player: PlayerId, card: TacticsCard): { unitId: string; weapon: Weapon }[] {
  const movedId = state.pendingResponse?.movedUnitId
  const moved = movedId ? state.units[movedId] : null
  const e = card.effectData
  if (!moved?.position || moved.playerId === player || !e) return []
  const key = hexKey(moved.position)
  const out: { unitId: string; weapon: Weapon }[] = []
  for (const u of Object.values(state.units)) {
    if (u.playerId !== player || !u.position || (card.signature && u.signature !== card.signature)) continue
    if (gridDistance(u.position, moved.position) > (e.range ?? 3)) continue
    const weapon = u.weapons.find(w => w.name === e.weapon)
    if (weapon && checkAttackTargetWith(state, u.id, weapon, key).ok) out.push({ unitId: u.id, weapon })
  }
  return out
}

// ─── QUIÉN DECIDE ─────────────────────────────────────────────────────────────

// Hay un movimiento y ataque pendientes listos para resolverse (ya no hay ataque en curso)
export function followUpReady(s: GameState): boolean {
  return !!s.pendingFollowUp && !s.pendingAttack && !s.pendingResponse && !s.pendingForcedMove && !s.pendingDice
}

// Jugador que debe actuar ahora: el que tira los dados pendientes (modo mesa), el que
// elige un Push / Pull, el que responde si hay una ventana abierta, o el activo.
export function actingPlayer(s: GameState): PlayerId {
  return s.pendingDice?.forPlayerId ?? s.pendingForcedMove?.forPlayerId ?? s.pendingResponse?.forPlayerId
    ?? (followUpReady(s) ? s.pendingFollowUp!.playerId : null) ?? s.activePlayerId
}

// ─── DELUXE SET 01 ────────────────────────────────────────────────────────────

// Entrenched (Guntank DX01): "While this unit is on or adjacent to an Objective, it gains
// [Strength +2] and can't be moved by enemies."
export function isEntrenched(state: GameState, unitId: string): boolean {
  const u = state.units[unitId]
  if (!u?.position || !u.abilities.some(a => a.type === 'ONG' && a.abilityData?.type === 'entrenched')) return false
  return Object.values(state.board).some(h => h.objectiveToken && gridDistance(h.coord, u.position!) <= 1)
}
