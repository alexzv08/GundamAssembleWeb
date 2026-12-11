// AUTO-GENERADO por scripts/sync-shared.mjs desde server/src — NO EDITAR AQUÍ.
import type { Unit, HexCoord, RemoteWeapon, TerrainType } from './units'
import type { BoardMap } from './board'
import type { Timeline } from './timeline'
import type { TacticsState, PendingResponse, PendingAttack } from './tactics'

export type PlayerId = 'player1' | 'player2'
export type GamePhase = 'setup' | 'phase1' | 'phase2' | 'finished'

export type LogCategory = 'move' | 'attack' | 'ability' | 'card' | 'objective' | 'end'

export interface LogEntry {
  message: string
  playerId: PlayerId
  round: number | null
  category: LogCategory
  hexes: string[]
}

// Estado de la activación en curso (se reinicia al activar cada unidad).
export interface ActivationState {
  unitId: string
  advanced: boolean          // ya hizo su Advance (solo uno por activación)
  moved: boolean             // se ha movido por cualquier medio (Firing Line)
  usedCommands: number[]     // índices de habilidades Command ya usadas (1 vez cada una)
  cardPlayed: boolean        // máx. 1 carta de Tactics por activación
  freeDashes: number         // Dash adicionales a TL 0 (Zaku Bazooka)
  freeAttacks: number[]      // ataques adicionales a TL 0 (índice de arma)
  attacksMade: number[]      // índices de armas con las que ya atacó esta activación
  strengthBonus: number      // bonos temporales de Command (Full Power, etc.)
  weaponStrengthBonus: Record<string, number>  // bono por nombre de arma (Frenzied Charge)
  accuracyBonus: number
  destroyUpgradeOnHit: boolean
  speedBonus: number         // Full System Burn
  hover: boolean             // Hover solo esta activación
  damageBonus: number        // daño extra en los ataques de esta activación
  nextAttackStrength?: number  // Strength solo para el siguiente ataque de la activación (Systematic Elimination)
  deployed: boolean          // la unidad se desplegó al empezar esta activación
  mustAdvance?: boolean      // se desplegó en una Base ocupada: lo primero es hacer Advance a un hex legal
  // ── Deluxe Set 01 ──
  weaponBuffs?: Record<string, { range: number; ignoreLos: boolean }>   // Long Range Assault (por nombre de arma)
  extraTargets?: Record<string, { count: number; range: number }>       // Saturated Fire (Oggo): enemigos adicionales
  nextAttackIgnoreLos?: boolean   // Through the Debris: el siguiente ataque ignora la LoS
  tlDiscount?: Record<string, number>   // Hyperspeed: TL de menos para un arma (mín. 1)
  collisionBonus?: number         // Veteran Swing: daño de colisión extra de esta unidad
  /** Ataques adicionales de otras unidades durante esta activación (Three Man Team, Three-Pronged Assault, Dig In) */
  extraAttacks?: ExtraAttack[]
}

// Ataque adicional concedido por una carta: lo hace `unitId` (que puede no ser la unidad activa)
export interface ExtraAttack {
  unitId: string
  tl: number                 // TL que paga el ataque
  maxWeaponTl?: number       // solo con armas de este TL o menos ("[Timeline 2] attack")
  weapon?: string            // solo con esta arma
  targetId?: string          // solo contra este objetivo
  source: string             // carta que lo concede
}

// Fichas en el tablero que no son unidades ni Garrisons (Deluxe Set 01)
//  space_mine:        Zaku Minelayer; detona cuando un enemigo acaba un movimiento en ella o al lado
//  fusion_charge:     Operation Gravedigger; igual, 1 de daño y Fracture, y sale de la partida
//  interaction_point: Operation Gravedigger; la primera unidad que acaba su movimiento en él recoge 2 Fusion Charges
export interface FieldToken {
  id: string
  kind: 'space_mine' | 'fusion_charge' | 'interaction_point'
  owner: PlayerId | null
  sourceUnitId: string | null   // unidad que la colocó (y que hace el daño al detonar)
  position: HexCoord
}

// Resumen del último ataque, para mostrar los dados en la UI
export interface AttackReport {
  attackerId: string
  weaponName: string
  rolls: number[]
  rerolled: number[]
  targets: { id: string; kind: 'unit' | 'garrison' | 'rws'; hits: number; crits: number; damage: number; defeated: boolean }[]
}

// Reglas propias del escenario que cambian el juego
export interface ScenarioRules {
  /** Azure Fang: los Objetivos son cajas que se recogen y transportan; cada una vale `vp` al final de cada fase */
  supplyCrates?: { vp: number }
}

export interface GameState {
  gameId: string
  vsBot?: boolean            // partida contra la máquina (el consejero solo está disponible en ellas)
  phase: GamePhase
  activePlayerId: PlayerId
  activeUnitId: string | null
  lastActivePlayer: PlayerId | null
  roundNumber: number
  hasUsedPrimaryAction: boolean
  activation: ActivationState | null
  board: BoardMap
  units: Record<string, Unit>
  rws: Record<string, RemoteWeapon>
  timeline: Timeline
  players: {
    player1: PlayerState
    player2: PlayerState
  }
  actionLog: GameAction[]
  log: LogEntry[]
  lastAttack: AttackReport | null
  winner: PlayerId | null
  winReason?: string
  pendingResponse: PendingResponse | null
  pendingAttack: PendingAttack | null
  /** Push / Pull esperando a que el jugador elija el siguiente hex (ver engine.ts) */
  pendingForcedMove?: PendingForcedMove | null
  pendingDice?: PendingDice | null
  mesa?: boolean             // modo mesa: partida real apuntada en la app (dados a mano, un jugador lleva los dos bandos)
  /** Sandbox de pruebas: un jugador lleva los dos bandos y puede editar la partida (sandbox.ts) */
  sandbox?: SandboxSettings
  /** Acción que una unidad hace fuera de turno al acabar el ataque en curso (Iron-Blooded Tenacity) */
  pendingFollowUp?: PendingFollowUp | null
  /** Unidades que han recibido daño en la acción en curso (ventana after_damage al acabarla) */
  pendingDamaged?: string[]
  /** Movimiento de una unidad con habilidades "after it moves / Dashes" (ventana after_move al acabar la acción) */
  pendingMoved?: { unitId: string; newlyAdjacent: string[]; dashed: boolean } | null
  /** Ventanas de Response en espera fuera de un ataque (se abren al cerrar la actual) */
  responseQueue?: PendingResponse[]
  /** Fichas en el tablero: Space Mines, Fusion Charges y Puntos de Interacción */
  tokens?: Record<string, FieldToken>
  /** Unidades enemigas que han recibido daño que no es de combate en esta acción (Colony Suppression) */
  pendingNoncombat?: string[]
  /** Unidad del jugador activo que acaba de terminar un movimiento propio (Protective Shot, Reactive Fire…) */
  pendingEnemyMove?: string | null
  /** Reglas del escenario (cajas de suministros de Azure Fang…) */
  scenarioRules?: ScenarioRules
  /** Reloj del jugador que debe actuar (lo pone el servidor de salas, no el motor) */
  turnClock?: TurnClock | null
}

export interface SandboxSettings {
  /** Dados forzados: se usan en orden antes que el azar */
  dice: number[]
  /** Los dados los introduce el jugador (como en el modo mesa) */
  manualDice: boolean
}

// Cambios que el sandbox puede hacer en la partida (los valida y aplica el servidor)
export type SandboxEdit =
  | { op: 'move_unit'; unitId: string; to: HexCoord | null }           // null = a la Reserva
  | { op: 'set_unit'; unitId: string; hp?: number; energy?: number; upgrades?: { attack?: number; movement?: number; shield?: number }; status?: ('slow' | 'fracture' | 'disarm')[] }
  | { op: 'set_round'; unitId: string; round: number | null; top?: boolean }   // null = fuera del Timeline
  | { op: 'activate'; unitId: string }                                 // empieza ya la activación de esa unidad
  | { op: 'end_activation' }                                           // termina la activación en curso (sin exigir acción primaria)
  | { op: 'reset_activation' }                                         // la unidad activa recupera todas sus acciones
  | { op: 'add_unit'; cardId: string; playerId: PlayerId; to?: HexCoord | null }
  | { op: 'remove_unit'; unitId: string }
  | { op: 'set_hex'; key: string; terrain?: TerrainType; elevation?: number }
  | { op: 'set_garrison'; key: string; owner: PlayerId | null }
  | { op: 'set_upgrade_token'; key: string; type: 'attack' | 'movement' | 'shield' | 'energy' | null }
  | { op: 'set_objective'; key: string; vp: number | null; controlledBy?: PlayerId | null }
  | { op: 'move_rws'; rwsId: string; to: HexCoord | null }
  | { op: 'set_hand'; playerId: PlayerId; cardIds: string[] }
  | { op: 'set_vp'; playerId: PlayerId; vp: number }
  | { op: 'set_phase'; phase: 'phase1' | 'phase2' }
  | { op: 'clear_pending' }                                            // cancela ataques, ventanas y elecciones a medias
  | { op: 'set_dice'; dice?: number[]; manualDice?: boolean }

export interface PendingFollowUp {
  unitId: string
  playerId: PlayerId
  /** Hexes que puede moverse ("Moves 2") y arma del ataque a Timeline 0 */
  move: number
  weaponName: string
  source: string
}

/** Previsión de un ataque antes de confirmarlo (la calcula el servidor con las mismas reglas) */
export interface AttackPreview {
  dice: number
  accuracy: number
  critThreshold: number
  hitChance: number          // por dado, de 0 a 1
  expectedHits: number
  critChance: number         // probabilidad de al menos un crítico
  shields: number            // Shields activos del objetivo principal
  damageBonus: number
  expectedDamage: number
  killChance: number         // probabilidad de derrotar al objetivo principal (sin efectos de crítico)
  targets: number            // objetivos que alcanza el ataque (áreas, ataques a adyacentes)
}

/** Jugada recomendada por el consejero (planner.ts): la activación completa y por qué */
export interface PlaySuggestion {
  steps: string[]            // pasos en texto ("Avanza a 4,7", "Ataca a Zaku con Beam Rifle")
  actions: GameAction[]      // las mismas acciones, por si el jugador quiere hacerlas
  score: number              // valor en "VP equivalentes" (solo para comparar jugadas)
  parts: { label: string; value: number }[]   // de dónde sale el valor
  end: string                // hex donde termina la unidad
  target: string | null      // hex atacado
  tl: number                 // Timeline que gasta
}

export interface TurnClock {
  playerId: PlayerId
  kind: 'activation' | 'response' | 'choice'
  /** Duración total y tiempo que quedaba al enviar el estado */
  seconds: number
  remainingMs: number
}

/** Paso de un Push / Pull que elige el jugador que lo causa */
export interface ForcedMoveRequest {
  unitId: string
  mode: 'push' | 'pull'
  sourceKey: string
  /** Paso actual (1-based) y total de hexes del efecto */
  step: number
  total: number
  /** Hexes válidos para este paso; también se puede parar (Q&A 7) */
  options: HexCoord[]
  /** Hexes bloqueados (terreno más alto, unidades, Garrisons, RWS, Bases): elegirlos es chocar (2 de daño) */
  collisions?: HexCoord[]
}

export interface PendingForcedMove {
  forPlayerId: PlayerId
  /** Acción que provocó el movimiento y quién la envió: se vuelve a resolver con las elecciones */
  action: GameAction
  actorId: PlayerId
  /** Dados ya tirados en esa acción (se reutilizan al volver a resolverla) */
  rolls: number[]
  /** Elecciones por cada Push/Pull de la acción, en orden; null = parar */
  plans: (HexCoord | null)[][]
  /** Índice del Push/Pull (dentro de plans) al que corresponde la pregunta */
  planIndex: number
  request: ForcedMoveRequest
}

/** Modo mesa: la acción espera los dados que el jugador ha tirado en la mesa real */
export interface PendingDice {
  forPlayerId: PlayerId      // quién tira (el que envió la acción)
  action: GameAction
  actorId: PlayerId
  /** Dados ya introducidos para esta acción (se reutilizan al volver a resolverla) */
  rolls: number[]
  /** Elecciones de Push / Pull ya hechas en esta acción */
  plans: (HexCoord | null)[][] | null
  count: number              // cuántos dados faltan
  reason: string             // para qué ("Zaku ataca con Zaku Bazooka")
}

export interface PlayerState {
  id: PlayerId
  name: string
  vp: number
  tactics: TacticsState
  squadUnitIds: string[]
  deployHex: HexCoord | null
  garrisonsRescued: number
  garrisonsDefeated?: number
}

export type GameAction =
  | { type: 'ADVANCE'; unitId: string; to: HexCoord }
  | { type: 'ATTACK'; unitId: string; weaponIndex: number; targetId: string; aim?: AreaAim; spendEnergy?: number; extraTargetIds?: string[] }
  | { type: 'DASH'; unitId: string; to: HexCoord }
  | { type: 'ENERGIZE'; unitId: string }
  | { type: 'RESCUE'; unitId: string; garrisonId: string }
  | { type: 'ATTACK_GARRISON'; unitId: string; weaponIndex: number; garrisonId: string }
  | { type: 'ATTACK_RWS'; unitId: string; weaponIndex: number; rwsId: string }
  | { type: 'PLAY_CARD'; unitId: string; cardId: string; targetId?: string; targetHex?: HexCoord; choice?: string; choices?: string[]; aim?: AreaAim }
  | { type: 'USE_ABILITY'; unitId: string; abilityIndex: number; targetId?: string; targetHex?: HexCoord; choice?: string; choices?: string[] }
  | { type: 'SET_AUTO_RESPONSES'; unitId: string; enabled: boolean }
  | { type: 'USE_RESPONSE_ABILITY'; unitId: string; abilityIndex: number; targetId?: string; choice?: string }
  | { type: 'END_ACTIVATION'; unitId: string }
  | { type: 'PLAY_RESPONSE'; cardId: string; targetId?: string }
  | { type: 'PASS_RESPONSE' }
  | { type: 'CHOOSE_FORCED_MOVE'; to: HexCoord | null }
  | { type: 'SUBMIT_DICE'; values: number[] }
  | { type: 'MESA_DRAW'; cardIds: string[]; player?: PlayerId }   // player: en el registro de partidas físicas, de quién son (por defecto quien la envía)
  | { type: 'SURRENDER' }
  | { type: 'FOLLOW_UP'; to: HexCoord | null; targetId: string | null }
  | { type: 'DROP_CRATE'; unitId: string }                       // Azure Fang: soltar la caja de suministros
  | { type: 'PLACE_CHARGES'; unitId: string; hexes: HexCoord[] }  // Gravedigger: colocar hasta 2 Fusion Charges a [Range 3]

// Resumen de una partida terminada (lista de repeticiones)
export interface ReplaySummary {
  id: string
  createdAt: string
  mapId: string
  players: { player1: string; player2: string }
  winner: PlayerId | null
  winReason: string
  vp: { player1: number; player2: number }
  steps: number
  vsBot: boolean
  /** Partida física apuntada en la app (modo mesa) */
  physical?: boolean
  /** Solo en la lista del propio jugador: con qué bando jugó */
  mySide?: PlayerId
}

// Colocación de una plantilla de área ("SP"): la cuña se gira (facing 0-5,
// ver coneHexes) y la flor se centra en cualquier hex a alcance (center).
// Sin ella el motor elige la colocación que más enemigos alcanza con el objetivo.
export interface AreaAim {
  facing?: number
  center?: HexCoord
}
