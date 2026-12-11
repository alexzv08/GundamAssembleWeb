// AUTO-GENERADO por scripts/sync-shared.mjs desde server/src — NO EDITAR AQUÍ.
import type { Weapon } from './units'
import type { AreaAim } from './gameState'

// ─── CARD EFFECTS ─────────────────────────────────────────────────────────────

export type ResponseTrigger =
    | 'before_attack_roll' | 'after_attack_roll'   // durante un ataque (atacante o defensor)
    | 'after_combat_damage' | 'after_rescue' | 'after_enemy_advance'
    | 'after_damage'          // tras recibir daño de cualquier tipo (Sayla's Encouragement)
    | 'after_move'            // la unidad activa acaba de moverse (Blitzing Slash, Char Kick)
    | 'on_defeat'             // la unidad va a ser derrotada (Last Shooting)
    | 'after_noncombat_damage' // un enemigo acaba de recibir daño que no es de combate (Colony Suppression)

export interface CardEffect {
    type: 'heal_per_upgrade' | 'destroy_upgrade_and_slow' | 'destroy_upgrade_and_fracture' |
          'aoe_damage' | 'gain_shield_and_capture_objective' | 'move_and_push' |
          'reduce_incoming_damage' | 'counter_attack' | 'gain_upgrade_after_rescue' |
          'retaliate_damage' | 'damage_on_adjacent_enemy' |
          // ── Command oficiales ──
          'gain_upgrade' | 'status_adjacent' | 'repair' | 'energy_if_rescued' | 'push_adjacent' |
          'free_attack' | 'damage_per_own_upgrade' | 'aoe_status' | 'activation_move_buff' |
          'move' | 'move_and_rescue' | 'steal_upgrade' |
          // ── Response durante un ataque ──
          'attack_bonus' | 'reduce_damage' | 'set_crit' | 'reroll_misses' |
          // ── Response tras el daño ──
          'self_and_targets_damage' | 'gain_energy' |
          // ── Command (lista oficial) ──
          'destroy_upgrades' | 'strength_if_garrisons_defeated' | 'free_dash_and_attack' |
          // ── RWS ──
          'rws_damage' | 'dismantle' | 'reposition_near_rws' | 'rws_timeline_push' |
          // ── Elección del jugador ──
          'gain_upgrade_choice' | 'special_ops' | 'bit_assault' |
          // ── Response especiales ──
          'grant_challenge' | 'protective_shot' | 'prevent_defeat' |
          // ── Deluxe Set 01 ──
          'last_shooting' | 'move_after_enemy_move' | 'capture_and_attack' | 'reinforcement' | 'faction_move' |
          'slow_and_energize' | 'team_attacks' | 'garrison_move_rescue' | 'contest_objective' | 'mine_cascade' |
          'damage_enemy' | 'garrison_move_damage' | 'next_attack_buff' | 'faction_damage' | 'status_after_noncombat' |
          'ambush' | 'weapon_tl_discount' | 'damage_near_objective'
    range?: number
    amount?: number
    upgradeType?: string
    trigger?: ResponseTrigger
    side?: 'attacker' | 'defender'      // quién puede jugar la Response durante un ataque
    status?: 'slow' | 'fracture' | 'disarm'
    strength?: number
    accuracy?: number
    damage?: number
    weapon?: string                     // arma del ataque adicional
    threshold?: number
    requiresActiveTrait?: string        // la unidad activa / defensora debe tener este rasgo
    gainShield?: boolean
    destroyAttackerUpgrade?: boolean
    destroyTargetUpgrades?: boolean
    ifLowerVp?: boolean
    hover?: boolean
    energyIfFull?: number
    drawIfAtLeast?: number
    requiresAllyWithin?: number         // el atacante necesita otro aliado a esta distancia
    thenStatus?: 'slow' | 'fracture' | 'disarm'   // tras moverse, estado a enemigos a `thenRange`
    thenRange?: number
    perRwsAdjacentToTarget?: number     // Linked Strike
    perRwsWithin?: number               // BIT Shield: −1 daño extra por cada RWS aliada a esta distancia
    rws?: 'bit_stave' | 'corax' | 'isvara'
    range2?: number                     // Challenge concedido: distancia al aliado defensor
    // ── Deluxe Set 01 ──
    self?: boolean                      // Bold Stand: el Challenge lo hace la unidad de la firma (y recibe −amount)
    unit?: string                       // Reinforcements: cardId de la unidad que entra
    trait?: string                      // rasgo de las unidades aliadas afectadas
    models?: string[]                   // Three Man Team: modelos (RX-78-2…) que pueden atacar
    allDefenders?: boolean              // la reducción de daño vale para cada defensor
    maxAttackTl?: number                // Defensive Matrix: solo si el ataque cuesta este TL o menos
    collisionBonus?: number             // Veteran Swing: +daño de colisión esta activación
    retaliate?: number                  // Zeon Fortification: daño al atacante si el defensor sobrevive
    ifFewerVp?: boolean                 // Underdog Strike: el atacante vale menos VP que algún defensor
    clearStatus?: boolean               // Patch System: quita todos los estados
    ignoreLos?: boolean                 // Through the Debris
    drawIfDefeats?: number              // Clean Shot
    max?: number                        // número máximo de objetivos o unidades
}

// ─── TACTICS CARD ─────────────────────────────────────────────────────────────

// Tipos oficiales: Attack (sustituye al ataque primario), Command (durante tu
// activación) y Response (cuando se cumple su condición, en cualquier turno).
// faction = rasgo requerido para incluirla en el mazo ('' = sin requisito).
// signature = título de firma de la unidad que puede jugarla.
export interface TacticsCard {
    id: string
    name: string
    type: 'command' | 'response' | 'attack'
    faction: string
    signature?: string
    tlCost?: number
    effect: string
    effectData?: CardEffect | null
    weapon?: Weapon                     // cartas Attack: el arma con la que se ataca
    source?: string                     // de dónde salen los datos (web oficial, wiki…)
    /** Necesita un elemento de un escenario concreto (Evacuation Launches, Vantage Point…): no se puede incluir en el mazo sin él */
    scenario?: string
}

// ─── PENDING RESPONSE ─────────────────────────────────────────────────────────

export interface PendingResponse {
    trigger: ResponseTrigger
    forPlayerId: 'player1' | 'player2'
    side?: 'attacker' | 'defender'
    attackerUnitId?: string
    defenderUnitId?: string
    rescuerUnitId?: string
    movedUnitId?: string
    damagedUnitIds?: string[]           // after_damage: unidades propias que acaban de recibir daño
    newlyAdjacent?: string[]            // after_move: hexes de enemigos a los que se ha puesto adyacente
    dashed?: boolean                    // after_move: el movimiento fue un Dash
    used?: string[]                     // habilidades Response ya usadas en esta ventana ("unitId:índice")
}

// Habilidad Response de unidad que el jugador puede usar en la ventana abierta
export interface ResponseAbilityOption {
    unitId: string
    abilityIndex: number
    /** Elección que pide: un dado de la tirada o un objetivo (hexes válidos) */
    choose?: 'die' | 'target'
    targets?: string[]
    /** Cuántos dados se eligen (Newtype Reflexes: 2) */
    count?: number
}

// ─── TACTICS STATE ────────────────────────────────────────────────────────────

export interface TacticsState {
    deck: TacticsCard[]
    hand: TacticsCard[]
    discarded: TacticsCard[]
    usedResponseThisTurn: boolean
    /** Modo mesa: cartas robadas en la mesa real que el jugador aún tiene que decir cuáles son */
    toPick?: number
}

// ─── ATAQUE EN CURSO ──────────────────────────────────────────────────────────
// Un ataque se pausa en las ventanas "Before Attack Roll" y "After Attack Roll"
// si algún jugador puede responder, y se reanuda cuando todos pasan o responden.
export interface PendingAttack {
    attackerId: string
    weapon: Weapon
    primaryKey: string
    /** Colocación de la plantilla de área (armas "SP") */
    aim?: AreaAim
    targetKeys: string[]
    stage: 'before_roll' | 'after_roll' | 'after_damage'
    isRepeat: boolean
    bonusStrength: number
    bonusAccuracy: number
    bonusDamage: number
    reductions: Record<string, number>   // unitId → daño reducido
    destroyTargetUpgrades: boolean
    rolls: number[]
    rerolled: number[]
    disarmed: boolean
    critThreshold: number
    accuracy?: number                    // Accuracy contra el objetivo principal (para saber qué dados fallan)
    queue: PendingResponse[]             // ventanas que faltan por abrir
    targetIds: string[]                  // unidades atacadas (para efectos tras el daño)
    damagedIds: string[]                 // unidades que recibieron daño
    challengers?: string[]               // unidades que hicieron Challenge en este ataque (Guard)
    retaliations?: Record<string, number> // Zeon Fortification: defensor → daño al atacante si sobrevive
}
