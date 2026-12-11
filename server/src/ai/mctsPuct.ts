/**
 * mctsPuct.ts — Fase 5, paso 1 (ver CLAUDE.md > "Sistema de IA" > Fase 5).
 *
 * MCTS/PUCT con árbol real (nodos con visitas/valor/prior) — a diferencia de
 * `mctsBot.ts` (Fase 2, rollouts sueltos sin árbol, ya documentado como sin
 * mejora demostrada), este SÍ construye y reutiliza un árbol de búsqueda de
 * verdad, con la fórmula PUCT de AlphaZero para balancear explotación (Q) y
 * exploración (U = c_puct · P · √N_padre / (1+N_hijo)).
 *
 * Sin red neuronal todavía (paso 1 del plan de la Fase 5): el valor de cada
 * hoja es `evaluate()` de heuristicBot.ts (la misma fórmula de la Fase 1), y
 * el prior de cada candidato es un softmax sobre una puntuación barata a 1
 * ply (UNA sola simulación por candidato, no las 4 de `heuristicBot` — el
 * prior solo tiene que guiar la exploración inicial; las estadísticas
 * acumuladas del árbol la refinan con las simulaciones sucesivas).
 *
 * Cada simulación expande EXACTAMENTE UN nodo nuevo y para ahí (evalúa +
 * retropropaga) — no juega hasta el final de la partida. Así es como MCTS
 * evita ser carísimo: solo el primer nodo nuevo de cada simulación paga el
 * coste de expansión (calcular candidatos + prior); el resto del camino ya
 * estaba en el árbol y solo cuesta la aritmética de PUCT.
 *
 * Dados y efectos con azar interno (ATTACK, ATTACK_GARRISON, USE_ABILITY,
 * PLAY_RESPONSE — pueden disparar reroll/saturated_fire/counter_attack): no
 * se cachea un hijo fijo para estas acciones porque cada visita da un
 * resultado distinto. Se resuelven a 1 ply (aplicar con dados frescos,
 * evaluar directamente, sin crear nodo hijo) y las estadísticas de la
 * arista (N, W) promedian el azar a través de las repetidas visitas — el
 * resto del árbol (movimiento, cartas, energizar, rescatar...) sí se cachea
 * y profundiza de verdad, visita a visita.
 */

import type { GameState, PlayerId, GameAction } from '../types'
import { applyAction } from '../game/actions'
import { checkGameOver, transitionToPhase2, resolveObjectiveControl } from '../game/victory'
import { getCurrentRound } from '../game/timeline'
import { drawCards } from '../game/effects'
import { evaluate, buildCandidates, buildResponseCandidates, type BotAction } from './heuristicBot'

const C_PUCT = 1.5
const VALUE_SCALE = 200        // escala de evaluate() para comprimirlo a (-1, 1) con tanh, comparable a Q
const PRIOR_TEMPERATURE = 80   // suaviza el softmax del prior — no queremos que sea casi determinista
const NUM_SIMULATIONS = 60
// Con ~60-90 candidatos típicos por decisión, más simulaciones que esto no
// alcanzan ni para visitar cada uno una vez — el árbol nunca acumula
// estadística real, degenera en "una muestra ruidosa por candidato" (peor
// que la Fase 1, que promedia 4 tiradas por candidato). Igual que en
// mctsBot.ts (Fase 2), se recorta a los TOP_K candidatos más prometedores
// por el prior antes de dejarlos competir en el árbol — así las
// simulaciones se concentran donde de verdad importan.
const TOP_K_CANDIDATES = 14
const STOCHASTIC_TYPES = new Set(['ATTACK', 'ATTACK_GARRISON', 'USE_ABILITY', 'PLAY_RESPONSE'])
const PRIMARY_ACTION_TYPES = new Set(['ATTACK', 'ATTACK_GARRISON', 'USE_ABILITY', 'PLAY_CARD', 'ADVANCE', 'RESCUE', 'ENERGIZE'])

function rollD10s(count: number): number[] {
    return Array.from({ length: count }, () => Math.floor(Math.random() * 10) + 1)
}

function squash(rawScore: number): number {
    return Math.tanh(rawScore / VALUE_SCALE)
}

function movingPlayerOf(state: GameState): PlayerId {
    return state.pendingResponse !== null ? state.pendingResponse.forPlayerId : state.activePlayerId
}

// Aplica la acción con la misma contabilidad del loop de juego real
// (transición de fase 1→2, control de objetivos) — igual que en mctsBot.ts.
function step(state: GameState, action: GameAction, playerId: PlayerId): GameState | null {
    const needsDice = action.type === 'ATTACK' || action.type === 'ATTACK_GARRISON'
    const diceRolls = needsDice ? rollD10s(20) : undefined
    const result = applyAction(state, action, playerId, diceRolls, Math.random)
    if (!result.success || !result.newState) return null
    let s = result.newState
    const nextRound = getCurrentRound(s.timeline)
    if (s.phase === 'phase1' && nextRound !== null && nextRound > 10) {
        s = transitionToPhase2(s)
        s = drawCards(s, 'player1', 3)
        s = drawCards(s, 'player2', 3)
    }
    return resolveObjectiveControl(s).newState
}

function evaluateTerminal(state: GameState, rootPlayerId: PlayerId): number {
    const over = checkGameOver(state)
    if (over.winner === null) return 0
    return over.winner === rootPlayerId ? 1 : -1
}

interface DecisionPoint { state: GameState; actedThisTurn: boolean }

function candidatesFor(dp: DecisionPoint, playerId: PlayerId): BotAction[] {
    if (dp.state.pendingResponse !== null) return buildResponseCandidates(dp.state, playerId)
    return buildCandidates(dp.state, playerId, dp.actedThisTurn)
}

// ¿Sigue el mismo jugador decidiendo (p.ej. tras ADVANCE, antes de la acción
// primaria) o pasa a otro punto de decisión? Mismo criterio que ya usan
// self-play.ts/bot-tournament.ts/mctsBot.ts.
function nextDecisionPoint(prevDp: DecisionPoint, action: GameAction, newState: GameState): DecisionPoint {
    let actedThisTurn = prevDp.actedThisTurn
    if (PRIMARY_ACTION_TYPES.has(action.type)) actedThisTurn = true
    if (action.type === 'END_ACTIVATION') actedThisTurn = false
    if (newState.activeUnitId !== prevDp.state.activeUnitId) actedThisTurn = false
    return { state: newState, actedThisTurn }
}

interface Edge {
    action: GameAction
    label: string
    isStochastic: boolean
    prior: number
    visitCount: number
    totalValue: number
    child: Node | null
}

interface Node {
    dp: DecisionPoint
    movingPlayer: PlayerId | null  // null si es terminal
    isTerminal: boolean
    expanded: boolean
    visitCount: number
    edges: Edge[]
}

function makeNode(dp: DecisionPoint): Node {
    const isTerminal = checkGameOver(dp.state).isOver
    return {
        dp,
        movingPlayer: isTerminal ? null : movingPlayerOf(dp.state),
        isTerminal,
        expanded: isTerminal, // un nodo terminal no tiene nada que expandir
        visitCount: 0,
        edges: [],
    }
}

// Prior barato: 1 sola simulación por candidato (no las 4 de heuristicBot —
// solo tiene que guiar la exploración inicial, no ser exacto).
function expandNode(node: Node, rootPlayerId: PlayerId): void {
    const movingPlayer = node.movingPlayer!
    const candidates = candidatesFor(node.dp, movingPlayer)

    const scored: { candidate: BotAction; scoreForRoot: number }[] = []
    for (const c of candidates) {
        const resultState = step(node.dp.state, c.action, movingPlayer)
        if (!resultState) continue // ilegal — applyAction lo rechazó
        const over = checkGameOver(resultState)
        const rawScore = over.isOver
            ? evaluateTerminal(resultState, movingPlayer) * VALUE_SCALE // misma escala que evaluate() para que el softmax de abajo sea comparable
            : evaluate(resultState, movingPlayer)
        // El prior se guarda siempre en la perspectiva del jugador raíz, para
        // ser comparable con Q (que también vive en ese espacio).
        scored.push({ candidate: c, scoreForRoot: movingPlayer === rootPlayerId ? rawScore : -rawScore })
    }

    if (scored.length === 0) {
        // No debería pasar (ENERGIZE/PASS_RESPONSE siempre legales) — nodo sin salida, tratar como neutro.
        node.expanded = true
        node.edges = []
        return
    }

    scored.sort((a, b) => b.scoreForRoot - a.scoreForRoot)
    const top = scored.slice(0, TOP_K_CANDIDATES)

    const maxScore = top[0].scoreForRoot
    const weights = top.map(s => Math.exp((s.scoreForRoot - maxScore) / PRIOR_TEMPERATURE))
    const sumW = weights.reduce((a, b) => a + b, 0)

    node.edges = top.map((s, i) => ({
        action: s.candidate.action,
        label: s.candidate.label,
        isStochastic: STOCHASTIC_TYPES.has(s.candidate.action.type),
        prior: weights[i] / sumW,
        visitCount: 0,
        totalValue: 0,
        child: null,
    }))
    node.expanded = true
}

function selectEdge(node: Node, rootPlayerId: PlayerId): Edge {
    const maximizing = node.movingPlayer === rootPlayerId
    const sqrtN = Math.sqrt(Math.max(1, node.visitCount))
    let best = node.edges[0]
    let bestScore = -Infinity
    for (const edge of node.edges) {
        const q = edge.visitCount > 0 ? edge.totalValue / edge.visitCount : 0
        const u = C_PUCT * edge.prior * sqrtN / (1 + edge.visitCount)
        const score = (maximizing ? q : -q) + u
        if (score > bestScore) { bestScore = score; best = edge }
    }
    return best
}

function backup(nodesPath: Node[], edgesPath: Edge[], leaf: Node, value: number): void {
    for (let i = 0; i < nodesPath.length; i++) {
        nodesPath[i].visitCount++
        edgesPath[i].visitCount++
        edgesPath[i].totalValue += value
    }
    leaf.visitCount++
}

function runSimulation(root: Node, rootPlayerId: PlayerId): void {
    const nodesPath: Node[] = []
    const edgesPath: Edge[] = []
    let node = root

    // SELECCIÓN: bajar por el árbol mientras el nodo ya esté expandido.
    while (node.expanded && !node.isTerminal && node.edges.length > 0) {
        const edge = selectEdge(node, rootPlayerId)

        if (edge.isStochastic) {
            // 1 ply: aplicar con dados/azar frescos y terminar aquí la
            // simulación — no se cachea hijo, cada visita re-muestrea.
            nodesPath.push(node); edgesPath.push(edge)
            const resultState = step(node.dp.state, edge.action, node.movingPlayer!)
            const value = !resultState ? 0
                : checkGameOver(resultState).isOver ? evaluateTerminal(resultState, rootPlayerId)
                : squash(evaluate(resultState, rootPlayerId))
            backup(nodesPath, edgesPath, node, value)
            return
        }

        if (!edge.child) {
            // Primera visita a esta arista determinista: crear el nodo hijo
            // (sin expandir todavía) y salir a expandirlo+evaluarlo abajo.
            nodesPath.push(node); edgesPath.push(edge)
            const resultState = step(node.dp.state, edge.action, node.movingPlayer!)
            if (!resultState) { backup(nodesPath, edgesPath, node, 0); return }
            edge.child = makeNode(nextDecisionPoint(node.dp, edge.action, resultState))
            node = edge.child
            break
        }

        nodesPath.push(node); edgesPath.push(edge)
        node = edge.child
    }

    // `node` es ahora terminal, o un nodo recién creado sin expandir todavía.
    if (node.isTerminal) {
        backup(nodesPath, edgesPath, node, evaluateTerminal(node.dp.state, rootPlayerId))
        return
    }
    expandNode(node, rootPlayerId)
    const value = node.edges.length === 0 ? 0 : squash(evaluate(node.dp.state, rootPlayerId))
    backup(nodesPath, edgesPath, node, value)
}

/**
 * Igual forma que `heuristicBot.chooseAction`/`mctsBot.chooseAction` —
 * intercambiable en self-play.ts/verify-replay.ts/bot-tournament.ts.
 */
export function chooseAction(state: GameState, playerId: PlayerId, actedThisTurn: boolean): BotAction | null {
    if (movingPlayerOf(state) !== playerId) return null

    const root = makeNode({ state, actedThisTurn })
    if (root.isTerminal) return null

    for (let i = 0; i < NUM_SIMULATIONS; i++) runSimulation(root, playerId)

    if (root.edges.length === 0) return null
    // Jugada final: la más VISITADA, no la de mayor Q — más robusto, porque
    // el árbol entero "ha votado" con sus simulaciones (estándar en AlphaZero).
    let best = root.edges[0]
    for (const edge of root.edges) {
        if (edge.visitCount > best.visitCount) best = edge
    }
    return { action: best.action, label: best.label }
}
