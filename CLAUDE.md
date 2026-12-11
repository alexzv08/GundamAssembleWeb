# CLAUDE.md — Gundam Assemble Web

## Descripción del proyecto

Juego de táctica por turnos en tablero hexagonal, temática Gundam, multijugador en tiempo real. Implementa el **Core Rulebook v1.2** oficial de Gundam Assemble (06/11/2026). UI en español.

Fuentes oficiales: reglas en https://global.bandai-hobby.net/en-us/site/gundam-assemble/rules-qa/rules/ y unidades en https://global.bandai-hobby.net/en-us/site/gundam-assemble/unitlist/. El estado regla por regla está en `GAMEPLAN.md`.

---

## Cómo arrancar

```bash
# Servidor (puerto 3001)
cd server && npm run dev

# Cliente (puerto 5173)
cd client && npm run dev
```

---

## Verificación antes de entregar cambios

```bash
# 1. Copiar el código compartido al cliente (si se tocó server/src/types o los módulos compartidos)
node scripts/sync-shared.mjs

# 2. Servidor: tipos (código + tests + scripts) y tests del motor
cd server && npm run typecheck && npm test

# 3. Partidas completas bot contra bot (detecta bloqueos y estados inválidos)
cd server && npm run selfplay

# 4. Cliente: tipos y lint
cd client && npx tsc --noEmit -p tsconfig.app.json && npm run lint
```

### Reglas para no romper lo existente

- **Una sola fuente de verdad**: los tipos (`server/src/types/`) y los módulos `hexGrid.ts`, `timeline.ts`, `queries.ts` y `deckRules.ts` se editan SOLO en `server/src` y se copian al cliente con `node scripts/sync-shared.mjs`. Las copias llevan cabecera `AUTO-GENERADO`; un test falla si están desincronizadas.
- **Código compartido sin dependencias de Node**: los módulos compartidos solo importan tipos y otros módulos compartidos (nada de `fs`), y usan `import type`.
- **Engine autoritativo**: la validación vive en `server/src/game/`. El cliente usa `queries.ts` solo para resaltar hexes; nunca valida acciones.
- **Una copia por acción**: cada `apply*` de `actions.ts` hace `cloneState` una vez y luego muta esa copia; los helpers de `damage.ts`, `effects.ts`, `combat.ts`, `victory.ts` y `activation.ts` MUTAN el estado que reciben.
- **Derrotas siempre con `defeatUnit`** (damage.ts) y daño siempre con `damageUnit`/`damageAt`: así se aplican Shields, Fracture, VP, +2 TL y la vuelta a la Reserva de forma coherente.
- **Dados**: las funciones de ataque reciben un `rng: () => number` (d10). En producción es `Math.random`; en tests se pasa una secuencia fija con `dice(...)`.
- **Tests nuevos**: toda regla o efecto nuevo lleva al menos un test (caso base y caso de rechazo) en `server/src/game/__tests__/`: `units.test.ts` (armas y habilidades de cada unidad), `cards.test.ts` (cartas de Tactics), `officialData.test.ts` (datos contra la web) o `engine.test.ts` (reglas generales). Helpers comunes en `helpers.ts` (`cat` y `card` dan unidades y cartas del catálogo real).

### Registro de cambios

- Al terminar cualquier cambio, añadir una entrada al final de `## Changelog` con fecha, qué se hizo y archivos.
- Mantener `GAMEPLAN.md` al día (✅ / ⚠️ / ❌ por regla).

---

## Stack técnico

| Capa | Tecnología |
|------|-----------|
| Frontend | React 19 + TypeScript + Vite |
| 3D | Three.js 0.183 + React Three Fiber + Drei |
| Backend | Express 5 + Socket.io 4.8 |
| Auth / BD | Supabase |
| Tests | Vitest (servidor) |
| Datos del juego | JSON en `server/data/` |

---

## Arquitectura

```
scripts/sync-shared.mjs   — copia el código compartido de server/src a client/src

server/src/
  index.ts                — Express + Socket.io + middleware de auth (JWT de Supabase)
  types/                  — tipos (COMPARTIDOS → client/src/types)
  game/                   — MOTOR AUTORITATIVO
    hexGrid.ts            — (compartido) coordenadas, distancia, LoS oficial, movimiento (saltos, Impassable, Hover)
    timeline.ts           — (compartido) Timeline de 20 rondas, avance de fichas, desempates
    queries.ts            — (compartido) Engagement, presupuesto de movimiento, objetivos atacables, Accuracy por terreno
    deckRules.ts          — (compartido) validación de escuadra y mazo
    engine.ts             — processAction(): punto de entrada (turno → acción → fin de activación si la unidad cae); Push/Pull a elegir (pendingForcedMove)
    actions.ts            — apply* de cada acción + applyAction (dispatcher)
    activation.ts         — beginActivation (despliegue, Shields), endActivation, cambio de fase, fin de partida, startGame
    combat.ts             — resolveAttack: secuencia oficial de ataque (antes/después de la tirada, crits, daño)
    dice.ts               — Rng, rollMany y dados a mano del modo mesa (manualDice, NeedDice)
    damage.ts             — cloneState, damageUnit, defeatUnit, Garrisons, Push/Pull con colisiones, Shields
    effects.ts            — modificadores Ongoing, habilidades Command, Response automáticas, cartas de Tactics
    victory.ts            — disputa de Objetivos, puntuación por fase, ganador
    catalog.ts            — carga unit_library.json / card_library.json y construye las unidades
    createServerGame.ts   — GameState inicial (tablero, unidades en Reserva, Timeline, iniciativa, mazos)
    bot.ts                — IA del rival automático con niveles facil/normal/dificil/experto y estrategias (salas contra la máquina y self-play)
    planner.ts            — bot experto y consejero: planifica la activación completa y la puntúa en VP (planActivation, suggestPlays)
    tactician.ts          — táctico del bot (difícil y experto): Commands, cartas, Response, Push/Pull y movimientos pendientes simulados con el motor (evaluate, simulate, bestCommand…)
    upgradeValue.ts       — cuánto le sirve a cada unidad cada Upgrade (upgradeWorth, upgradeProfile) y repartos de Material Transfer (upgradeSplits)
    squads.ts             — escuadras predefinidas (data/squads) para el bot, el self-play y las simulaciones
    replay.ts             — repeticiones: estado inicial + acciones + dados (recordedAction) y reconstrucción (replayFrames)
    sandbox.ts            — sandbox de pruebas: partida al instante (createSandboxGame), editor (applySandboxEdit) y escenarios JSON
    tokens.ts             — fichas del tablero (Space Mines, Fusion Charges, Puntos de Interacción), cajas de Azure Fang y fin de movimiento (unitEndedMovement)
    maps.ts               — lista de mapas y validación de ids (sin rutas)
    invariants.ts         — invariantes del estado (checkInvariants), usadas por el self-play y los tests
    __tests__/            — tests del motor (helpers, engine, units, cards, officialData, invariants)
  rooms/roomManager.ts    — salas, cola, validación de escuadra, reconexión (solo el mismo userId), abandono, revancha, espectadores, modo mesa
  rooms/gameStore.ts      — partidas en curso y repeticiones en disco o Supabase (GAME_STORE=file|supabase|none)
  socket/gameEvents.ts    — eventos Socket.IO; GAME_ACTION → recordedAction (processAction + registro); reloj de turno; PREVIEW_ATTACK; SUGGEST_PLAYS; REMATCH, SPECTATE, REPLAY_*; CREATE_MESA, MESA_RIVAL, MESA_UNDO
  routes/                 — /api/maps, /api/units, /api/cards, /api/auth
server/data/
  units/unit_library.json — 28 unidades oficiales + 2 Reinforcement + 6 de la demo (formato v2)
  cards/card_library.json — 81 cartas de Tactics oficiales + 17 de la demo
  maps/                   — escenarios oficiales: DemoMap (Sleeping Leviathan), AzureFang, OperationLockdown, OperationGravedigger
  squads/alphaside.json   — 94 escuadras predefinidas de la comunidad (unidades + mazo)
server/scripts/
  self-play.ts            — partidas bot contra bot (npm run selfplay)
  bot-match.ts            — enfrenta dos niveles de bot y da el % de victorias (npm run duelo; --ua/--ub 0 sin valorar Upgrades por unidad, --con ids solo escuadras con esas unidades o cartas)
  progress.ts             — barra de progreso de las simulaciones (duelo, self-play)
  upgrade-profile.ts      — tabla de lo que gana cada unidad con cada Upgrade
  strategy-check.ts       — comprueba que las estrategias del experto juegan distinto (de dónde saca los VP, ataques, activaciones)
  simulation.ts           — simulación de combates: cada escuadra predefinida × cada estrategia del experto × N partidas (varios procesos, reanudable y ampliable)
  simulation-report.ts    — resume la simulación en summary.json (estrategias, mapas, bando, escuadras, unidades, cartas)
  export-physical.ts      — exporta las partidas físicas registradas (modo mesa) a JSONL para el modelo
  tournament.ts           — torneo de estrategias por escuadra (npm run torneo / torneo:informe)
  socket-smoke.ts         — prueba de la capa Socket.IO sin Supabase (npm run smoke)
  seed-catalog.ts         — vuelca el catálogo a Supabase

client/src/
  App.tsx                 — pantallas + socket + handlers de UI
  game/                   — copias compartidas + loaders/useGameData (datos de la API)
  screens/                — lobby, espera, selección de escuadra (usa deckRules), setup
  theme.ts                — sistema visual: colores (tú cian, rival rojo, ámbar = turno), tipografía, botones, chips
  components/ui/          — UnitPanel, TimelineBar, SideRail (Objetivos + registro/chat/leyenda), TacticsHand (CardFace),
                            DiceTray, ChoiceModal, MapThumb, UnitCardPreview (UnitModelViewer), SandboxPanel…
  game/sound.ts           — efectos de sonido sintetizados (Web Audio) y silencio
  game/useIsMobile.ts     — HUD compacto en pantallas de ≤ 760 px
  game/areaAim.ts         — colocación a mano de las plantillas de área (orientar la cuña, centrar la flor)
  game/links.ts           — enlaces ?sala= / ?ver= / ?repeticion=
  three/                  — escena 3D (GameScene: luz, niebla, cámara que sigue a la unidad activa; HexTile; UnitMesh con
                            peana, etiqueta y daño flotante; AttackTracer); models.ts asocia cardId → modelo GLB
public/models/            — modelos GLB comprimidos con meshopt (originales STL en assets-src/models, tools/stl-to-glb.mjs)
public/cards/             — arte oficial: units/<cardId>.webp, tactics/<cardId>.webp, portraits/<cardId>.webp (cardArt.ts)
tools/map-editor.html     — editor de mapas
```

---

## Flujo de una acción

```
[Cliente] clic → App.tsx calcula resaltados con queries.ts (reachableFor / attackableHexes)
    ↓  socket.emit('GAME_ACTION', { action })
[Servidor] gameEvents → processAction(state, action, playerId)
    ↓  comprueba fase y turno (las Response las puede enviar el rival)
    ↓  applyAction → apply* valida, clona, aplica (dados con rng del servidor)
    ↓  si la unidad activa ha caído → endActivation
    ↓  endActivation → contestObjectives → siguiente ficha → cambio de fase / fin de partida
io.emit GAME_STATE_UPDATE | PHASE_TRANSITION | GAME_OVER  (con lastAttack.rolls para el popup de dados)
```

---

## Reglas clave implementadas (Core Rulebook v1.2)

- **Activación**: una acción primaria obligatoria (Attack, Dash 2 TL, Energize 2 TL, Rescue 2 TL); Advance (3 hexes + Speed) una vez; cada Command una vez y sin gastar la primaria; máx. 1 carta de Tactics; no se termina sobre la Base.
- **Estado de la activación** en `GameState.activation` (advanced, usedCommands, cardPlayed, freeDashes, freeAttacks, bonos temporales). El cliente lo lee de ahí.
- **Ataque**: dados = Strength + Strength Upgrades + modificadores. Accuracy suma al dado salvo 1 (fallo) y 9-10 (crit). Impacto con 4+. Crit una vez por ataque. Daño = impactos + bonus − Shields activos (que se ponen boca abajo); Fracture +3 si el daño es 3+; Disarm repite los impactos y anula crits.
- **Engagement**: adyacente a enemigo a la misma elevación → −1 movimiento y debe atacar a un trabado.
- **Objetivos**: se disputan al terminar la activación; mayoría captura (neutral) o neutraliza (rival). Puntúan al final de cada fase.
- **Fin**: tras la Fase 2; empate → gana el último que actuó. También por `SURRENDER`, por abandono (5 min) o por agotar el reloj 3 veces seguidas (`forfeit` en victory.ts).
- **Plantillas de área**: `aim: { facing }` (cuña, `coneHexes`) o `aim: { center }` (flor) en ATTACK / PLAY_CARD; `resolveAim` elige la mejor si falta y queda fija en `pendingAttack.aim`.
- **Modo mesa** (`GameState.mesa`): partida real apuntada en la app. Un jugador lleva los dos bandos (actúa `actingPlayer`, en queries.ts) y los dados se introducen a mano: con `processAction(..., { manualDice: true })` la acción se para en `pendingDice` (cuántos dados y para qué) y `SUBMIT_DICE` la vuelve a resolver desde el mismo estado. Toda tirada nueva va con `rollMany(rng, n, motivo, jugador)` (dice.ts), nunca con `rng()` suelto en bucle. Sirve para **registrar partidas físicas**: la repetición (`ReplayRecord.manualDice`) se reproduce con los dados de las acciones `SUBMIT_DICE`; Deshacer quita también los pasos del registro.
- **Repeticiones**: toda acción que llega al motor desde la sala pasa por `recordedAction`; nada de `Math.random` en el motor fuera del `rng` (si no, las repeticiones dejan de ser exactas: el self-play lo comprueba).

---

## Datos de unidades (`server/data/units/unit_library.json`, v2)

Cada carta: `cardId, set, name, model, signature, traits[], hp, vp, tl, provisionalStats, weapons[{name, effect, crit, tlCost, range, strength, effectData, critData}], abilities[{name, effect, type: CMD|ONG|RSP|SETUP, energyCost, abilityData}]`.

- Los textos son los oficiales. `effectData` / `critData` / `abilityData` son la versión ejecutable (ver tipos en `types/units.ts`). Si `abilityData` falta, la habilidad se muestra pero no está implementada.
- Los valores numéricos de las armas, el tipo de cada habilidad y los costes de Energy vienen de la wiki comunitaria (`statsSource`), porque la web oficial solo los muestra en la imagen de la carta.
- `area` marca las armas con plantilla de área ("Range: SP"), con la forma del diagrama de la carta: `cone` (cuña de `range` de fondo), `pattern` (forma fija `areaCells`, celdas `[a, b]` = a·dir(f) + b·dir(f+1)) o `flower` (centro libre a alcance; sin uso oficial).
- `shortName`: nombre corto para la Timeline y las etiquetas del tablero.

## Cartas de Tactics (`server/data/cards/card_library.json`, v2)

`cardId, name, type: command|attack|response, faction (rasgo requerido), signature (título de firma), effect, effectData, weapon (cartas Attack), source`.

- `source: 'oficial'` = las 45 cartas de la lista oficial (ID, set, firma, rasgos y texto de Bandai; los números de las cartas Attack son de la wiki); `source: 'demo'` = cartas de la demo previa.
- Las Response con `trigger: before_attack_roll | after_attack_roll` y `side: attacker | defender` se juegan durante un ataque: `combat.ts` pausa el ataque (`GameState.pendingAttack`) y abre una ventana por jugador (atacante primero). `canPlayResponseCard` (queries.ts, compartido) decide si una carta es jugable.

---

## Remote Weapon Systems

`GameState.rws: Record<id, RemoteWeapon>` (BIT Stave, Corax, Iśvara B Type). `position: null` = en la reserva de su unidad. Se crean en `createServerGame` para cada unidad con habilidad `deploy_rws`. Consultas en `queries.ts` (`rwsAt`, `alliedRws`, `rwsAdjacentTo`, `rwsDeployHexes`, `isEmptyHex`); destrucción con `destroyRws` (damage.ts); se atacan con la acción `ATTACK_RWS`.

---

## Sistema de coordenadas

Offset **odd-r** (pointy-top): `q` = columna, `r` = fila; las filas impares se desplazan media celda a la derecha. La distancia se calcula en cúbico. Conversión a 3D en `client/src/three/hexUtils.ts`.

---

## Changelog

<!-- Formato: ### YYYY-MM-DD — Título breve -->
<!-- Incluir: qué se hizo, archivos modificados -->

### 2026-06-08 — Deploy phase eliminada del TODO
- El spawn ya funciona como se diseñó: automático en el primer turno de la unidad y al respawnear tras morir, siempre en `deployHex` o vecino libre. No hay deploy manual.
- Actualizada descripción en mecánicas funcionales y eliminado el ítem del TODO.

### 2026-06-08 — Selección de escuadra y mazo de tácticas
- Paso 1: el jugador elige 3 unidades de su facción
- Paso 2: elige qué cartas de táctica incluir en su mazo (mín. 5, todas preseleccionadas por defecto)
- Archivos modificados: `client/src/game/useGameData.ts`, `client/src/App.tsx`, `server/src/rooms/roomManager.ts`, `server/src/game/createServerGame.ts`, `server/src/socket/gameEvents.ts`

### 2026-06-14 — Cartas RSP — ventana de respuesta
- Añadido `effectData` a las 6 cartas RSP implementables (T03, T05, T06, T15, T16, T18)
- Nuevo tipo `PendingResponse` en `tactics.ts` (ambos lados) con contexto de trigger
- Campo `pendingResponse: PendingResponse | null` en `GameState` (ambos lados)
- `applyResponseCardEffect()` en effects.ts: reduce_incoming_damage, counter_attack, gain_upgrade_after_rescue, retaliate_damage, damage_on_adjacent_enemy
- `applyPlayResponse()` y `applyPassResponse()` en actions.ts
- Ventana se abre tras ATTACK (para defensor), RESCUE (para rescatador activo) y ADVANCE (para oponente si T16)
- GAME_ACTION bypassa el check de turno para PLAY_RESPONSE/PASS_RESPONSE
- TacticsHand: modo RSP con cartas del trigger activo resaltadas + botón "Pasar respuesta"
- T11 (Exploited Chaos) sin implementar aún — necesita segunda ventana para el atacante
- Archivos: `card_library.json`, `tactics.ts`×2, `gameState.ts`×2, `effects.ts`, `actions.ts`, `gameEvents.ts`, `TacticsHand.tsx`, `App.tsx`, `createServerGame.ts`

### 2026-06-13 — Reconexión de jugadores
- Sala persiste en servidor hasta 5 min tras desconexión (timer en RoomManager con cleanup automático)
- Cliente guarda `{roomId, playerId}` en sessionStorage al entrar a sala/squad_selection
- Al reconectar el socket, se emite `RECONNECT` automáticamente; servidor devuelve `RECONNECT_SUCCESS` con el estado completo
- Evento `OPPONENT_ABANDONED` si el timer expira antes de reconectar
- Limpieza de sessionStorage al volver al lobby voluntariamente o al terminar la partida
- Archivos modificados: `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `client/src/App.tsx`

### 2026-06-08 — Revisión y corrección del CLAUDE.md
- Corregidos errores en la documentación: USE_ABILITY, PLAY_CARD y efectos de arma ya estaban implementados (se marcaron como [x])
- Añadida sección de `effects.ts` al árbol de carpetas y tabla de funciones
- Completadas las tablas de `timeline.ts`, `hexGrid.ts` y `victory.ts` con funciones faltantes
- Corregido código de sala: 6 caracteres (no 4)
- Corregida descripción del spawn: ocurre al inicio de `applyAction` y tras cada acción
- Eliminado falso bug "return result duplicado en actions.ts:431"
- Añadidas reglas de changelog y marcado de TODO

### 2026-06-16 — Bug fix: control de objetivos (resolveObjectiveControl)
- **Causa raíz**: `getAdjacentKeys` en `victory.ts` usaba direcciones axiales puras `{q:±1,r:0}…` sobre un tablero en coordenadas offset. Los vecinos calculados eran incorrectos; las unidades adyacentes a un objetivo no lo capturaban.
- **Fix**: eliminada `getAdjacentKeys`; sustituida por `getNeighbors` importada de `hexGrid.ts`, que respeta la paridad de fila (odd-r offset).
- Archivos: `server/src/game/victory.ts`

### 2026-06-16 — Bug fix: hasMoved/hasUsedPrimary se reseteaban al atacar o usar habilidad
- **Causa raíz**: `clearSelection()` reseteaba ambas flags a `false`, y se llamaba justo antes de `setHasUsedPrimary(true)` en los handlers de ataque/habilidad. React batching ejecuta ambas en el mismo ciclo y el setter más reciente (el de `clearSelection`) ganaba, dejando la flag en `false` y permitiendo volver a actuar.
- **Fix**: eliminados los resets de `hasMoved`/`hasUsedPrimary` de `clearSelection()` y del callback de `setSelectedUnitId`. Los resets se mueven exclusivamente al bloque de `GAME_STATE_UPDATE` que detecta cambio real de unidad activa (`prevState.activeUnitId !== newState.activeUnitId`). También se añadió reset en `PHASE_TRANSITION`.
- Archivos: `client/src/App.tsx`

### 2026-06-16 — Colores de garrison y tooltip contextual
- Garrison del jugador 1: rojo `#ef5350`; del jugador 2: azul `#4fc3f7`.
- Tooltip contextual: "🏠 Garrison aliada — Rescátala para +2 VP" si es propia, "🏠 Garrison enemiga — Destrúyela para +2 VP" si es del rival.
- Para ello se propagó la prop `myPlayerId` por la cadena `App.tsx → GameScene → GameBoard → HexTile`.
- Archivos: `client/src/three/HexTile.tsx`, `client/src/three/GameBoard.tsx`, `client/src/three/GameScene.tsx`, `client/src/App.tsx`

### 2026-06-16 — Eliminación de referencias de facción de la UI
- Las facciones (Earth Federation / Zeon) ya no se muestran en ningún sitio de la interfaz, porque las unidades son intercambiables entre facciones.
- En la pantalla de selección de escuadra el header muestra el nombre del jugador en vez de la facción.
- En UnitPanel se filtraron los traits `'Earth Federation'` y `'Zeon'` de la lista de rasgos mostrados.
- En la leyenda de tokens se usan los nombres de los jugadores (`gameState.players.player1.name` / `player2.name`).
- Archivos: `client/src/App.tsx`, `client/src/components/ui/UnitPanel.tsx`

### 2026-06-16 — Log de acciones en UI
- Nuevo campo `LogEntry { message, playerId, round }` y `log: LogEntry[]` en `GameState` (ambos lados)
- El servidor genera mensajes legibles en cada `apply*` de `actions.ts` y `applyBurstAbility` de `effects.ts`
- ATTACK incluye impactos, daño, crits y avisa de KO (+VP); ATTACK_GARRISON diferencia destruida/sin impactos
- PLAY_CARD / PLAY_RESPONSE / USE_ABILITY muestran el nombre de la carta o habilidad
- Nuevo componente `ActionLog.tsx`: panel desplegable (bottom-right), auto-scroll al último mensaje, ● de color por jugador (rojo P1, azul P2), número de ronda en cada entrada, contador de entradas cuando está cerrado
- Archivos: `server/src/types/gameState.ts`, `client/src/types/gameState.ts`, `server/src/game/actions.ts`, `server/src/game/effects.ts`, `server/src/game/createServerGame.ts`, `client/src/game/game.test.ts`, `client/src/components/ui/ActionLog.tsx`, `client/src/App.tsx`

### 2026-06-16 — Sistema de emparejamiento aleatorio (matchmaking)
- Nueva cola en servidor: `matchmakingQueue` en `RoomManager`. Métodos `joinQueue` y `leaveQueue`.
- Al desconectarse, el jugador sale automáticamente de la cola (`handleDisconnect` llama `leaveQueue`).
- Nuevos eventos socket: `FIND_MATCH` (entra en cola o crea sala inmediatamente si hay otro esperando) y `CANCEL_MATCH` (sale de la cola).
- Lobby rediseñado con 3 estados: **main** (Buscar partida · Sala privada), **private** (crear/unirse con código) y **searching** (buscando — botón Cancelar).
- Archivos: `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `client/src/App.tsx`

### 2026-06-19 — Sistema de autenticación con Supabase (Google + Discord OAuth)
- Proveedor: Supabase (`@supabase/supabase-js` en cliente y servidor)
- Pantalla `AuthScreen.tsx`: login con Google y Discord usando `signInWithOAuth`; redirige de vuelta al origen tras OAuth
- Socket.io con `autoConnect: false`; el JWT de Supabase se envía en `socket.handshake.auth.token` en cada (re)conexión via callback de `auth`
- Middleware `io.use()` en servidor valida el JWT con `supabaseAdmin.auth.getUser(token)` antes de permitir conexión; errores `AUTH_REQUIRED` / `AUTH_INVALID` / `AUTH_ERROR`
- `onAuthStateChange`: SIGNED_IN conecta el socket y va al lobby, SIGNED_OUT desconecta y vuelve a auth, TOKEN_REFRESHED reconecta el socket
- Nombre del jugador auto-rellenado desde `user_metadata.full_name` / `name` / email
- Botón "Salir" en lobby llama `supabase.auth.signOut()`
- Variables de entorno: `client/.env` (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) y `server/.env` (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
- Archivos: `client/src/lib/supabase.ts` (nuevo), `server/src/lib/supabase.ts` (nuevo), `client/src/components/ui/AuthScreen.tsx` (nuevo), `client/src/App.tsx`, `server/src/index.ts`

### 2026-06-23 — Refactor de arquitectura del Timeline (20 slots continuos)
- **Diseño corregido**: el Timeline tiene 20 slots (rounds 1–20) continuos. Fase 1 = rounds 1–10, Fase 2 = rounds 11–20. Los tokens fluyen sin reset; un token en round 9 con coste 3 va al round 12.
- **Transición de fase**: antes se detectaba al agotar todos los tokens (`!getNextActivation`); ahora se detecta cuando el token más bajo supera round 10 (`getCurrentRound > 10 && phase === 'phase1'`). Al transicionar: otorgar VP de objetivos + robar 3 cartas por jugador + cambiar `phase = 'phase2'`. El timeline NO se resetea.
- **Fin de partida**: cuando todos los tokens superan round 20 (se descartan), `getNextActivation()` devuelve null en fase 2 → resolución por VP.
- **Fix**: bot de self-play entraba en bucle infinito cuando no podía hacer acción primaria (75% intentaba END_ACTIVATION que fallaba, 25% ENERGIZE). Corregido forzando siempre ENERGIZE cuando `!hasUsedPrimaryAction`.
- **Resultados**: 100/100 partidas completan sin errores ni timeouts (avg 127 acciones), todas las 18 cartas ejercitadas.
- Archivos: `server/src/game/timeline.ts`, `client/src/game/timeline.ts`, `server/src/game/victory.ts`, `client/src/game/victory.ts`, `server/src/socket/gameEvents.ts`, `client/src/game/game.test.ts`, `client/src/game/actions.ts`, `server/scripts/self-play.ts`, `client/src/types/timeline.ts`, `server/src/types/timeline.ts`

### 2026-07-01 — Experimental: TimelineBar rediseñada (3 carriles + fase única)
- `experimental/TimelineBar.tsx`: ahora muestra solo la fase activa (Fase 1 o Fase 2), no ambas a la vez. El cambio ocurre cuando `gameState.phase` pasa a `'phase2'`.
- Layout cambiado de columnas verticales a **3 filas horizontales**: carril J1 (arriba) · números de turno T1–T10 (centro) · carril J2 (abajo). Mismo esquema visual que el diseño dc.html pero con los colores del tema (cyan J1, rojo J2, fondo oscuro, IBM Plex Mono).
- Tokens apilables con hover: cuando varios tokens coinciden en un slot se superponen con `margin-left` negativo; al pasar el ratón se separan suavemente (transición CSS de 200 ms).
- Columna activa resaltada con fondo sutil cyan en las 3 filas y número en blanco con glow.
- Tablero 3D añadido al `GameScreenPreview`: carga el board real vía `useGameData()` + `GameScene` (requiere servidor en :3001). Mientras carga muestra mensaje de espera.
- Archivos: `client/src/components/experimental/TimelineBar.tsx`, `client/src/components/experimental/GameScreenPreview.tsx`

### 2026-06-30 — Carpeta experimental de rediseño UI (sin efecto en producción)
- Creada carpeta `client/src/components/experimental/` con versiones rediseñadas de los 5 componentes principales de la pantalla de partida. Ninguno se importa en producción todavía.
- Fuentes añadidas a `client/index.html`: Chakra Petch, IBM Plex Sans, IBM Plex Mono (Google Fonts).
- Tema visual basado en diseño dc.html: fondo oscuro azul marino, tokens cyan (J1) / rojo (J2), tipografía Chakra Petch para cabeceras, IBM Plex Mono para datos numéricos.
- Componentes creados (mismas props que los originales de `ui/`, son drop-in replacements):
  - `UnitPanel.tsx` — panel de unidad activa rediseñado
  - `TimelineBar.tsx` — barra con Fase 1 y Fase 2 separadas + tarjetas VP integradas
  - `ObjectivesPanel.tsx` — panel de objetivos
  - `LegendPanel.tsx` — leyenda de tokens
  - `ActionLog.tsx` — log + chat togglable (bottom-left)
- `GameScreenPreview.tsx` — pantalla de preview con mock data; acceso via `localhost:5173?preview`
- El preview se activa en `App.tsx` con un bloque `if (DEV && ?preview)` fácil de localizar y borrar.

**Para quitar el preview por completo:**
1. En `App.tsx`: borrar el `import { GameScreenPreview }` (línea ~26) y el bloque `// PREVIEW MODE` (línea ~654).
2. Borrar `client/src/components/experimental/` si ya no se necesita.
3. Las fuentes en `index.html` pueden quedarse (no afectan nada).

### 2026-06-19 — Mazo de 9 cartas y visor 3D en selección de escuadra
- `DECK_SIZE` cambiado de 10 a 9 en `client/src/App.tsx`
- Nuevo componente `UnitCardPreview.tsx`: cada unidad se muestra con un Canvas 3D independiente (React Three Fiber) con el modelo STL rotando lentamente; fallback a esfera coloreada si no hay STL. El borde y glow usan el color del jugador (`#ef5350` P1, `#4fc3f7` P2).
- El `maxWidth` del contenedor de selección ampliado de 760 a 1100px para acomodar las cards más anchas.
- Archivos: `client/src/components/ui/UnitCardPreview.tsx` (nuevo), `client/src/App.tsx`


### 2026-11-12 — Motor reescrito según el Core Rulebook v1.2 y unidades oficiales
- **Bugs corregidos**: los dados extra (Strength Upgrades y bonos) se perdían porque el servidor tiraba solo `weapon.strength`; `RECONNECT` permitía ocupar la plaza de otro jugador sin comprobar el usuario; `SELECT_SQUAD` no validaba nada; Advance se podía repetir; Command y cartas gastaban la acción primaria; Slow bloqueaba el movimiento para siempre; terminar la activación costaba +1 TL; los VP de Objetivos de la Fase 2 no se otorgaban; derrotas tratadas de 8 formas distintas.
- **Reglas nuevas**: Engagement, saltos, Impassable/Debris/Minovsky, LoS oficial, Shields boca abajo, Disarm oficial, Accuracy sobre el dado, despliegue desde la Reserva, no terminar en la Base, Objetivos por disputa, empate para el último en actuar, iniciativa con dado, construcción de escuadra/mazo oficial (Mass Produced, rasgos, firmas).
- **Arquitectura**: motor dividido en engine/actions/activation/combat/damage/effects/victory/catalog; `processAction` es el único punto de entrada (gameEvents y self-play ya no duplican la lógica de fases). Código compartido copiado al cliente con `scripts/sync-shared.mjs`; borradas las copias muertas del cliente (actions, victory, units, createTestGame).
- **Datos**: `unit_library.json` v2 con las 15 unidades oficiales (stats de armas provisionales) + 6 de la demo.
- **Tests**: 58 tests del motor en el servidor (los antiguos probaban la copia del cliente, no el motor real); `npm run selfplay` (200/200 partidas) y `npm run smoke` (Socket.IO).
- **Cliente**: resaltados con `queries.ts`; estado de activación leído del servidor; selección de escuadra con copias Mass Produced y mazo validado; visor 3D de las tarjetas solo bajo el ratón (evita agotar contextos WebGL); `three/models.ts` por cardId; lint sin errores.
- Archivos: casi todo `server/src/game/*`, `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `server/src/types/*`, `server/data/units/unit_library.json`, `server/scripts/*`, `client/src/App.tsx`, `client/src/screens/SquadSelectionScreen.tsx`, `client/src/components/ui/*`, `client/src/three/*`, `scripts/sync-shared.mjs`, `GAMEPLAN.md`, `README.md`.

### 2026-11-12 — Q&A oficial y limpieza de CLAUDE.md
- Línea de visión: cuando la línea pasa justo entre dos hexes, el atacante elige en cada punto por separado (Q&A 3); antes solo se probaban las dos variantes completas. Test nuevo.
- Revisada la página 1 del Q&A oficial y la guía de juego organizado (formato 3 unidades + 9 cartas confirmado); estado en `GAMEPLAN.md`.
- CLAUDE.md: eliminada la documentación antigua que se había quedado duplicada tras la reescritura.
- Archivos: `server/src/game/hexGrid.ts`, `client/src/game/hexGrid.ts` (copia), `server/src/game/__tests__/engine.test.ts`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-13 — Datos de armas reales, cartas de Tactics oficiales y Response durante el ataque
- **Datos**: coste de TL, alcance y Strength de las armas, tipo de habilidad y coste de Energy de las 15 unidades oficiales tomados de la wiki comunitaria (gundamassemble.wiki.gg) — ya no son provisionales. Armas con alcance "SP" modeladas como plantilla de cono o de flor.
- **Cartas**: `card_library.json` v2 con 46 cartas oficiales (29 jugables: 3 Attack, 16 Command y 10 Response) + las 18 de la demo.
- **Motor**: ataque pausable con ventanas de Response antes y después de la tirada (`startAttack` / `continueAttack` / `closeResponseWindow`, `GameState.pendingAttack`); cartas Attack con su propia arma; Response con coste de Energy (pagan si pueden); Hover y Speed temporales de la activación.
- **Compartido**: `canPlayResponseCard`, `attackTargets`, `checkAttackTargetWith` y `attackableHexesWith` en `queries.ts`.
- **Cliente**: cartas que piden un enemigo o un hex de destino, Attack con resaltado según su arma, la mano resalta solo las Response jugables, aviso cuando el rival está respondiendo, plantilla de área en el panel de unidad y etiquetas demo / sin implementar en la selección de mazo.
- **Tests**: 72 (13 nuevos); self-play 200/200 con el bot jugando cartas.
- Archivos: `server/data/units/unit_library.json`, `server/data/cards/card_library.json`, `server/src/types/{units,tactics,gameState}.ts`, `server/src/game/{combat,actions,effects,queries,catalog,activation,createServerGame}.ts`, `server/src/game/__tests__/engine.test.ts`, `server/scripts/self-play.ts`, `client/src/App.tsx`, `client/src/components/ui/{TacticsHand,UnitPanel}.tsx`, `client/src/screens/SquadSelectionScreen.tsx`, `client/src/api/gameData.ts`, copias compartidas del cliente, `GAMEPLAN.md`, `README.md`.

### 2026-11-13 — Lista oficial de cartas, Q&A completo y Remote Weapon Systems
- **Datos** (hoja `gundam_assemble_datos.xlsx` aportada por el autor, volcada de la web oficial): `card_library.json` v3 con las 45 cartas oficiales (ID, set, firma, rasgos, texto); quitadas las 10 cartas de la wiki que no están en la lista oficial; 39 jugables.
- **Ventanas de Response**: la de tras el daño sigue el mismo flujo que las otras (atacante y luego defensor). Nuevas cartas: Interference, Formative Strength, Counter Attack (ataque real a TL −1), Sacrificial Overload, Sayla's Encouragement, Breaker Sweep, Systematic Elimination, Bulwark Siege, Crimson Execution.
- **Q&A**: revisadas las 130 preguntas; corregidos Q16 (empujar contra el borde no hace daño) y Q43/Q44 (Newtype Destroyer bloquea también las Response tras el daño).
- **RWS**: BIT Stave, Corax e Iśvara B Type con las reglas de la Q&A 110, sus habilidades Direct, efectos pasivos, ataque a RWS, Beam Rifle de Aerial, crítico de Darilbalde, Lockdown, Permet Burst, Psycho-Frame Synchrony, Inspiring Presence y las cartas Linked Strike, BIT Shield, Drone Assault, Dismantle, Iśvara Assault y Cold Silence. En el cliente, `RwsMesh` y modos de selección para desplegarlas y atacarlas.
- **Tests**: 90; self-play 200/200 desplegando y atacando RWS, ahora determinista (`createServerGame` acepta `random` para barajar) y cortando solo ante 50 rechazos seguidos. `npm run smoke` construye mazos legales con `eligibleCards` (estaba roto desde el cambio de cartas: usaba la carta demo `T-10`, ya retirada) y tiene un timeout de 60 s.
- Archivos: `server/data/{units,cards}/*.json`, `server/src/types/*`, `server/src/game/{combat,actions,effects,queries,damage,createServerGame}.ts`, `server/src/socket/gameEvents.ts`, tests, `server/scripts/self-play.ts`, `client/src/App.tsx`, `client/src/three/{GameScene,RwsMesh}.tsx`, copias compartidas, `GAMEPLAN.md`, `README.md`.

### 2026-11-13 — Elecciones del jugador, las 45 cartas jugables, bot, mapas, chat y sonidos
- **Elecciones**: `PLAY_CARD` / `USE_ABILITY` aceptan `choice` / `choices`; `ChoiceModal` en el cliente. On-Site Integration y Special OPs (Upgrade a elegir), Material Transfer (reparto de Upgrades) y Bit Assault (recolocar varias RWS).
- **Response**: Challenge e Interception (`USE_RESPONSE_ABILITY`), Protective Shot (ataque fuera de turno), Iron-Blooded Tenacity (`preventDefeat`, queda a 1 HP; sin el movimiento ni el ataque posteriores); `SET_AUTO_RESPONSES` permite desactivar las Response automáticas de una unidad. Las 45 cartas oficiales son jugables.
- **Salas**: selector de mapa y escuadras de 3 o 5; partida contra la máquina (`PLAY_BOT`, `bot.ts`, `driveBot` en `gameEvents.ts`, `BOT_DELAY_MS`). El self-play usa la misma IA.
- **Seguridad**: GET `/api/maps/:id` solo acepta ids simples (antes permitía rutas); la subida de mapas exige sesión de Supabase y como mucho 200 KB.
- **UI**: animación de movimiento (`MovingGroup` en `UnitMesh.tsx`), chat de partida (evento `CHAT`, 200 caracteres, 1 mensaje/s) y sonidos con botón de silencio (abajo a la derecha, junto al registro; arriba tapaban el panel de unidad u Objetivos con ventanas bajas).
- **Tests**: 101; self-play 200/200; `npm run smoke` incluye una partida contra el bot.
- Archivos: `server/src/game/{bot,maps,effects,combat,queries,actions,damage}.ts`, `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `server/src/routes/maps.ts`, `server/src/types/*`, `server/scripts/{self-play,socket-smoke}.ts`, tests, `client/src/App.tsx`, `client/src/screens/{LobbyScreen,SquadSelectionScreen}.tsx`, `client/src/components/ui/{ChoiceModal,ChatPanel,TacticsHand,UnitPanel}.tsx`, `client/src/components/ui/choiceOptions.ts`, `client/src/game/sound.ts`, `client/src/three/UnitMesh.tsx`, copias compartidas, `GAMEPLAN.md`, `README.md`, `CLAUDE.md`.

### 2026-11-14 — Push / Pull a elegir (Q&A 7)
- Quien empuja o atrae elige cada hex entre los válidos y puede parar antes (incluso 0 hexes). Si no hay hex libre, la colisión sigue siendo automática.
- **Cómo funciona**: con `processAction(..., { choosePushes: true })` (lo usan `gameEvents` y el self-play), `forceMove` lanza `NeedForcedChoice` cuando falta la elección; el motor descarta esa resolución y guarda `GameState.pendingForcedMove` (acción original, quién la envió, dados ya tirados y elecciones). Cada `CHOOSE_FORCED_MOVE { to | null }` vuelve a resolver la acción desde el mismo estado con los mismos dados, hasta que no falte ninguna elección. Así sirve igual para los 6 sitios que empujan (efectos de arma, críticos, Toss Away, cartas y habilidades) sin partir la resolución del ataque.
- Sin la opción (tests antiguos y llamadas directas) se mantiene la elección automática.
- Bot: elige un hex al azar entre los válidos y a veces para antes; `actingPlayer` tiene en cuenta la elección pendiente.
- Cliente: los hexes válidos se resaltan, aviso con "No mover" / "Parar aquí"; el rival ve "El rival está eligiendo…".
- **Tests**: 106 (5 nuevos: pausa y elección paso a paso, 0 hexes, reutilización de los dados, rechazos y colisión sin pregunta); self-play 200/200 en tres semillas (~300-370 elecciones por tanda); smoke en verde.
- Archivos: `server/src/game/{engine,damage,bot}.ts`, `server/src/types/gameState.ts` (+ copia), `server/src/socket/gameEvents.ts`, `server/scripts/{self-play,socket-smoke}.ts`, `server/src/game/__tests__/engine.test.ts`, `client/src/App.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-14 — Rediseño visual completo (revisión de UX y calidad visual)
- **Sistema visual** (`client/src/theme.ts`): azul marino, tú siempre en cian y el rival en rojo (colores relativos a quien mira), ámbar para el turno; Chakra Petch / IBM Plex en toda la app (antes salía Times); grises con contraste suficiente.
- **Partida**: la unidad activa propia queda seleccionada y la cámara va hacia ella; acciones siempre visibles con su coste en TL; aviso y botón desactivado si la unidad está sobre su Base. HUD por zonas: ficha a la izquierda, `SideRail` a la derecha (Objetivos + pestañas Registro / Chat / Leyenda / sonido), mano de cartas debajo del tablero. Timeline con `shortName`, ventana de 12 rondas y línea de la Fase 2. `DiceTray` con los dados de cada ataque. El registro ya no anota las ventanas de Response pasadas (servidor).
- **Escena 3D**: terreno apagado con cara superior y laterales, resaltados cian / rojo / ámbar con borde que late, luz cálida con sombras, contraluz fría, niebla y mesa holográfica; Objetivos con haz de luz del color de quien los controla; peanas del color del bando, etiqueta con nombre y HP, número de daño flotante con destello y trazo de ataque (`AttackTracer`).
- **Modelos**: STL → GLB con meshopt (143 MB → 1,6 MB), `useUnitModel`; los STL pasan a `assets-src/models`; conversor en `tools/stl-to-glb.mjs`.
- **Pantallas previas**: lobby con portada 3D y mapas con miniatura (`MapThumb`) y descripción; escuadra con panel de detalle (modelo, armas, habilidades) y filtros; mazo con filtros, carta ampliada y contador; orden de la Timeline dibujado y arrastrable; espera, fin de partida (Victoria / Derrota), login y ventana de elecciones con el mismo estilo. Mapas renombrados ("Colina central").
- **Móvil**: Timeline de 4 rondas, ficha como hoja inferior con detalles a petición, Objetivos y registro tras un botón.
- Informe con capturas antes / después y análisis de atractivo visual: artifact "Revisión UX Gundam Assemble".
- Archivos: casi todo `client/src` (theme, App, components/ui/*, screens/*, three/*), `client/public/models/*.glb`, `assets-src/models/*.stl`, `tools/stl-to-glb.mjs`, `server/data/units/unit_library.json` (`shortName`), `server/data/maps/*.json`, `server/src/game/{catalog,maps,actions}.ts`, `server/src/types/units.ts` (+ copia), `GAMEPLAN.md`, `README.md`, `CLAUDE.md`.

### 2026-11-14 — Arte de las cartas, mano en abanico, fichas con retrato y ambientación
- **Arte oficial** (aportado por el autor): cartas de unidad en la selección de escuadra y en su panel de detalle; cartas de Tactics en el mazo y en la mano; retratos circulares recortados de cada carta de unidad (`public/cards/*`, `client/src/cardArt.ts`). Las cartas de la demo siguen con su diseño de texto.
- **Mano en abanico** (`TacticsHand`): cartas rotadas y solapadas; al pasar el ratón la carta sube y se ve ampliada encima; en móvil, el primer toque la amplía y "Jugar" la juega.
- **Timeline con fichas circulares** (`UnitToken`): retrato, aro del color del bando y arco con los HP; la ficha también aparece en la etiqueta de cada pieza del tablero y en la ficha de la unidad.
- **Modelos**: los GLB cuantizados guardan escala y desplazamiento en el nodo; `useUnitModel` ahora los aplica (antes el modelo quedaba descolocado respecto a su peana). Se quita la peana negra: los modelos traen la suya; queda un aro del color del bando sobre el hex. Escala 1,3 en el tablero.
- **Ambientación**: cielo con degradado y estrellas (`SkyDome`), rocas, chatarra y matas deterministas por hex (`TerrainProps`, instanciadas), bloom y viñeta con `@react-three/postprocessing` 3.0.4 (solo escritorio; la 3.2 obliga a subir React Three Fiber, y con la 9.8 las etiquetas `Html` de drei dejaban de verse).
- **Lobby**: "Buscar partida" usa un mapa al azar (`randomMapId`, escuadras de 3); "Contra la máquina" y "Sala privada" abren su pantalla con el mapa y el tamaño de escuadra. Test nuevo.
- Archivos: `client/public/cards/**`, `client/src/{cardArt.ts,theme.ts}`, `client/src/components/ui/{TacticsHand,UnitToken,UnitPanel,TimelineBar,UnitCardPreview}.tsx`, `client/src/screens/{LobbyScreen,SquadSelectionScreen}.tsx`, `client/src/three/{GameScene,UnitMesh,useUnitModel,models,TerrainProps,SkyDome}.ts(x)`, `client/package.json`, `server/src/game/maps.ts`, `server/src/rooms/roomManager.ts`, tests, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-15 — Datos verificados, reloj, partidas guardadas, CI, bot con niveles, repeticiones, espectadores y plantillas de área
- **Datos**: test que compara las 15 unidades con los valores de las cartas impresas (`fixtures/official_unit_cards.json`); corregidos Guncannon (sin Challenge) y Quadruple Bop Missile (TL 3, Strength 5).
- **Partidas que no se cuelgan**: reloj de turno y de Response con pase automático y derrota a la tercera (`TURN_SECONDS`, `RESPONSE_SECONDS`), botón Rendirse, derrota por abandono.
- **Persistencia**: `gameStore.ts` (disco o Supabase, migraciones en `server/supabase/migrations`); las salas se recuperan al arrancar.
- **CI**: `.github/workflows/ci.yml` (sync, tipos, tests, self-play, smoke, lint y build).
- **Reglas**: Iron-Blooded Tenacity completa (`pendingFollowUp`, `FOLLOW_UP`); motor de habilidades de Setup, `Unit.carrier` reservado y `retreatToken`; demo oculta por defecto.
- **Previsión de ataque** (`previewAttack`, evento `PREVIEW_ATTACK`, `AttackPreviewBox`) y **bot con niveles** (selector en el lobby; `--p1/--p2` en el self-play).
- **Revancha, enlaces, espectadores y repeticiones**: `REMATCH`, `SPECTATE`, `REPLAY_LIST/OPEN/FRAME`; `replay.ts`; `ReplayBar`; lista de repeticiones en el lobby. El self-play verifica que cada repetición reproduce la partida.
- **Plantillas de área a mano**: cuña de 60° con la forma de los diagramas (War Edge, Twin Buster Rifle) y flor centrable en un hex vacío; banner con giro y previsión con todos los objetivos alcanzados.
- **Tests**: 148; self-play 100/100 con repeticiones exactas; smoke con espectador, repetición y revancha.
- Archivos: `server/src/game/{bot,combat,replay,queries,hexGrid,actions,effects,damage,engine,victory,timeline}.ts`, `server/src/rooms/{roomManager,gameStore}.ts`, `server/src/socket/gameEvents.ts`, `server/src/types/*`, `server/scripts/{self-play,socket-smoke}.ts`, `server/supabase/migrations/*`, `.github/workflows/ci.yml`, `client/src/App.tsx`, `client/src/game/{areaAim,links,followUp}.ts`, `client/src/components/ui/{ReplayBar,AttackPreviewBox,GameStatusBar,GameOverModal}.tsx`, `client/src/screens/{LobbyScreen,WaitingScreen,SquadSelectionScreen}.tsx`, `client/src/three/*`, copias compartidas, `GAMEPLAN.md`, `README.md`, `CLAUDE.md`.

### 2026-11-15 — Quadruple Bop Missile centrado en el objetivo
- Texto de la carta aportado por el autor: "This attack also targets each enemy adjacent to the target". La flor ya no se puede poner en un hex vacío: va siempre sobre el enemigo elegido (`Weapon.areaOnTarget`, comprobado en `checkAttackTargetWith` / `resolveAim`; en el cliente la plantilla solo aparece sobre enemigos). 3 tests nuevos (151).
- El 240mm Low-Recoil Cannon sigue como flor libre a alcance 3, pendiente de su diagrama.
- Archivos: `server/data/units/unit_library.json`, `server/src/types/units.ts` (+ copia), `server/src/game/queries.ts` (+ copia), `server/src/game/__tests__/engine.test.ts`, `client/src/game/areaAim.ts`, `client/src/App.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-15 — Plantillas del 240mm y del Quadruple Bop Missile según sus cartas
- Con las cartas completas aportadas por el autor: el texto "also targets each enemy adjacent to the target" es del **Beam Rifle** del Guncannon (ya estaba así), no del Bop Missile; se deshace el cambio anterior (`areaOnTarget`).
- Nueva plantilla fija `area: 'pattern'` con `areaCells` y `patternHexes` (hexGrid, compartido). 240mm = hex adyacente + sus 3 de detrás; Bop Missile = flor de 7 con centro a 2 hexes. Se giran como la cuña; el objetivo tiene que quedar dentro y no hay otro alcance.
- `checkAttackTargetWith` comprueba siempre que el objetivo esté dentro de la plantilla (también sin `aim`). Cliente: giro y aviso para todas las plantillas que no son flor; la ficha muestra "SP".
- Tests: 152 (formas de los dos diagramas en las 6 orientaciones, ataque del 240mm a dos enemigos, rechazo a distancia 3, Beam Rifle con also_target_adjacent).
- Archivos: `server/data/units/unit_library.json`, `server/src/types/units.ts`, `server/src/game/{hexGrid,queries}.ts` (+ copias), tests, `client/src/game/areaAim.ts`, `client/src/App.tsx`, `client/src/components/ui/UnitPanel.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-15 — Despliegue con Supabase, Vercel y Railway
- `DEPLOY.md`: guía paso a paso (Supabase: SQL, claves, OAuth y URLs de redirección; Railway: variables y dominio; Vercel: raíz `client` y variables `VITE_*`), comprobaciones y problemas habituales. Vercel no puede alojar el servidor (WebSockets y estado en memoria), por eso va en Railway.
- `server/Dockerfile` (multi-etapa, solo dependencias de producción) y `.dockerignore`; `railway.toml` construye con él desde la raíz, comprueba `/health` y fija una réplica (antes ejecutaba `npm install` en la raíz, donde no hay package.json).
- `client/vercel.json` (Vite, reescritura SPA, caché de `assets`, `models` y `cards`).
- CORS: `CLIENT_URL` admite varias URLs separadas por comas y `CLIENT_URL_PATTERN` una expresión regular para las vistas previas de Vercel.
- `client/.env.example` y `server/.env.example`.
- Comprobado: compilación y arranque como en la imagen (solo dependencias de producción), `/health`, `/api/*` y CORS (dominio, vista previa y origen ajeno).
- Archivos: `DEPLOY.md`, `README.md`, `railway.toml`, `.dockerignore`, `.gitignore`, `server/Dockerfile`, `server/src/index.ts`, `server/.env.example`, `client/.env.example`, `client/vercel.json`, `CLAUDE.md`.

### 2026-11-15 — No sacar al jugador de la partida al volver a la pestaña
- Supabase vuelve a emitir `SIGNED_IN` al recuperar el foco de la pestaña y el cliente respondía con `setScreen('lobby')`, sacando al jugador de la partida. Ahora solo pasa al lobby desde la pantalla de login (también al cargar la página, para no pisar la reconexión).
- `TOKEN_REFRESHED` ya no corta y reabre el socket (avisaba al rival de una desconexión cada hora); el servidor solo valida el token al conectar y el socket pide el token actual en cada reconexión.
- Archivos: `client/src/App.tsx`, `CLAUDE.md`.

### 2026-11-15 — El juego explica por qué no se puede mover o atacar
- Revisado a raíz de una partida: la distancia (comparada con un BFS en los 41.209 pares del mapa) y el coste de subir (nivel 2 → 3 = 2) son correctos. Lo que confundía era el Engagement con **Garrisons enemigas**, que según las reglas oficiales traban como una unidad (−1 de movimiento y obligación de atacar a lo que te traba), y el aviso genérico "No hay enemigos en rango", que también salía por falta de línea de visión.
- `client/src/game/explain.ts`: `attackBlockers` (motivo por enemigo cercano: fuera de alcance, sin línea de visión y por qué, Engagement), `movementSummary` (movimiento disponible y sus penalizaciones) y `engagementNote` (con qué está trabada la unidad). Se muestran al pulsar Avanzar / Dash / un arma; el motivo de no poder atacar también como aviso flotante. La barra de estado muestra el mensaje completo al pasar el ratón.
- Archivos: `client/src/game/explain.ts`, `client/src/App.tsx`, `client/src/components/ui/GameStatusBar.tsx`, `CLAUDE.md`.

### 2026-11-15 — Aviso legal y etiqueta Beta
- `client/src/components/ui/Disclaimer.tsx`: aviso de proyecto de fans no oficial, gratuito y en beta, con los titulares de los derechos (©SOTSU·SUNRISE, ©SOTSU·MBS, BANDAI SPIRITS) y enlace a la web oficial de Gundam Assemble. Pie de la pantalla de login y del lobby; etiqueta `BetaBadge` bajo el título del lobby. Sección "Aviso legal" en el README.
- Archivos: `client/src/components/ui/{Disclaimer,AuthScreen}.tsx`, `client/src/screens/LobbyScreen.tsx`, `README.md`, `CLAUDE.md`.

### 2026-11-15 — Un solo mapa (Sleeping Leviathan, Objetivos de 5 y 8 VP) y menú del lobby más claro
- `DemoMap` es el escenario oficial **Operation Sleeping Leviathan** (Starter Set 01, según la wiki: "4 objectives, 1,2 5 VP, 3,4 8 VP", 7 Garrisons por bando, 9 Upgrades y 2 de Energy, que ya coincidían): renombrado, descripción corregida (decía 3 Garrisons) y Objetivos 3 y 4 a 8 VP. Se quita `MyMap` (era el mismo tablero con Objetivos de 3 VP). Tests: valores 5/5/8/8 y 7 Garrisons por bando; el de mapa al azar admite un solo mapa.
- Lobby: los modos de juego son una lista de opciones neutras con su explicación (antes "Buscar partida" y "Contra la máquina" parecían botones ya pulsados); se iluminan solo al pasar el ratón o con el teclado. El selector de mapa (`MapPicker`) es solo informativo cuando hay un único mapa; títulos "Tamaño de escuadra" y "Dificultad" en la partida contra la máquina.
- Archivos: `server/data/maps/DemoMap.json`, `server/data/maps/MyMap.json` (borrado), `server/src/game/__tests__/engine.test.ts`, `client/src/screens/LobbyScreen.tsx`, `client/src/App.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-17 — Estrategias del bot y torneo automático
- `bot.ts`: tres estrategias (`BotStrategy`: agresion, control, velocidad) como perfiles de pesos sobre la IA por puntuación (daño, derrotas, Garrisons, coste de TL, umbral para atacar, Objetivos y quedarse junto a los propios, acercarse, peligro, rescates, margen para Dash). `chooseBotAction(s, p, rand, level, strategy)`; por defecto `equilibrada` (la de antes). Los Objetivos pesan según su valor (8 VP más que 5). 3 tests nuevos.
- `scripts/tournament.ts` (`npm run torneo`): cada una de las 470 escuadras legales de 3 juega N partidas con cada estrategia contra rivales, estrategias y mazos legales al azar (reproducible por tarea), alternando el bando; varios procesos, resultados en JSONL según terminan y reanudable. `scripts/tournament-report.ts` (`npm run torneo:informe`) resume en `summary.json` (% de victorias con intervalo del 95 %, por estrategia, cruce de estrategias, unidad, unidad × estrategia, escuadra, escuadra × estrategia, carta y bando).
- Primer torneo: 141.000 partidas (100 por escuadra y estrategia, nivel difícil), ~3,2 h con 4 procesos.
- Archivos: `server/src/game/bot.ts`, `server/scripts/{tournament,tournament-report}.ts`, `server/package.json`, tests, `CLAUDE.md`.


### 2026-11-17 — El bot ya no pierde activaciones con cartas que no puede jugar
- Encontrado con el torneo: el bot intentaba jugar Hero's Might y Systematic Elimination sin haber rescatado o derrotado 3 Garrisons, y Full System Burn con unidades sin el rasgo Londo Bell. El motor las rechazaba y el plan B del bot (`botFallback`) era Energize, así que perdía la activación. También pasaba con el bot de la web.
- `conditionMet` en `bot.ts` comprueba el umbral y `requiresActiveTrait` antes de elegir la carta. En 300 partidas de prueba el motor ya no rechaza ninguna acción del bot.
- Test nuevo (157).
- Archivos: `server/src/game/bot.ts`, `server/src/game/__tests__/engine.test.ts`, `CLAUDE.md`.

### 2026-11-17 — Resultados del primer torneo de estrategias
- 141.000 partidas, 0 errores. Velocidad 54,9 %, control 49,5 %, agresión 45,6 %. Mejor unidad Guncannon (56 %), peores Wing Zero y Unicorn (~45 %).
- Guardados en `server/data/torneos/2026-11-17/` (`summary.json`, `meta.json` y todas las partidas en `partidas.jsonl.gz`). Jugado antes de arreglar el bot con Hero's Might, Systematic Elimination y Full System Burn: los datos de esas cartas no valen.
- Archivos: `server/data/torneos/2026-11-17/*`, `CLAUDE.md`.

### 2026-11-17 — Bot experto que planifica la activación completa y consejero en partida
- `server/src/game/planner.ts`: `planActivation` prueba las activaciones completas de la unidad activa (atacar desde aquí y luego moverse, avanzar y atacar, rescatar, Energize, Dash + Advance, terminar) y las puntúa en VP equivalentes: daño (vale más contra unidades tocadas: fuego concentrado), probabilidad de derrota × (VP + 2), Garrisons y RWS, mayoría en cada Objetivo (capturar, neutralizar, no dejar uno propio desprotegido), daño esperado de los enemigos que activan antes de que vuelva a hacerlo (con su Advance, alcance y línea de visión, y menos si los derriba antes), no quedarse pegada a aliados ante armas de área, tener enemigos a tiro y el Timeline gastado. Mueve la unidad de forma virtual y la devuelve (no copia el estado). Sin dados: valores esperados de `previewAttack`.
- Nivel `experto` en `bot.ts` (hace el primer paso del mejor plan y vuelve a planificar tras cada acción) y en el lobby, con una línea que explica cada nivel.
- Pesos afinados con `scripts/bot-match.ts` (`npm run duelo -- --a experto --b dificil --games N [--w '{"tl":0.5}']`). El primer intento perdía el 80 %: valoraba el daño muy por debajo del Timeline y casi no atacaba. Con los pesos finales gana al difícil el **73,5 % de 400 partidas** (58,7 VP de media contra 47), sin acciones rechazadas.
- **Consejero**: evento `SUGGEST_PLAYS` (solo en partidas contra la máquina, `GameState.vsBot`, y en tu activación) → `suggestPlays` + `toSuggestion` (`PlaySuggestion`: pasos en texto, acciones, valor y de dónde sale). `AdvisorPanel` junto a la ficha de la unidad, botón "¿Qué haría el experto?"; al pasar el ratón por una jugada se marcan su casilla final y su objetivo. Las jugadas se descartan en cuanto cambia la partida.
- Tests: 162 (5 nuevos: fuego concentrado, apartarse de un enemigo que puede derribarla, capturar un Objetivo, consejero con 3 jugadas distintas sin tocar el estado, nunca terminar en la Base). Self-play 100/100 (fácil y experto contra experto); smoke con partida contra el experto y el consejero.
- Archivos: `server/src/game/{planner,bot}.ts`, `server/src/types/gameState.ts` (+ copia), `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `server/scripts/{bot-match,socket-smoke}.ts`, `server/package.json`, tests, `client/src/App.tsx`, `client/src/components/ui/AdvisorPanel.tsx`, `client/src/screens/LobbyScreen.tsx`, `GAMEPLAN.md`, `README.md`, `CLAUDE.md`.

### 2026-11-17 — Modo mesa: apuntar una partida real con dados a mano y consejero
- **Para qué**: jugar en una mesa real con miniaturas y llevar la partida en la app (móvil, tablet u ordenador). Se eligen tu escuadra y tu mazo y la escuadra del rival (su mazo es oculto: cuenta con todas las cartas oficiales que puede llevar y las va quitando según las juega). Se apunta lo que hacéis los dos y los dados que salen; el consejero dice la mejor jugada (y, en el turno del rival, lo más peligroso que puede hacer).
- **Motor**: `dice.ts` (`Rng` con `need`, `NeedDice`, `rollMany`, `manualDice`). Cada tirada avisa antes de cuántos dados necesita y quién tira (ataque, repetir fallos, Disarm, dados extra de crítico, Inspiring Presence, cartas que repiten, Saturated Fire y el contraataque de la Response). Con `manualDice` la acción se descarta y el estado queda con `pendingDice` (como `pendingForcedMove`); `SUBMIT_DICE { values }` la vuelve a resolver con todos los dados dados. Valida cantidad y valores 1-10. `actingPlayer` y `followUpReady` pasan a `queries.ts` (compartido) y tienen en cuenta la tirada pendiente.
- **Sala** (`createMesaRoom`, `submitMesaRival`): el rival no tiene socket; el que actúa es `actingPlayer`; sin reloj, sin repetición guardada; si empatan en iniciativa gana quien diga el jugador (sin inventar tirada). La mano de los dos son todas sus cartas (no se sabe cuáles se han robado en la mesa). `MESA_UNDO` deshace la última acción (300 estados en memoria). El consejero (`SUGGEST_PLAYS`) funciona para el bando activo.
- **Cliente**: opción "Modo mesa" en el lobby (nombre del rival, mapa, tamaño); pasos Rival → Tu escuadra → Tu mazo (`SquadSelectionScreen` con `rivalStep`); en partida `myPlayerId` es el bando que decide y `seatId` el asiento (colores, "Tú", resultado). `MesaBar` (quién decide y qué, "Nadie responde" para pasar todas las ventanas de Response de la acción, Deshacer), `DiceEntry` (teclado grande 1-10, también con teclado físico; hoja inferior en móvil) y mano del rival filtrada a lo jugable ahora (`game/mesa.ts`).
- **Tests**: 166 (4 nuevos: tirada pedida y resuelta con los dados dados, dados extra por Disarm, quién tira cuando el ataque arranca al pasar el rival, sin modo mesa no se piden). Smoke con una partida completa en modo mesa (≈30 tiradas a mano, Deshacer y consejero del rival). Self-play 100/100. Probado en el navegador en escritorio y en iPhone 13.
- Archivos: `server/src/game/{dice,combat,effects,engine,queries,bot}.ts`, `server/src/types/gameState.ts` (+ copias), `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `server/scripts/socket-smoke.ts`, tests, `client/src/App.tsx`, `client/src/game/mesa.ts`, `client/src/components/ui/{DiceEntry,MesaBar,AdvisorPanel,UnitPanel}.tsx`, `client/src/screens/{LobbyScreen,SquadSelectionScreen}.tsx`, `GAMEPLAN.md`, `README.md`, `CLAUDE.md`.

### 2026-11-17 — Modo mesa: dices qué cartas robas
- En el modo mesa el mazo real está barajado en la mesa, así que la app ya no roba la carta de arriba: `drawTactics` (damage.ts, ahora el único sitio que roba: mano inicial, Fase 2 y efectos de cartas) apunta cuántas has robado en `TacticsState.toPick`, y con la acción `MESA_DRAW { cardIds }` dices cuáles han salido (de tu mazo, como mucho las pendientes). Empiezas con 3 por elegir.
- Cliente: `DrawPicker` con el arte de las cartas de tu mazo (hoja inferior en móvil), se abre solo al robar; "Más tarde" lo cierra y la barra de la mesa muestra "Elegir N cartas robadas". La mano del rival sigue siendo todo lo que podría llevar.
- Tests: 168 (2 nuevos: robo apuntado y elegido, y rechazos). Probado en el navegador en iPhone 13.
- Archivos: `server/src/game/{damage,activation,combat,effects,engine}.ts`, `server/src/types/{tactics,gameState}.ts` (+ copias), `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, tests, `client/src/App.tsx`, `client/src/components/ui/{DrawPicker,MesaBar}.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-11-17 — Modo mesa desactivado por ahora
- El servidor rechaza `CREATE_MESA` salvo con `MESA_ENABLED=1` y el lobby no enseña la opción salvo con `VITE_MESA_ENABLED=1` (añadidas a los `.env.example`). En producción queda oculto; el código y sus tests siguen (la prueba de conexión activa la variable).
- Archivos: `server/src/socket/gameEvents.ts`, `server/scripts/socket-smoke.ts`, `server/.env.example`, `client/src/screens/LobbyScreen.tsx`, `client/.env.example`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — Auditoría de reglas contra la web oficial (fase 1)
- **Fuentes**: copia de texto de la web oficial en `docs/oficial/` (reglamento v1.2 del 06/11, Q&A completo, las 28 unidades, las 81 cartas de Tactics, otras cartas y escenarios). La web oficial ya tiene el **Deluxe Set 01** (13 unidades, 36 cartas, Carriers, Reinforcements, Space Mines, Transform): pendiente para la fase 4.
- **Corregido**: Disarm se aplica tras las habilidades [After Attack Roll] del atacante (Q&A 35) y los dados extra de crítico después; Push/Pull permite elegir chocar (terreno, unidades, Garrisons, RWS, Bases) y no deja empujar sobre una Base; se recogen Upgrades al acabar un Push/Pull; los objetivos se siguen por id si los empujan (Q&A 23); [Range N] exige línea de visión en habilidades y cartas (`withinRange` en queries.ts); faltaban los críticos de movimiento de Wing Zero y Pharact (`self_move` → `pendingFollowUp` sin arma); el Dash del Zaku Bazooka ya no depende del daño; Stunning Shot afecta a todos los objetivos; Char Kick puede dar a Garrisons; Systematic Elimination solo vale para el siguiente ataque (`nextAttackStrength`).
- **Cliente**: al empujar, los hexes de choque salen en rojo y se pueden pulsar; el crítico de movimiento solo pide el hex.
- **Tests**: 181 (13 nuevos en "Auditoría de reglas" y Push/Pull); self-play 100/100.
- Aviso: `npm run typecheck` falla por `server/src/ai/` y los scripts de entrenamiento sin seguimiento (usan una API del motor que ya no existe).
- Archivos: `server/src/game/{combat,damage,effects,queries,engine,bot}.ts`, `server/src/types/{gameState,units}.ts` (+ copias), `server/data/units/unit_library.json`, tests, `client/src/App.tsx`, `docs/oficial/*`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — Sayla's Encouragement con cualquier daño y despliegue con la Base ocupada
- **Sayla's Encouragement**: `damageUnit` apunta en `GameState.pendingDamaged` cada unidad que recibe daño; al acabar la acción, `openDamageWindow` (engine.ts) abre la ventana `after_damage` al dueño (primero el jugador activo) si tiene la carta. El daño de un ataque sigue usando su propia ventana y no se ofrece dos veces. `responseMatches` y `damagedAllies` en queries.ts.
- **Base ocupada** (reglamento, "Deploying your Units"): la unidad entra en la Base como si estuviera vacía y queda con `activation.mustAdvance`: solo puede hacer Advance (el resto de acciones se rechaza) hasta salir. Sin hex legal: Energize y sigue en la Reserva. Antes entraba en un hex adyacente. Bot y aviso en el cliente.
- **Tests**: 188 (7 nuevos); self-play 100/100.
- Archivos: `server/src/game/{activation,actions,bot,combat,damage,effects,engine,queries}.ts`, `server/src/types/{gameState,tactics}.ts` (+ copias), tests, `client/src/App.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — Las Response de unidad y los objetivos los decide el jugador
- **Response de unidad**: ya no se disparan solas. `responseAbilityOptions` / `responseAbilityOptionsFor` (queries.ts, compartido) dicen qué habilidad se puede usar en la ventana abierta y qué elección pide (`choose: 'die' | 'target'`); `USE_RESPONSE_ABILITY { targetId?, choice? }` la aplica con `applyResponseAbility` (combat.ts) y la marca como usada en la ventana (`pendingResponse.used`). Las ventanas del ataque se abren también si hay habilidades utilizables. Antes de tirar: Challenge, Psycho-Frame, Coordinated Payload; tras tirar: Inspiring Presence, Permet Burst (dado a elegir), Toss Away; tras el daño: Stunning Shot, Lockdown.
- **Ventana `after_move`**: Blitzing Slash y Char Kick (enemigo a elegir, también Garrisons). El movimiento se apunta en `pendingMoved` y `openMoveWindow` (engine.ts) abre la ventana al acabar la acción, por delante de la del rival (que espera en `responseQueue`).
- Una carta Response ya no cierra la ventana si aún quedan habilidades por usar (se pueden combinar).
- **Efectos con elección**: Swift Appropriation (`choice` = tipo de Upgrade), Drone Assault (`choices` "rwsId=hex"), Bit Assault ("rwsId>unitId"), Iśvara B Type al desplegarse (`targetId`), Rescue Maneuver (el cliente pregunta si hay varias Garrisons).
- `SET_AUTO_RESPONSES` solo afecta al bot; se quita el interruptor del panel. El bot usa sus Response salvo Challenge.
- **Cliente**: botones de las habilidades en la ventana Response con su coste, `ChoiceModal` para el dado o el objetivo y filas con opciones propias (Drone/Bit Assault).
- **Tests**: 197 (9 nuevos, 6 adaptados); self-play 100/100; smoke completo.
- Archivos: `server/src/game/{actions,bot,combat,effects,engine,queries}.ts`, `server/src/types/{gameState,tactics}.ts` (+ copias), tests, `client/src/App.tsx`, `client/src/components/ui/{ChoiceModal,TacticsHand}.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — Sandbox de pruebas (fase 2)
- **Para qué**: probar una regla, una habilidad o una carta concreta sin jugar una partida entera. Opción "Sandbox de pruebas" en el lobby (solo en desarrollo, o con `SANDBOX_ENABLED=1` / `VITE_SANDBOX_ENABLED=1`; en producción el Dockerfile fija `NODE_ENV=production` y queda cerrado).
- **Servidor** (`sandbox.ts`): `createSandboxGame` crea la partida ya empezada con 1-8 unidades cualesquiera por bando (repetidas o no) y las manos vacías. `applySandboxEdit` aplica los cambios del editor (`SandboxEdit` en types/gameState.ts): mover unidades y RWS, HP, Energy, Upgrades, estados, ronda del Timeline, activar una unidad, terminar o reiniciar la activación, añadir y quitar unidades, terreno, elevación, Garrisons, Upgrades, Objetivos, manos con cualquier carta, VP, fase, cancelar lo pendiente y dados. `exportScenario` / `importScenario` guardan y cargan el estado en JSON (versión 1). Las acciones de juego siguen pasando por `processAction`.
- **Sala** (`createSandboxRoom`): un jugador lleva los dos bandos (como el modo mesa), sin reloj ni repetición. Dados: `GameState.sandbox.dice` se usan en orden antes que el azar; con `manualDice` se piden a mano (`DiceEntry`). Deshacer con `MESA_UNDO` (también para las ediciones). Eventos `CREATE_SANDBOX`, `SANDBOX_EDIT`, `SANDBOX_EXPORT`, `SANDBOX_IMPORT`. El consejero también funciona.
- **Cliente**: preparación en el lobby (mapa y unidades de cada bando) y `SandboxPanel` con pestañas Unidad, Hex, Partida y Cartas; con "Editar tablero" los clics seleccionan hex y unidad, y "Mover…" espera el hex de destino.
- `createServerGame.rwsForUnit` (RWS de una unidad) se usa también al añadir unidades.
- **Tests**: 208 (11 nuevos); smoke con el sandbox (crear, editar, dados forzados y a mano, Deshacer, exportar e importar).
- Archivos: `server/src/game/{sandbox,createServerGame}.ts`, `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `server/src/types/gameState.ts` (+ copia), `server/scripts/socket-smoke.ts`, tests, `server/.env.example`, `client/.env.example`, `client/src/App.tsx`, `client/src/screens/LobbyScreen.tsx`, `client/src/components/ui/SandboxPanel.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — Tests por unidad, por carta y contra la web oficial (fase 3)
- **Bugs encontrados con los tests nuevos**:
  - `buildUnit` (catalog.ts) no copiaba `area` / `areaCells`: en partidas reales el Twin Buster Rifle, el 240mm y el Quadruple Bop Missile atacaban a un solo objetivo.
  - Shackle Claw no se acercaba al objetivo ("Move 1 towards the target"): el camino no podía terminar en el hex enemigo (`stepToward`, combat.ts).
  - El Quadruple Bop Missile tenía copiado el efecto del Beam Rifle del Guncannon (la carta dice "-").
  - La prueba de conexión calculaba mal los hexes adyacentes y fallaba según la posición inicial.
- **Tests nuevos** (396 en total, repartidos en `__tests__/`):
  - `helpers.ts`: helpers comunes y unidades y cartas del catálogo real (`cat`, `card`, `game`, `run`, `reject`, `passAll`…).
  - `officialData.test.ts` (63): nombre, valores, firma, rasgos y textos de las 15 unidades y las 45 cartas contra la copia de la web (`officialText.ts` lee `docs/oficial`). Errata conocida: la web da Challenge al Guncannon y la carta impresa no. DX01 queda fuera hasta la fase 4.
  - `units.test.ts` (69): cada arma, crítico y habilidad de las 15 unidades oficiales con sus datos reales.
  - `cards.test.ts` (50): las 45 cartas oficiales, con casos de rechazo (firma, alcance, condiciones).
  - `invariants.test.ts`: partidas completas bot contra bot comprobando tras cada acción `checkInvariants` (nuevo `invariants.ts`: ocupación, HP, Energy, estados, RWS, fichas del Timeline, cartas conservadas, unidad activa). El self-play usa las mismas invariantes.
- Comprobado: self-play 200/200 (fácil), 100/100 (difícil contra normal) y 30/30 (experto contra fácil); smoke completo.
- Archivos: `server/src/game/{catalog,combat,invariants}.ts`, `server/data/units/unit_library.json`, `server/src/game/__tests__/*`, `server/scripts/{self-play,socket-smoke}.ts`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — Deluxe Set 01 y tres escenarios nuevos (fase 4)
- **Datos**: 13 unidades, 2 Reinforcement (Ball, Oggo) y 36 cartas del Deluxe Set 01 con los textos de la web oficial y los números leídos de las imágenes de las cartas (fixture de cartas impresas ampliado). Carriers, Reinforcement y Zeong Head no se pueden elegir en la escuadra (`squadRestriction`); Amuro's Guidance y N Field Defense necesitan elementos de escenarios que no están en el juego (`TacticsCard.scenario`).
- **Motor**:
  - Daño con origen (`DamageOpts.source`): Judgement of Zeon (+1 al daño no de combate) y Colony Suppression (ventana `after_noncombat_damage`).
  - `tokens.ts`: Space Mines, Fusion Charges y Puntos de Interacción (`GameState.tokens`); `unitEndedMovement` recoge Upgrades, cajas y Fusion Charges y detona las fichas enemigas.
  - Transform (Emergency Escape / Vengeful Echo, `transformUnit`), Reinforcements (`Unit.reinforcement`, `removed`), Basic Model, Entrenched, Fueled.
  - Ataques adicionales de otras unidades (`activation.extraAttacks`): Three Man Team, Three-Pronged Assault, Dig In.
  - Ventana "After an enemy ends its movement" genérica (Reactive Fire, Cowardly Reflex, Zaku Ambush Tactics), también tras movimientos de habilidades.
  - Nuevas opciones de ATTACK: `spendEnergy` (Arm Mega Particle Cannon) y `extraTargetIds` (Saturated Fire); Long Range Assault y Through the Debris (`effectiveWeapon`); Hyperspeed (`tlDiscount`).
  - Corregido "Move N towards the target": ahora elige el hex alcanzable más cercano (antes no se movía si había una unidad en medio).
- **Escenarios**: `AzureFang` (cajas de suministros: `scenarioRules.supplyCrates`, `DROP_CRATE`), `OperationLockdown` y `OperationGravedigger` (Puntos de Interacción y `PLACE_CHARGES`), transcritos de los PDF oficiales con una rejilla superpuesta y comprobados sobre el plano. El self-play rota por todos los mapas.
- **Cliente**: arte de las cartas DX01 y retratos; fichas en el tablero (`FieldTokenMesh`); selección por pasos para las habilidades y cartas con varias elecciones; botones Soltar caja, Colocar Fusion Charges y ataques adicionales de otras unidades; Newtype Reflexes elige 2 dados; pregunta de Energy del Arm Mega Particle Cannon y objetivo extra del Oggo.
- **Tests**: 541 (DX01 en `units.test.ts` y `cards.test.ts`, `scenarios.test.ts` nuevo, invariantes en los 4 mapas); self-play 200/200 (fácil), 100/100 (difícil contra normal), 24/24 (experto); smoke completo; build del cliente.
- Pendiente: Carriers (sin escenario que los use), editar fichas desde el sandbox, que el bot use bien las cartas y habilidades nuevas (fase 5).
- Archivos: `server/data/{units,cards,maps}/*`, `server/src/game/{tokens,damage,combat,effects,actions,engine,activation,queries,victory,catalog,deckRules,timeline,createServerGame}.ts`, `server/src/types/*` (+ copias), tests, `server/scripts/self-play.ts`, `client/public/cards/**`, `client/src/{App.tsx,cardArt.ts}`, `client/src/three/{FieldTokenMesh,GameScene,UnitMesh}.tsx`, `client/src/components/ui/{UnitPanel,TacticsHand}.tsx`, `client/src/screens/SquadSelectionScreen.tsx`, `client/src/api/gameData.ts`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-10 — IA con contexto que usa Commands y cartas (fase 5)
- **Táctico** (`tactician.ts`, niveles difícil y experto): en vez de reglas por carta, simula cada opción con el motor real (`processAction` sobre una copia sin registro; lo que queda pendiente se resuelve solo) y elige la que deja mejor el estado (`evaluate`: VP, daño según el valor de cada unidad, estados, Upgrades, Energy, Objetivos y cajas según las fases que quedan, Timeline, cartas en mano, fichas). Las opciones con dados se promedian con varias tiradas, las mismas para todas las opciones.
  - **Commands y cartas Command** (`bestCommand`): genera candidatos con sus objetivos (enemigos, aliados, hexes, elecciones) y suma lo que mejora el resto de la activación (`planActivation`) y el valor de los ataques adicionales que conceden; una carta cuesta la carta.
  - **Response** (habilidades y cartas, `bestResponse`), **Push/Pull** (`bestForcedMove`: también chocar o parar), **movimientos pendientes** (`bestFollowUp`), **ataques adicionales** de otras unidades (`bestExtraAttack`) y Fusion Charges. Respeta las Response desactivadas por el jugador.
- **Planificador**: cajas de Azure Fang (recogerlas; el Dash las suelta), Space Mines y Fusion Charges enemigas, Puntos de Interacción.
- **Consejero**: sugiere primero el Command o la carta rentable (`commandSuggestion`).
- **Escuadras predefinidas** (`data/squads/alphaside.json`, 94 de la comunidad ALPHASIDE, todas legales; `squads.ts`): las usan el bot de la máquina, el self-play (`--random` para escuadras al azar) y `npm run duelo` (`--ta 0` / `--tb 0` desactivan el táctico).
- **Resultado**: experto con táctico contra experto sin él, 68,8 % ± 7,2 en 160 partidas (61,6 VP de media contra 49); 0 acciones rechazadas. Self-play difícil contra experto 24/24.
- **Tests**: 558 (`ai.test.ts` nuevo: evaluación, Full Power antes de atacar, no curar sin daño, rematar con Clean Shot, Quick Block, choques al empujar, Iron-Blooded Tenacity, Three Man Team, cajas, minas, consejero; 2 tests antiguos del bot adaptados); smoke completo.
- Archivos: `server/src/game/{tactician,squads,planner,bot}.ts`, `server/src/rooms/roomManager.ts`, `server/src/socket/gameEvents.ts`, `server/data/squads/alphaside.json`, `server/scripts/{self-play,bot-match}.ts`, tests, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-11 — El bot valora los Upgrades según la unidad: Material Transfer y Federation Advance
- **Tabla de Upgrades** (`upgradeValue.ts`): cuánto le sirve a cada unidad cada Upgrade, medido con las reglas del motor (`getAttackModifiers`, `isHit`) sobre la carta sin posición: daño esperado del mejor arma (Strength, [Strength +1] por Speed del Delta Plus, umbrales de 2 Upgrades, [Damage +1] por Upgrade en los críticos del Unicorn y del Torohachi), Advance, Hover de Jet Through, Shields y Psycho-Frame. Se guarda en caché por carta y Upgrades. `npx tsx scripts/upgrade-profile.ts` imprime la tabla.
- **Evaluación**: cada Upgrade vale según la unidad que lo lleva (antes 0,7 fijo); el planificador valora recoger un Upgrade según lo que le sirve a esa unidad.
- **Material Transfer**: el táctico prueba todos los repartos distintos con cada aliado a alcance (`upgradeSplits`, con las Shields que se reactivan al cambiar de unidad). El planificador acerca al Torohachi al aliado que más ganaría (solo cuenta acercarse si ya puede usarlo, para no valorarlo dos veces).
- **Federation Advance**: cada aliado del rasgo se mueve 1 solo si mejora de posición (Objetivos, enemigos a tiro, peligro de los enemigos que activan antes); la unidad activa prueba cada hex. El sitio donde acaba cualquier aliado movido por una carta o habilidad (también Federation Icon) se valora con `positionScorer`, sacado de `planActivation` para reutilizarlo.
- **Duelos**: barra de progreso en `npm run duelo`, el self-play y el torneo (`scripts/progress.ts`); `--ua 0` / `--ub 0` desactivan lo nuevo en un bando (`setUpgradeAffinity`) y `--con ids` usa solo escuadras predefinidas con esas unidades o cartas.
- **Resultado**: experto nuevo contra el anterior, 56,9 % ± 7,7 en 160 partidas con escuadras que llevan Torohachi, Delta Plus, Unicorn o Federation Advance (58,0 VP de media contra 54,2) y 53,8 % ± 7,7 con todas las escuadras; 0 rechazos. Self-play experto contra difícil 16/16; smoke completo.
- **Tests**: 565 (7 nuevos en `ai.test.ts`: tabla, evaluación, Material Transfer, no repartir si ya está bien, acercar al Torohachi, Federation Advance, no exponer a un aliado tocado).
- Archivos: `server/src/game/{upgradeValue,tactician,planner}.ts`, `server/scripts/{progress,upgrade-profile,bot-match,self-play,tournament}.ts`, `server/src/game/__tests__/ai.test.ts`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-11 — Estrategias en el bot experto
- Antes las estrategias (agresión, control, velocidad) solo cambiaban los niveles normal y difícil; el experto jugaba siempre equilibrado. Ahora `plannerWeightsFor(strategy)` (planner.ts) cambia los pesos del planificador: agresión (daño y derribos, menos peligro y TL), control (Objetivos, Garrisons, no exponerse) y velocidad (el TL cuesta más).
- `scripts/strategy-check.ts`: cada estrategia contra el experto equilibrado, 80 partidas con los mismos enfrentamientos y mapas. VP por partida de la estrategia (equilibrada contra sí misma como referencia): derribos 22,7 / agresión 27,5 / control 16,8 / velocidad 25,3; Garrisons 11,1 / 7,5 / 14,8 / 10,8; Objetivos 16,1 / 14,3 / 17,6 / 17,9. Victorias: 46 / 36 / 41 / 64 % (± 11).
- Tests: 567 (2 nuevos en `ai.test.ts`).
- Archivos: `server/src/game/{planner,bot}.ts`, `server/scripts/strategy-check.ts`, `server/src/game/__tests__/ai.test.ts`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-11 — Simulación de combates (fase 6)
- `scripts/simulation.ts`: las 94 escuadras predefinidas × las 4 estrategias del experto × N partidas, experto contra experto. Las partidas van por parejas (mismo rival y mapa, una en cada bando) y los mapas rotan entre los 4 escenarios oficiales. Las tareas van por rondas (la ronda g juega la partida g de todas las combinaciones), así que un resultado a medias cubre todo por igual y se puede ampliar de 100 a 200 con el mismo `--out`. 12 procesos, ~6.000 partidas/h en un i9-9900K; resultados en JSONL por proceso y `progress.txt` con la barra de progreso. `scripts/simulation-report.ts` escribe `summary.json` con intervalos de Wilson del 95 %.
- **Resultado** (37.600 partidas, 100 por escuadra y estrategia, 2 con error): velocidad 55,9 %, equilibrada 53,3 %, agresión 45,5 %, control 45,3 %. Velocidad es la mejor estrategia para 61 de las 94 escuadras y gana a las otras tres cara a cara. Escuadras: de 67 % (OYW 1) a 23 % (tres Torohachi). Ventaja de bando como mucho 52,5 % (Gravedigger). Guardados en `server/data/simulaciones/2026-12-11/` (`summary.json`, `meta.json`, `partidas.jsonl.gz`); informe publicado como artifact "Simulación de combates".
- Pendiente: las 2 partidas con error ("Cannot read properties of null (reading 'q')", una unidad sin posición).
- Archivos: `server/scripts/{simulation,simulation-report}.ts`, `server/data/simulaciones/2026-12-11/*`, `CLAUDE.md`.

### 2026-12-11 — Registro de partidas físicas (modo mesa abierto a todos)
- **Para qué**: apuntar en la web partidas jugadas en una mesa real, jugada a jugada, para usarlas después como datos del modelo. Lo puede usar cualquier usuario con cuenta (se quitan `MESA_ENABLED` / `VITE_MESA_ENABLED`); en el lobby es "Registrar partida física".
- **Preparación**: escuadra y mazo de los dos (el del rival se valida como el propio, `MESA_RIVAL { unitCardIds, cardIds, first }`). Los dos empiezan sin mano y dicen qué cartas roban (`MESA_DRAW { cardIds, player }`); `DrawPicker` y la barra de la mesa sirven para los dos bandos.
- **Guardado**: las partidas de mesa se guardan como repetición con `summary.physical`: al acabar, con "Terminar registro" (`MESA_FINISH`, se guarda tal como esté) o si nadie vuelve en 24 h (antes, a los 5 min se daba la partida por perdida). Sin jugadas no se guarda nada. La repetición se reproduce con los dados introducidos (`ReplayRecord.manualDice`) y Deshacer quita también los pasos del registro (antes la repetición no coincidía). El almacén en disco nunca borra las partidas físicas al hacer sitio. El cliente guarda la sala en localStorage para retomarla si el móvil cierra la pestaña. Sin Revancha en las partidas físicas.
- **Exportar**: `npx tsx scripts/export-physical.ts [--all]` escribe un JSONL con jugadores, mapa, escuadras, mazos, quién empezó, resultado y el registro completo (estado inicial + acciones con dados); cada partida se reproduce antes para marcar `valid`. Lee del mismo almacén que el servidor (`GAME_STORE`; en producción, Supabase).
- **Bug encontrado**: el almacén de repeticiones en disco (`FileReplayStore`) corrompía el índice si se guardaban dos a la vez (las dos leían el mismo índice y escribían el mismo .tmp) y se perdían todas; ahora los guardados van en cola.
- **Bug encontrado**: la sala rechazaba como "Acción no válida" soltar la caja (Azure Fang, `DROP_CRATE`) y colocar Fusion Charges (Gravedigger, `PLACE_CHARGES`) en todos los modos: faltaban en la lista de acciones de `GAME_ACTION`. Ahora es un `Record` con todos los tipos de `GameAction`, así que TypeScript avisa si falta alguno; la prueba de conexión lo comprueba.
- **Build**: `src/ai/` y los scripts de entrenamiento (`scripts/lib`, `bot-tournament`, `generate-training-data`, `train-value-network`, `verify-replay`, `watch-game`) usan una API del motor que ya no existe y rompían `npm run build` (el despliegue de Railway) y `npm run typecheck` (CI). Se excluyen en `tsconfig.json` y `tsconfig.scripts.json` hasta adaptarlos; el código sigue en el repo y nada del servidor lo importa.
- **Tests**: 572 (5 nuevos en engine.test.ts: mazo del rival, robos de los dos bandos y repetición exacta con dados a mano, guardado a medias y vacío, el almacén no borra partidas físicas ni pierde guardados simultáneos). Smoke: partida física completa, mazo del rival rechazado sin cartas, robos del rival, Deshacer y repetición idéntica al final.
- Archivos: `server/src/rooms/{roomManager,gameStore}.ts`, `server/src/socket/gameEvents.ts`, `server/src/game/replay.ts`, `server/src/types/gameState.ts` (+ copia), `server/scripts/{export-physical,socket-smoke}.ts`, tests, `server/.env.example`, `client/.env.example`, `client/src/App.tsx`, `client/src/game/mesa.ts`, `client/src/components/ui/{DrawPicker,MesaBar}.tsx`, `client/src/screens/{LobbyScreen,SquadSelectionScreen}.tsx`, `GAMEPLAN.md`, `CLAUDE.md`.

### 2026-12-11 — Análisis de las decisiones del bot
- `server/scripts/bot-analysis.ts` (`npm run analisis-bot -- --games N --a experto --b dificil`): juega partidas entre dos niveles de bot y guarda cada partida completa (estado inicial + acciones + dados), cada decisión con la elegida y las 3 mejores alternativas del planificador (valor desglosado) y lo que pasó después. Calcula el perfil de juego (acción principal, TL por activación, de dónde salen los VP), compara lo esperado con lo real (daño hecho, derribos, daño recibido antes de volver a activar) y marca posibles errores con ejemplos: cayó sin esperarlo (y por qué), se expuso sabiendo, abandonó un Objetivo y lo perdió, el Difícil eligió peor que el planificador, habilidades Command que pudo usar y no usó.
- `Plan.incoming` en `planner.ts`: el daño que espera recibir al terminar (para el análisis).
- Primer análisis (300 partidas Experto contra Difícil y 200 Experto contra Experto) en `server/data/analisis/2026-12-11/`. Hallazgos: ningún bot usa habilidades Command ni despliega RWS; el Experto infravalora el peligro un 28 % (no cuenta críticos ni Fracture, descuenta el fuego concentrado y no ve las unidades de la reserva) y su propio daño un 15 %; abandona y pierde ~0,8 Objetivos por partida; gana sobre todo por Objetivos (26,4 VP frente a 15,9 del Difícil).
- Archivos: `server/scripts/bot-analysis.ts`, `server/src/game/planner.ts`, `server/package.json`, `server/data/analisis/2026-12-11/*`, `CLAUDE.md`.

### 2026-12-11 — Mapas de calor de las partidas del bot
- `server/scripts/heatmap.ts` (`npm run mapa-calor -- [--in <dir>] [--out <json>]`): vuelve a jugar las partidas guardadas por `analisis-bot` con sus dados y cuenta por hex dónde terminan las unidades, por dónde pasan (ruta real con `findPath`), desde dónde disparan, dónde reciben daño, dónde caen y qué Objetivos ganan, más las rutas más repetidas; separado por nivel, bando, fase y unidad, con las partidas jugadas por cada nivel para dar cifras por partida.
- Resultado en `server/data/analisis/2026-12-11/heatmap.json` (500 partidas). Hallazgos: el Experto pelea los cuatro Objetivos y el Difícil casi solo los dos más cercanos; la casilla donde más cae el Experto es la junto al Objetivo 3 (8 VP); el Experto dispara más desde el campo rival.
- Archivos: `server/scripts/heatmap.ts`, `server/package.json`, `server/data/analisis/2026-12-11/heatmap.json`, `CLAUDE.md`.
