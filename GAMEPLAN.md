# GAMEPLAN — Gundam Assemble Web
# Reglas oficiales (Core Rulebook v1.2, 06/11/2026) frente a la implementación

`✅ hecho` | `⚠️ parcial / aproximado` | `❌ falta`

Fuentes oficiales (copia de texto en `docs/oficial/`, descargada el 10/12/2026: reglamento, Q&A, unidades, cartas, escenarios):
- Reglamento: https://global.bandai-hobby.net/en-us/site/gundam-assemble/rules-qa/rules/
- Q&A: https://global.bandai-hobby.net/en-us/site/gundam-assemble/rules-qa/qa/
- Unidades: https://global.bandai-hobby.net/en-us/site/gundam-assemble/unitlist/
- Cartas de Tactics, otras cartas (RWS) y Q&A completo: volcados de la web oficial en una hoja de cálculo aportada por el autor (`gundam_assemble_datos.xlsx`). Los números de las armas (unidades y cartas Attack) vienen de la wiki comunitaria https://gundamassemble.wiki.gg
- Otras cartas: https://global.bandai-hobby.net/en-us/site/gundam-assemble/othercard/ (pendiente de volcar)
- Escenarios y material extra: https://global.bandai-hobby.net/en-us/site/gundam-assemble/data/enrich-gameplay/ (pendiente de volcar)
- Guía de juego organizado (06/11/2026): escuadra de exactamente 3 Mobile Suits + 9 cartas de Tactics en las partidas normales ✅

---

## 1. Preparación y construcción de escuadra

- ✅ **Escuadra libre**: cualquier combinación de unidades, sin bandos fijos
- ✅ **Sin copias** del mismo número de carta salvo rasgo *Mass Produced* (ids únicos por copia)
- ✅ **Mazo de 9 cartas** sin repetir; cartas con rasgo exigen una unidad con ese rasgo; cartas de firma exigen la unidad con ese título
- ✅ **Tamaño del mazo**: 9 cartas de las 45 oficiales; si la escuadra tiene menos de 9 elegibles (rasgos o firmas), se exigen todas
- ✅ **Validación en el servidor** (`deckRules.ts`, compartido con la pantalla de selección)
- ✅ **Robo inicial** 3 cartas; +3 al acabar la Fase 1
- ✅ **Orden propio en el Timeline**: cada jugador reordena sus fichas apiladas (pantalla de setup)
- ✅ **Iniciativa**: empieza quien tenga el TL inicial más bajo; si empatan, tirada de dado
- ✅ **Tamaño de escuadra por escenario** (3 o 5): se elige al crear la sala junto con el mapa
- ⚠️ **Habilidades de Setup**: motor preparado (`applySetupAbilities` al empezar, efectos `setup_upgrade`, `setup_energy` y `setup_timeline`); ninguna unidad publicada tiene aún una
- ⚠️ **Carriers** (White Base y Musai, DX01): datos cargados, pero no se pueden elegir (`squadRestriction`) porque ningún escenario del juego usa Carriers. Falta: unidad de 3 hexes, despliegue desde el Carrier, movimiento por secciones, LoS desde la proa, Carrier inutilizado
- ✅ **No elegibles en la escuadra**: Carriers, Reinforcement (Ball / Oggo, entran con su carta) y Zeong Head (forma de Zeong)
- ✅ **Cartas de un escenario concreto** (Amuro's Guidance: Evacuation Launches; N Field Defense: Vantage Point): no se pueden incluir en el mazo (`scenario`)
- ✅ **Mover fichas hacia atrás en la Timeline** (`retreatToken`), listo para los efectos que lo pidan

## 2. Timeline

- ✅ 20 rondas continuas (Fase 1 = 1–10, Fase 2 = 11–20); más de 20 sale del Timeline
- ✅ Se paga el TL al declarar la acción
- ✅ Nuevas fichas debajo de las existentes; empates: actúa primero quien NO actuó el último
- ✅ Al terminar la activación **no** se paga TL extra

## 3. Despliegue y activación

- ✅ Las unidades empiezan en la **Reserva** y se despliegan en su Base al activarse
- ✅ Base ocupada al desplegar: la unidad entra en la Base "como si estuviera vacía" y lo primero que hace es Advance a un hex legal (`activation.mustAdvance`); si tampoco puede avanzar, Energize (2 TL) y sigue en la Reserva
- ✅ No se puede terminar la activación sobre la Base (si aún se puede mover)
- ✅ **Acción primaria obligatoria y única** (Attack, Dash, Energize, Rescue)
- ✅ **Advance** una vez por activación, 3 hexes + Speed Upgrades
- ✅ **Command** una vez por activación cada una; no gastan la acción primaria
- ✅ **Una carta de Tactics** por activación; las de tipo Attack sustituyen al ataque primario
- ✅ Acciones adicionales a TL 0 (Dash adicional, ataque adicional)
- ✅ Si la unidad activa es derrotada, su activación termina

## 4. Movimiento y terreno

- ✅ Subir cuesta +1 por nivel; bajar no cuesta
- ✅ **Saltar** desde terreno elevado (pasa huecos y enemigos más bajos)
- ✅ Atravesar aliados sí, enemigos / Garrisons enemigas / Base enemiga no
- ✅ **Engagement**: −1 al movimiento y obligación de atacar a un enemigo trabado
- ✅ **Agua y Debris**: −1 al movimiento iniciado dentro; −1 Accuracy al atacar a / desde ellos
- ✅ **Impassable**: solo se cruza con Hover y nunca se termina dentro
- ✅ **Minovsky Particles**: −2 Accuracy a no adyacentes (no acumulable)
- ✅ **Hover** (y Hover condicionado a Upgrades, p.ej. Jet Through)
- ✅ Recoger Upgrades / Energy al terminar un movimiento o desplegar

## 5. Combate

- ✅ Línea de visión oficial (terreno más alto que ambos; enemigos a la misma elevación; distinta elevación; los aliados no bloquean; si la línea pasa justo entre dos hexes, el atacante elige en cada punto por separado — Q&A 3)
- ✅ d10; Accuracy modifica el valor del dado salvo 1 (fallo) y 9-10 (crítico); impacta con 4+
- ✅ Elevación ±1 Accuracy
- ✅ Dados = Strength del arma + Strength Upgrades + modificadores (antes los dados extra se perdían)
- ✅ Efectos de crítico una sola vez por ataque; se aplican aunque los Shields eviten todo el daño
- ✅ Shields: se aplican tras el resto de efectos, se ponen boca abajo y se reactivan en la siguiente activación
- ✅ Fracture: +3 si recibe 3+ de daño de combate en un ataque
- ✅ Disarm: repite todos los impactos y no hay efectos de crítico. Se aplica **después** de las habilidades [After Attack Roll] del atacante (Inspiring Presence, Permet Burst, cartas), como dice el orden del ataque (Q&A 35); los dados extra de crítico van después
- ✅ Slow: el siguiente Advance no mueve
- ✅ Push / Pull con colisiones (2 de daño)
- ✅ Ataques que también alcanzan a los adyacentes al objetivo (una sola tirada)
- ✅ Derrota: VP al rival, Reserva, +2 TL, HP al máximo, sin estados, conserva Energy y Upgrades
- ✅ **Ventanas de Response durante el ataque**: antes y después de la tirada (primero el atacante, luego el defensor); el ataque se pausa solo si alguien tiene una carta jugable
- ✅ **Plantillas de área "SP" colocadas a mano**: el jugador orienta la cuña con el ratón o la gira (6 orientaciones) y centra la flor en cualquier hex a alcance; el servidor valida la colocación (`aim` en ATTACK / PLAY_CARD) y, sin ella, elige la que más enemigos alcanza
  - Cuña comprobada con los diagramas: War Edge (fondo 2: 2 + 3 hexes) y Twin Buster Rifle (fondo 3: 2 + 3 + 4)
  - ✅ 240mm Low-Recoil Cannon y Quadruple Bop Missile: plantillas fijas (`area: 'pattern'`, `areaCells`) copiadas de los diagramas de las cartas: el 240mm es un hex adyacente más los 3 de detrás; el Bop Missile, una flor de 7 con el centro a 2 hexes que toca a la unidad. Las cuatro plantillas oficiales se giran en 6 orientaciones
- ✅ **Elección del jugador** en Push/Pull: quien empuja o atrae elige cada hex entre los válidos y puede parar antes, incluso sin mover (Q&A 7). También puede **elegir chocar** contra terreno más alto, una unidad, Garrison, RWS o Base (2 de daño), como en el ejemplo del Knuckle Shield del reglamento
- ✅ Las Bases son estructuras: no se puede empujar a nadie encima (se choca)
- ✅ Al terminar un Push / Pull (o el paso del Shackle Claw) en un hex con Upgrade, la unidad lo recoge ("ends any movement action")
- ✅ Los objetivos de un ataque se siguen aunque los empujen durante el ataque (Q&A 23)
- ✅ **[Range N] exige línea de visión** también en habilidades y cartas ("Within Range versus Within Hexes"): Inspiring Presence, Permet Burst, Psycho-Frame, Coordinated Payload, Epic Shot, Challenge, Interception, Formative Strength, Rescue Maneuver, Material Transfer, Interference Pattern, Bulwark Siege, Breaker Sweep, Swift Appropriation, BIT Shield
- ✅ Push/Pull hacia un hex más bajo: la unidad cae sin daño (Q&A 10)

## 6. Habilidades y cartas

- ✅ Ongoing: Zero System, Firing Line, Exploit Weakness, Fight to the End, Three-Times Faster, Hover, Jet Through, Newtype Destroyer…
- ✅ Command: Full Power, Checkmate, No Escape, Sundering Strike, Hunter's Edge, Frenzied Charge, Alaya-Vijnana, Annihilate, Rescue Maneuver, BIT Stave / Corax / Iśvara B Type Direct…
- ✅ Críticos "This unit Moves 2, ignoring Engagement" del Beam Saber de Wing Zero y el Beam Arquebus de Pharact (faltaban): el jugador elige el hex al acabar el ataque (`pendingFollowUp` sin arma)
- ✅ Zaku Bazooka: el Dash adicional no depende de hacer daño; Stunning Shot afecta a cada objetivo aunque los Shields eviten el daño; Char Kick puede dar a una Garrison (elige derrotar una unidad, si no Garrison, si no la más tocada)
- ✅ Systematic Elimination: +4 Strength solo al siguiente ataque ("this attack"), no a toda la activación
- ✅ Sayla's Encouragement con **cualquier daño**: además de su ventana tras el daño de un ataque, al acabar una acción en la que una unidad propia recibió daño (colisión, habilidades, cartas, ataques sin ventana) se abre la ventana `after_damage` para su dueño
- ✅ **Response de unidad a decisión del jugador**: se ofrecen en la ventana de su momento y el jugador las usa o pasa (`USE_RESPONSE_ABILITY`, opciones en `responseAbilityOptions`):
  - antes de tirar: Challenge, Psycho-Frame Synchrony, Coordinated Payload
  - tras tirar: Inspiring Presence, Permet Burst (eligiendo el dado), Toss Away
  - tras el daño: Stunning Shot, Lockdown
  - tras moverse (ventana `after_move`, antes que la del rival): Blitzing Slash, Char Kick (eligiendo el enemigo, también Garrisons)
  - Se pueden combinar con cartas Response en la misma ventana
- ✅ Siguen siendo automáticas las que no tienen nada que decidir: Escape from Side 7, Supply, Crowd Control
- ✅ Efectos con objetivo a elegir: Swift Appropriation (qué Upgrade), Drone Assault y Bit Assault (a quién daña cada RWS), Iśvara B Type al desplegarse, Rescue Maneuver (qué Garrison)
- ⚠️ Los ataques repetidos o fuera de turno (crítico de repetir, Counter Attack, Protective Shot) no abren ventanas de Response
- ✅ **Challenge** (botón durante el ataque enemigo) y **Material Transfer** (el jugador reparte los Upgrades)

### Remote Weapon Systems (Q&A 110)
- ✅ BIT Stave, Corax e Iśvara B Type: empiezan en la reserva de su unidad; se despliegan o recolocan en un hex vacío a alcance con su habilidad "Direct"
- ✅ No bloquean LoS ni movimiento, no causan Engagement, nadie termina en su hex; se pueden atacar (1 HP, 2 VP); vuelven a la reserva al ser destruidas o al caer su unidad; Push/Pull chocan con ellas
- ✅ Efectos: Corax +1 Accuracy a aliados contra enemigos adyacentes; BIT Stave −1 de daño a aliados adyacentes; Iśvara 1 de daño a un enemigo adyacente al desplegarse; Beam Rifle de Aerial; crítico del Beam Saber de Darilbalde
- ❌ Empujar o atraer RWS (ningún efecto actual lo hace)

### Cartas de Tactics (lista oficial: 45)
- ✅ **Las 45 jugables**: 3 Attack, 25 Command y 17 Response (antes de tirar, después de tirar y tras el daño), incluidas On-Site Integration y Special OPs (elegir Upgrade), Bit Assault (recolocar varias RWS), Interception (Challenge) y Protective Shot (ataque fuera de turno)
- ✅ Iron-Blooded Tenacity completa: evita la derrota (queda a 1 HP) y luego mueve hasta 2 y ataca con Rex Claws a Timeline 0 (`pendingFollowUp`, acción `FOLLOW_UP`)
- Se conservan 17 cartas de la demo (marcadas como `demo`), ocultas por defecto en la selección de mazo

### Deluxe Set 01 (13 unidades, 2 Reinforcement, 36 cartas)
- ✅ **Unidades**: Gundam, Guncannon, Guntank, GM, Ball, Zaku I, Rick Dom, Zeong / Zeong Head, Zaku Minelayer y Oggo con todas sus armas y habilidades (números leídos de las cartas oficiales; tests en `units.test.ts`)
- ✅ **Transform**: Emergency Escape (Zeong, 1 Energy) evita la derrota y la convierte en Zeong Head sin daño; Vengeful Echo devuelve a Zeong a la Reserva al caer Zeong Head (el rival gana 9 VP)
- ✅ **Reinforcements**: Ball / Oggo Reinforcements añaden la unidad a la Reserva con su ficha al final de la ronda siguiente; al caer sale de la partida con su ficha
- ✅ **Space Mines** (Mine Cluster, Mine Pack Thrusters, Minefield Cascade) y **Fusion Charges** (Gravedigger): fichas en el tablero (`GameState.tokens`, `tokens.ts`) que detonan cuando un enemigo acaba un movimiento en su hex o al lado (también tras un Push/Pull)
- ✅ **Daño que no es de combate**: Judgement of Zeon (+1, sin acumular) y Colony Suppression (ventana `after_noncombat_damage`); todo daño sabe qué unidad lo hace (`DamageOpts.source`)
- ✅ **"After an enemy ends its movement…"**: Reactive Fire, Cowardly Reflex y Zaku Ambush Tactics, también tras movimientos de habilidades
- ✅ **Ataques adicionales de otras unidades**: Three Man Team (TL 2 a [Timeline 1]), Three-Pronged Assault (se acercan 2 y pueden atacar), Dig In (Bop Missile a [Timeline 1]) (`activation.extraAttacks`)
- ✅ Basic Model, Entrenched (no la mueven los enemigos), Fueled, Guard, Tri-Star Assault, Artillery Support, Saturated Fire (objetivo adicional), Long Range Assault, Arm Mega Particle Cannon (gastar Energy), Newtype Reflexes (2 dados), Last Shooting (se juega sola), Veteran Swing (colisión +1), Defensive Matrix, Formation Defense, Zeon Fortification, Hyperspeed, Through the Debris…
- ⚠️ **Partes de escenario** de N Field Assault (Vantage Point), Casval's Vengeance y Kycilia's Final Stand (Kycilia's Command Post): se juega el resto de la carta
- ⚠️ Space Mines y Fusion Charges no se pueden colocar ni quitar desde el sandbox

### Pendiente tras la auditoría de diciembre de 2026
- ⚠️ Fracture se comprueba con el daño que queda tras los Shields (el reglamento no aclara el orden)

## 6b. Q&A oficial (130 preguntas revisadas)

- ✅ Q1 movimiento no fraccionable · Q3 LoS entre dos hexes, elección por punto · Q4/Q24 derrota en mitad de la activación o del ataque · Q6 no terminar donde empezó · **Q7 Push/Pull a elegir, también de 0 hexes** · Q9 Command una vez · Q10 caer sin daño · Q13 dados extra · Q14 · **Q16 empujar contra el borde no hace daño** · Q18 las áreas no dañan aliados · Q19 · Q20 Push/Pull ignoran penalizaciones · Q29 Engagement · Q34 colisión con aliados al atraer · Q37 colisión no es daño de ataque · Q38 · Q39 · **Q43/Q44 Newtype Destroyer también bloquea las Response tras el daño** · Q87 hex vacío · Q100 Move afectado por terreno · Q110 RWS
- ❌ Q2/Q22/Q28 efectos que hacen retroceder fichas en el Timeline (ninguna carta actual)
- ⚠️ Las preguntas sobre el Deluxe Set 01 (Zeong, Carriers…) están por revisar contra la implementación nueva; las de unidades aún no publicadas (Strike, Buster, Deathscythe, Heavyarms…) no aplican

## 7. Objetivos y victoria

- ✅ Se disputan al **terminar la activación** en o junto al Objetivo; con mayoría, uno neutral se captura y uno del rival se neutraliza; el control se mantiene
- ✅ VP de Objetivos al final de **cada** Fase
- ✅ Garrison enemiga destruida +2 VP; Garrison aliada rescatada +2 VP
- ✅ Empate a VP: gana el último jugador que actuó
- ✅ Eliminada la "victoria por eliminar todas las unidades" (no existe en las reglas)

## 8. Datos

- ✅ Las 28 unidades oficiales (ST01, EX01, EX02, PA01, DX01) y los 2 Reinforcement con HP, VP, TL, rasgos, firma y textos oficiales (test contra `docs/oficial`)
- ✅ **Escenarios**: Sleeping Leviathan, Azure Fang (cajas de suministros: se recogen, se sueltan con `DROP_CRATE`, al hacer Dash, al ser empujadas o al caer; 5 VP por caja al final de cada fase), Operation Lockdown (9 Impassable, Objetivo central de 8 VP) y Operation Gravedigger (Minovsky Particles, 6 Impassable, 2 Puntos de Interacción que dan 2 Fusion Charges y la acción `PLACE_CHARGES`). Transcritos del PDF oficial con una rejilla superpuesta
- ⚠️ Gravedigger: los hexes azules del plano se han tomado como elevación 2 (el plano no lo indica); revisar con el editor de mapas
- ✅ **Coste de TL, alcance, Strength, tipo de habilidad y coste de Energy** de las 15 unidades comprobados con las cartas oficiales impresas (test `Datos de unidades contra las cartas oficiales`). Corregidos: el Guncannon no tiene Challenge y el Quadruple Bop Missile del Guntank es TL 3 / Strength 5
- ✅ Habilidades Response con coste de Energy (Toss Away, Blitzing Slash, Coordinated Payload, Stunning Shot…): las decide el jugador en su ventana; el bot las usa salvo que se desactiven para esa unidad (`SET_AUTO_RESPONSES`)
- ✅ Se conservan las 6 unidades de la demo (DM01), ocultas por defecto en la selección de escuadra ("Mostrar la demo")

## 9. Multijugador / Red

- ✅ Salas privadas y emparejamiento; reconexión 5 min **solo para el mismo usuario autenticado**
- ✅ **Partida contra la máquina** con tres niveles (`bot.ts`): fácil (al azar), normal y difícil (puntúan ataques con la previsión de daño y probabilidad de derrota, y casillas por Objetivos, alcance y peligro; difícil mira además el ataque que tendría tras moverse). En 120 partidas: normal gana a fácil 93–27, difícil a fácil 104–16 y a normal entre 61–59 y 78–42 según el bando
- ✅ **Bot experto** (`planner.ts`): planifica la activación completa (atacar y moverse, moverse y atacar, rescatar, Dash + Advance, Energize) y la puntúa en VP: daño con fuego concentrado, derribos, Garrisons, mayoría en Objetivos, peligro real de los enemigos que activan antes (movimiento, alcance y línea de visión), no agruparse ante armas de área y Timeline gastado. Gana al difícil el 73,5 % de 400 partidas (`npm run duelo`)
- ✅ **Táctico** (`tactician.ts`, niveles difícil y experto, fase 5): decide Commands, cartas Command, Response (habilidades y cartas), Push/Pull, movimientos pendientes, ataques adicionales de otras unidades y Fusion Charges simulando cada opción con el motor real y varias tiradas; valora el estado (VP, daño según el valor de cada unidad, estados, Upgrades, Energy, Objetivos y cajas según las fases que quedan, Timeline, cartas) y lo que mejora el resto de la activación. Respeta las Response desactivadas por el jugador. El consejero sugiere también el Command o la carta rentable. **El experto con el táctico gana al experto sin él el 68,8 % de 160 partidas** (61,6 VP de media contra 49, mismas escuadras predefinidas en cada bando)
- ✅ **Upgrades según quién los lleva** (`upgradeValue.ts`): el táctico mide con las reglas de ataque del motor cuánto le sirve a cada unidad cada Upgrade (Speed al Delta Plus, cualquiera al Unicorn, Shields al Torohachi, umbrales de 2 Upgrades…). **Material Transfer**: prueba todos los repartos y el planificador acerca al Torohachi al aliado que más los aprovecha. **Federation Advance** y Federation Icon: mueven a los aliados solo si mejoran de posición sin exponerse. Duelo contra el experto anterior: 56,9 % ± 7,7 en 160 partidas con escuadras que llevan esas unidades o cartas; 53,8 % con todas las escuadras
- ✅ **Estrategias del experto** (agresión, control, velocidad; `plannerWeightsFor`): comprobado con `scripts/strategy-check.ts` que juegan distinto (agresión +21 % de VP por derribos, control +33 % por Garrisons y −26 % por derribos)
- ✅ **Planificador con contexto de escenario**: cajas de Azure Fang (recogerlas, no soltarlas con Dash), Space Mines y Fusion Charges enemigas, Puntos de Interacción
- ✅ **Escuadras predefinidas** (`data/squads`, 94 de la comunidad ALPHASIDE): las usan el bot de la máquina, el self-play (`--random` para escuadras al azar) y los duelos
- ✅ **Consejero** en las partidas contra la máquina: las 3 mejores jugadas para la unidad activa, con de dónde sale su valor y las casillas marcadas en el tablero (`SUGGEST_PLAYS`, `AdvisorPanel`)
- ✅ **Registro de partidas físicas** (modo mesa, abierto a cualquier usuario con cuenta): partida real apuntada jugada a jugada con los dados de la mesa (`pendingDice` / `SUBMIT_DICE`), escuadra y mazo de los dos, las cartas que roba cada uno, Deshacer, "Nadie responde" y consejero para los dos bandos. Se guarda como repetición (`physical`) al acabar o a medias ("Terminar registro", o tras 24 h sin volver) y se exporta para el modelo con `scripts/export-physical.ts`
- ✅ Modo mesa: dices qué cartas robas (mano inicial, Fase 2 y efectos) con `MESA_DRAW`
- ⚠️ Modo mesa: no hay forma de corregir a mano HP, Upgrades o posiciones (solo Deshacer); el consejero no tiene en cuenta las cartas
- ✅ **Reloj de turno** (`TURN_SECONDS`, 120 s) y de Response / elecciones (`RESPONSE_SECONDS`, 30 s): al agotarse se juega lo mínimo por el jugador; 3 veces seguidas = derrota. **Rendirse** en cualquier momento; abandono = derrota si no vuelve en 5 min
- ✅ **Partidas guardadas** fuera de memoria (`GAME_STORE=file|supabase|none`): sobreviven a un reinicio del servidor
- ✅ **Revancha** (los dos jugadores, o uno contra la máquina), **enlaces** para unirse (`?sala=`), ver como **espectador** (`?ver=`) y abrir una **repetición** (`?repeticion=`)
- ✅ **Repeticiones exactas**: estado inicial + acciones + dados; el servidor las reconstruye con el motor (el self-play comprueba en cada partida que la repetición acaba igual) y el cliente las recorre paso a paso
- ✅ **Previsión del ataque** antes de confirmar (dados, Accuracy, probabilidad de impacto, de crítico y de derrota, daño esperado)
- ✅ **Integración continua** (GitHub Actions): tipos, tests, self-play, smoke, lint y build
- ✅ **Tests por contenido**: cada arma, crítico y habilidad de las 15 unidades oficiales (`units.test.ts`), cada una de las 45 cartas (`cards.test.ts`), los datos contra la web oficial (`officialData.test.ts`) e invariantes del estado tras cada acción en partidas completas (`invariants.ts`, también en el self-play)
- ✅ Chat de partida (200 caracteres, 1 mensaje por segundo)
- ✅ **Sandbox de pruebas** (en desarrollo, o con `SANDBOX_ENABLED` / `VITE_SANDBOX_ENABLED`): partida al instante con cualquier unidad en cada bando; un jugador lleva los dos; editor de unidades (posición, HP, Energy, Upgrades, estados, ronda del Timeline, activar, añadir, quitar), tablero (terreno, elevación, Garrisons, Upgrades, Objetivos, RWS), manos, VP y fase; dados forzados o a mano; Deshacer; guardar y cargar el escenario en JSON
- ✅ Rutas de mapas protegidas: ids sin rutas (`/^[A-Za-z0-9_-]+$/`) y subida de mapas con sesión y límite de 200 KB
- ✅ El servidor valida escuadra, mazo, turno y reglas, y tira todos los dados

## 10. Pendiente (UI / 3D)

- ✅ Animación de movimiento, sonidos (con botón de silencio), chat, selector de mapa con miniatura
- ✅ Rediseño visual (revisión de UX): sistema de colores relativo (tú cian, rival rojo), tipografía, HUD por zonas, acciones visibles sin pulsar el modelo, cámara que sigue a la unidad activa, bandeja de dados, daño flotante, trazo de ataque, HUD para móvil
- ✅ Modelos GLB comprimidos con meshopt (1,6 MB en lugar de 143 MB de STL)
- ✅ Arte oficial de las cartas de unidad y de Tactics (escuadra, mazo, mano en abanico) y retratos circulares en la Timeline, el tablero y la ficha
- ✅ Bloom y viñeta, cielo estrellado y decorado de terreno (rocas, chatarra, matas)
- ✅ Un solo mapa por ahora: **Sleeping Leviathan** (escenario oficial del Starter Set 01) con Objetivos de 5 y 8 VP, 7 Garrisons por bando, 9 Upgrades y 2 de Energy. El selector de mapa vuelve a aparecer en cuanto haya más de uno en `server/data/maps`
- ⚠️ 9 de las 15 unidades oficiales no tienen modelo 3D (se dibuja una pieza genérica) y los modelos no están pintados
- ❌ Oclusión ambiental y efectos distintos por arma
