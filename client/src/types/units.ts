// AUTO-GENERADO por scripts/sync-shared.mjs desde server/src — NO EDITAR AQUÍ.
// Terreno según el Core Rulebook v1.2 ("Elevation and Special Terrain").
// La elevación va aparte (Hex.elevation); los valores elevation_N se conservan
// solo por compatibilidad con mapas antiguos y se tratan como terreno normal.
export type TerrainType =
    | 'normal' | 'water' | 'debris' | 'impassable' | 'minovsky'
    | 'elevation_1' | 'elevation_2' | 'elevation_3'

// ─── REMOTE WEAPON SYSTEMS ────────────────────────────────────────────────────
// RWS (Q&A 110): no son unidades; no bloquean LoS ni movimiento ni causan
// Engagement, pero nadie termina un movimiento en su hex. Se pueden atacar.
export type RwsKind = 'bit_stave' | 'corax' | 'isvara'

export interface RemoteWeapon {
    id: string
    kind: RwsKind
    name: string
    owner: 'player1' | 'player2'
    ownerUnitId: string
    position: HexCoord | null   // null = en la reserva de su unidad
    vp: number
}

export interface HexCoord {
    q: number
    r: number
}

// ─── WEAPON EFFECTS ───────────────────────────────────────────────────────────
// trigger:
//   always              → efecto pasivo del arma (p.ej. ignorar LoS, atacar adyacentes)
//   before_attack_roll  → se resuelve antes de tirar (p.ej. Pull)
//   after_attack_roll   → tras la tirada, antes del daño (p.ej. desactivar Shields)
//   after_combat_damage → tras el daño

export type WeaponEffectTrigger = 'always' | 'before_attack_roll' | 'after_attack_roll' | 'after_combat_damage'

export type WeaponEffectType =
    | 'ignore_los'                 // "This attack ignores Line of Sight."
    | 'also_target_adjacent'       // "This attack also targets each enemy adjacent to the target."
    | 'bonus_damage'               // [Damage +X]
    | 'bonus_damage_near_objective'
    | 'damage_per_crit'            // [Damage +1] por cada crit (max)
    | 'damage_per_upgrade'         // [Damage +1] por cada Upgrade (de un tipo o todos) (max)
    | 'strength_per_upgrade'       // [Strength +1] por cada Upgrade de un tipo
    | 'extra_dice'                 // "Roll N additional dice"
    | 'deactivate_shields'         // "Deactivate all [Shield] Upgrades on the target."
    | 'destroy_upgrade'
    | 'slow' | 'fracture' | 'disarm'
    | 'gain_upgrade'
    | 'push' | 'pull'
    | 'move_toward_target'         // "Move 1 towards the target ignoring terrain penalties."
    | 'repeat_attack'              // "Repeat this attack at [Timeline 0] without this ability."
    | 'free_dash'                  // "Make an additional Dash at [Timeline 0]."
    | 'self_move'                  // "This unit Moves N, ignoring Engagement." (el jugador elige el hex)
    | 'splash_damage'              // (legado) daño a adyacentes al objetivo
    | 'strength_per_ally'          // Epic Shot: [Strength +N] por cada otro aliado a [Range R]
    | 'capture_objective_near_target'  // Claiming Vengeance
    | 'strength_per_rws_adjacent'  // Beam Rifle de Aerial: [Strength +1] por cada RWS aliada adyacente al objetivo
    | 'damage_adjacent_to_rws'     // Beam Saber de Darilbalde: daño a cada enemigo adyacente a su Iśvara
    // ── Deluxe Set 01 ──
    | 'strength_vs_vp'             // Hyper Bazooka: [Strength +N] contra enemigos de threshold VP o más
    | 'strength_vs_carrier'        // Twin Mega Particle Gun: [Strength +N] contra Carriers
    | 'accuracy_bonus'             // [Accuracy +N] del arma
    | 'energy_for_strength'        // Arm Mega Particle Cannon: gastar hasta max Energy por [Strength +amount] cada una
    | 'allies_converge'            // Three-Pronged Assault: los aliados a [Range max] se acercan amount y pueden atacar

export interface WeaponEffect {
    trigger: WeaponEffectTrigger
    type: WeaponEffectType
    target?: 'self' | 'target' | 'adjacent_enemies'
    amount?: number
    max?: number
    upgradeType?: 'shield' | 'attack' | 'movement' | 'energy' | 'any'
    threshold?: number
}

// ─── ABILITY EFFECTS ──────────────────────────────────────────────────────────

export type AbilityEffectType =
    // ── Ongoing (pasivas) ──
    | 'extended_crit_threshold'    // Zero System: 7 y 8 cuentan como crit
    | 'accuracy_bonus'
    | 'strength_vs_damaged'
    | 'strength_vs_status'         // Exploit Weakness
    | 'strength_per_damage_taken'  // Fight to the End
    | 'firing_line'                // si no se ha movido: +1 Accuracy, +1 Strength
    | 'strength_per_ally_nearby'   // Coordinated Payload
    | 'dash_range_bonus'           // Three-Times Faster
    | 'hover'                      // Hover (opcionalmente condicionado a Upgrades)
    | 'reroll_one_miss'
    | 'block_enemy_responses'      // Newtype Destroyer
    // ── Response automáticas ──
    | 'push_on_attack'             // Toss Away
    | 'stun_on_damage'             // Stunning Shot: cada objetivo dañado avanza en el Timeline
    | 'draw_on_multi_damage'       // Crowd Control
    | 'damage_after_dash'          // Char Kick
    | 'damage_after_move'          // Blitzing Slash
    | 'gain_after_rescue'          // Escape from Side 7 / Supply
    | 'heal_ally_after_rescue'
    // ── Command ──
    | 'buff_activation'            // Full Power / Checkmate: Strength/Accuracy este turno
    | 'status_enemy'               // No Escape / Sundering Strike
    | 'push_and_damage'            // Hunter's Edge
    | 'move'                       // "Move N"
    | 'self_damage_move'           // Alaya-Vijnana Exertion
    | 'rescue_at_range'            // Rescue Maneuver
    | 'grant_free_attack'          // Annihilate / Burst Attack: ataque adicional a TL 0
    | 'upgrade_ally_choice'        // White Base Unity: un aliado con ≤1 Upgrades gana uno a elegir
    | 'redistribute_upgrades'      // Material Transfer
    | 'move_toward_damaged'        // Zeon Zealotry
    | 'challenge'                  // Challenge: cambiarse por el aliado defensor
    | 'deploy_rws'                 // BIT Stave / Corax / Iśvara B Type Direct
    // ── Response automáticas de apoyo ──
    | 'slow_near_rws'              // Lockdown
    | 'permet_burst'               // Permet Burst: un dado pasa a crit
    | 'psycho_frame'               // Psycho-Frame Synchrony
    | 'inspiring_presence'         // Inspiring Presence: repetir hasta 3 fallos
    | 'fracture_enemy' | 'saturated_fire' | 'capture_objective'  // legado
    // ── Setup (al empezar la partida; ninguna unidad publicada las usa aún) ──
    | 'setup_upgrade'              // empieza con `amount` Upgrades de `upgradeType`
    | 'setup_energy'               // empieza con `amount` Energy
    // ── Deluxe Set 01 ──
    | 'set_crits'                  // Newtype Reflexes: N dados de su ataque pasan a crítico
    | 'move_ally'                  // Federation Icon: otro aliado (con rasgo) a N hexes se mueve
    | 'slow_on_attack'             // Cowardly Shot: tras el daño, Slow al objetivo
    | 'damage_enemy_moved_adjacent' // Reactive Fire: daño al enemigo que acaba su movimiento adyacente
    | 'weapon_buff'                // Long Range Assault: un arma gana alcance e ignora la LoS esta activación
    | 'entrenched'                 // Entrenched: junto a un Objetivo, +Strength y no la mueven los enemigos
    | 'gain_after_deploy'          // Fueled: al desplegarse gana Energy
    | 'guard'                      // Guard: si hizo Challenge en este ataque, gana un Shield
    | 'basic_model'                // Basic Model: 1 menos de penalización de Timeline al caer
    | 'repair_ally_per_rescue'     // Emergency Repairs
    | 'move_after_rescue'          // Attitude Control Vernier
    | 'repair_ally'                // Battlefield Assistance
    | 'move_then_push'             // Push Through: Move N y Push N (push) a un enemigo adyacente
    | 'tri_star'                   // Tri-Star Assault: daño al enemigo que atacó a otro aliado
    | 'transform_on_defeat'        // Emergency Escape: en vez de caer se transforma
    | 'transform_after_defeat'     // Vengeful Echo: al caer vuelve a la Reserva como su otra forma
    | 'noncombat_damage_bonus'     // Judgement of Zeon: +N al daño no de combate de aliados con el rasgo trait a range hexes
    | 'deploy_mines'               // Mine Cluster: despliega hasta N Space Mines a [Range R]
    | 'mine_thrusters'             // Mine Pack Thrusters: Move 1 hacia o desde una Space Mine y recoge las adyacentes
    | 'extra_target'               // Saturated Fire (Oggo): el arma ataca a N enemigos más a [Range R]
    | 'artillery_support'          // Artillery Support: daño a los enemigos atacados por otro aliado
    | 'ally_deals_damage'          // Call to Arms
    | 'setup_timeline'             // su ficha empieza `amount` rondas antes (negativo) o después

export interface AbilityEffect {
    type: AbilityEffectType
    amount?: number
    range?: number
    requiredUpgrades?: number
    upgradeType?: 'shield' | 'attack' | 'movement' | 'energy'
    threshold?: number
    dice?: number
    strength?: number
    accuracy?: number
    status?: 'slow' | 'fracture' | 'disarm'
    adjacentOnly?: boolean
    destroyUpgradeOnHit?: boolean
    weapon?: string               // arma del ataque adicional
    requiresWeapon?: string       // arma que debe haberse usado antes en la activación
    requiresObjectives?: number   // nº de Objetivos controlados necesarios
    rws?: RwsKind
    // Escalones de Fight to the End: [{ damage: 6, strength: 1 }, { damage: 12, strength: 1 }]
    steps?: { damage: number; strength: number }[]
    trait?: string                // rasgo que deben tener los aliados afectados
    push?: number                 // Push Through: hexes que empuja
    ignoreLos?: boolean           // Long Range Assault
    into?: string                 // Transform: cardId de la otra forma
}

// ─── WEAPON ───────────────────────────────────────────────────────────────────

export interface Weapon {
    name: string
    range: number
    strength: number
    tlCost: number
    effect?: string
    critEffect?: string
    effectData?: WeaponEffect | null
    critData?: WeaponEffect | null
    energyCost?: number
    // Plantilla de área ("Range: SP"), con la forma del diagrama de la carta:
    //  cone:    cuña de 60° con `range` hexes de fondo (War Edge, Twin Buster Rifle)
    //  pattern: forma fija respecto a la unidad (areaCells), girable en 6 orientaciones
    //  flower:  hex central a alcance + sus 6 vecinos (sin uso en las cartas oficiales)
    area?: 'cone' | 'flower' | 'pattern'
    /** Celdas de la plantilla `pattern` como [a, b] = a·dir(f) + b·dir(f+1) desde la unidad */
    areaCells?: [number, number][]
    /** Ignora la línea de visión por un efecto de la activación (Long Range Assault, Through the Debris) */
    ignoreLos?: boolean
}

// ─── ABILITY ──────────────────────────────────────────────────────────────────

export type AbilityType = 'CMD' | 'ONG' | 'RSP' | 'SETUP'

export interface Ability {
    name: string
    type: AbilityType
    description: string
    energyCost?: number
    tlCost?: number
    abilityData?: AbilityEffect | null
}

// ─── UNIT ─────────────────────────────────────────────────────────────────────

export interface Unit {
    id: string
    cardId?: string
    name: string
    shortName?: string           // nombre corto para la Timeline y el tablero
    signature?: string           // título de firma (p.ej. "Legendary Hero")
    model?: string               // modelo (RX-78-2…), para cartas como Three Man Team
    unitType: string
    traits: string[]

    maxHp: number
    vp: number
    startingTl: number

    currentHp: number
    energy: number
    position: HexCoord | null    // null = en la Reserva

    weapons: Weapon[]
    abilities: Ability[]

    statusEffects: StatusEffect[]
    upgrades: Upgrade[]

    playerId: 'player1' | 'player2'
    activated: boolean
    provisionalStats?: boolean   // stats de armas aún sin confirmar con la carta física
    autoResponses?: boolean      // false = no usar sus Response con coste de Energy (por defecto sí)
    /** Reservado para los Carriers del Q&A (naves que transportan unidades). Aún no hay
     *  ninguno publicado en la lista oficial, así que no tiene reglas: solo los datos. */
    carrier?: { capacity: number }
    /** Reinforcement (Ball / Oggo): al caer sale de la partida con su ficha del Timeline */
    reinforcement?: boolean
    /** Componentes en la reserva de la unidad (Space Mines del Zaku Minelayer, Fusion Charges recogidas) */
    supply?: { space_mine?: number; fusion_charge?: number }
    /** Fuera de la partida (Reinforcement derrotado): ni en el tablero ni en la Reserva */
    removed?: boolean
    /** Azure Fang: id del Objetivo (caja de suministros) que lleva */
    carrying?: string
}

export interface StatusEffect {
    type: 'disarm' | 'fracture' | 'slow'
}

// attack = Strength Upgrade, movement = Speed Upgrade.
// Los Shield se ponen boca abajo (active=false) al usarse y se reactivan al
// inicio de la siguiente activación de la unidad.
export interface Upgrade {
    type: 'attack' | 'movement' | 'shield' | 'energy'
    value: number
    active?: boolean
}
