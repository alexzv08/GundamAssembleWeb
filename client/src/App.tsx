import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { io, Socket } from 'socket.io-client'
import { GameScene } from './three/GameScene'
import type { GameState, AttackPreview, ReplaySummary, PlaySuggestion } from './types/gameState'
import type { Unit, Weapon } from './types/units'
import type { AreaAim, SandboxEdit } from './types/gameState'
import { aimToward, aimTargets, rotateAim, aimKey } from './game/areaAim'
import { attackBlockers, movementSummary, engagementNote } from './game/explain'
import { hexKey, gridDistance } from './game/hexGrid'
import { actingPlayer, targetAt, baseOwnerAt, reachableFor, attackableHexes as calcAttackableHexes, attackableHexesWith, canPlayResponseCard, rwsAt, rwsDeployHexes, rwsAdjacentTo, alliedRws, isEmptyHex, responseAbilityOptions, withinRange } from './game/queries'
import { getNeighbors, keyToHex } from './game/hexGrid'
import { getUnitRound } from './game/timeline'
import { useGameData } from './game/useGameData'
import { fetchMapList } from './api/gameData'
import { UnitPanel } from './components/ui/UnitPanel'
import { TimelineBar } from './components/ui/TimelineBar'
import { TacticsHand } from './components/ui/TacticsHand'
import { ToastContainer } from './components/ui/Toast'
import type { ChatMessage } from './components/ui/ChatPanel'
import { SideRail } from './components/ui/SideRail'
import { DiceTray } from './components/ui/DiceTray'
import { AttackPreviewBox } from './components/ui/AttackPreviewBox'
import { AdvisorPanel } from './components/ui/AdvisorPanel'
import { DiceEntry } from './components/ui/DiceEntry'
import { SandboxPanel, type SandboxMoving } from './components/ui/SandboxPanel'
import { MesaBar } from './components/ui/MesaBar'
import { mesaHand, mesaResume } from './game/mesa'
import { DrawPicker } from './components/ui/DrawPicker'
import { useIsMobile } from './game/useIsMobile'
import { myFollowUp, followUpMoveHexes, followUpAttackHexes } from './game/followUp'
import { C, button } from './theme'
import { sfx, isMuted, setMuted } from './game/sound'
import { ChoiceModal, type ChoiceRequest } from './components/ui/ChoiceModal'
import { UPGRADE_OPTIONS } from './components/ui/choiceOptions'
import { useToasts } from './components/ui/useToasts'
import { AuthScreen } from './components/ui/AuthScreen'
import { ProfileModal } from './components/ui/ProfileModal'
import { UsernameSetupModal } from './components/ui/UsernameSetupModal'
import { GameStatusBar } from './components/ui/GameStatusBar'
import { GameOverModal } from './components/ui/GameOverModal'
import { ReplayBar } from './components/ui/ReplayBar'
import { readLink, clearLink, shareUrl, copyText } from './game/links'
import { LobbyScreen } from './screens/LobbyScreen'
import { WaitingScreen } from './screens/WaitingScreen'
import { SquadSelectionScreen } from './screens/SquadSelectionScreen'
import { SetupScreen } from './screens/SetupScreen'
import { supabase } from './lib/supabase'
import type { User } from '@supabase/supabase-js'
import { GameScreenPreview } from './components/experimental/GameScreenPreview'

const HAND_STRIP_H = 140

const socket: Socket = io(import.meta.env.VITE_SERVER_URL as string, {
  autoConnect: false,
  auth: (cb: (data: { token: string | null }) => void) => {
    supabase.auth.getSession().then(({ data }) => {
      cb({ token: data.session?.access_token ?? null })
    })
  },
})

const EMPTY_SET: Set<string> = new Set()

type SelectionMode = 'none' | 'moving' | 'attacking' | 'dashing' | 'using_ability' | 'ability_hex' | 'playing_card' | 'card_hex' | 'ally_target' | 'bit_assault' | 'step_pick'

// Selección en varios pasos (habilidades y cartas del Deluxe Set 01): cada paso resalta los
// hexes válidos; un paso opcional se puede saltar (queda '' en su lugar).
interface PickStep { prompt: string; hexes: Set<string>; tone?: 'move' | 'target'; optional?: boolean }
interface StepPick { next: (picks: string[]) => PickStep | null; picks: string[]; step: PickStep; done: (picks: string[]) => void }

// Hex vacío para una ficha (Space Mine, Fusion Charge): sin unidad, Garrison, RWS, ficha ni Impassable
function emptyForToken(gs: GameState, key: string): boolean {
  const h = gs.board[key]
  if (!h || h.occupiedBy || h.garrisonToken || h.terrain === 'impassable' || rwsAt(gs, key)) return false
  return !Object.values(gs.tokens ?? {}).some(t => hexKey(t.position) === key)
}
type AppScreen = 'auth' | 'lobby' | 'waiting' | 'squad_selection' | 'setup' | 'playing'

export default function App() {
  const gameData = useGameData()

  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<{ username: string; avatar_url: string | null } | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [screen, setScreen] = useState<AppScreen>('auth')
  const [playerName, setPlayerName] = useState('')
  const [roomId, setRoomId] = useState('')
  const [roomInput, setRoomInput] = useState('')
  // Asiento del jugador (su bando). En el modo mesa lleva los dos: `myPlayerId` es el
  // bando que debe decidir ahora; los colores y "Tú" siguen siendo los de su asiento.
  const [seatId, setMyPlayerId] = useState<'player1' | 'player2' | null>(null)
  const [connected, setConnected] = useState(false)
  const [lobbyError, setLobbyError] = useState('')
  const [gameState, setGameState] = useState<GameState | null>(null)
  const myPlayerId = (gameState?.mesa || gameState?.sandbox) && seatId && gameState.phase !== 'setup' && gameState.phase !== 'finished' ? actingPlayer(gameState) : seatId
  // Sandbox de pruebas: modo edición, hex y unidad seleccionados y "mover" pendiente
  const [sbxEdit, setSbxEdit] = useState(false)
  const [sbxHex, setSbxHex] = useState<string | null>(null)
  const [sbxUnit, setSbxUnit] = useState<string | null>(null)
  const [sbxMoving, setSbxMoving] = useState<SandboxMoving>(null)
  const sandboxEdit = useCallback((edit: SandboxEdit) => socket.emit('SANDBOX_EDIT', { edit }), [])
  // Modo mesa: preparación (escuadra del rival y la tuya) y quién gana la iniciativa si empatan
  const [mesaPhase, setMesaPhase] = useState<'rival' | 'mine' | null>(null)
  const [rivalFirst, setRivalFirst] = useState<'player1' | 'player2'>('player1')
  const [mesaRivalName, setMesaRivalName] = useState('Rival')
  // Modo mesa: selector de cartas robadas abierto (se abre solo cuando hay robos pendientes)
  const [drawLater, setDrawLater] = useState<string | null>(null)
  // Bando con cartas robadas por elegir (primero el tuyo)
  const pickSide = gameState?.mesa && seatId
    ? [seatId, seatId === 'player1' ? 'player2' as const : 'player1' as const].find(p => (gameState.players[p].tactics.toPick ?? 0) > 0) ?? null
    : null
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null)
  const [panelUnitId, setPanelUnitId] = useState<string | null>(null)
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('none')
  const [reachableHexes, setReachableHexes] = useState<Set<string>>(new Set())
  const [attackableHexes, setAttackableHexes] = useState<Set<string>>(new Set())
  const [message, setMessage] = useState('')
  const [selectedWeaponIndex, setSelectedWeaponIndex] = useState<number | null>(null)
  const [pendingAbilityIndex, setPendingAbilityIndex] = useState<number | null>(null)
  const [pendingCardId, setPendingCardId] = useState<string | null>(null)
  const [choice, setChoice] = useState<ChoiceRequest | null>(null)
  const [chat, setChat] = useState<ChatMessage[]>([])
  const [muted, setMutedState] = useState(isMuted())
  const isMobile = useIsMobile()
  // Previsión del ataque sobre el hex bajo el ratón
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ key: string; data: AttackPreview } | null>(null)
  // Iron-Blooded Tenacity: hex elegido para moverse (paso 1) antes de elegir objetivo (paso 2)
  // Plantilla de área fijada (rotada a mano o tocada en móvil); si no, sigue al ratón
  const [aimLock, setAimLock] = useState<AreaAim | null>(null)
  const [followTo, setFollowTo] = useState<{ id: string; to: { q: number; r: number } | null } | null>(null)
  const [mobileSheet, setMobileSheet] = useState<'info' | 'unit' | 'hidden' | null>(null)
  const allyPickRef = useRef<((allyId: string) => void) | null>(null)
  const [bitAssault, setBitAssault] = useState<{ unitId: string; cardId: string; queue: string[]; picks: string[] } | null>(null)
  const [stepPick, setStepPick] = useState<StepPick | null>(null)
  const [tokenTooltip, setTokenTooltip] = useState<string | null>(null)
  const [logHoveredHexes, setLogHoveredHexes] = useState<Set<string>>(new Set())
  // Consejero (solo contra la máquina): jugadas propuestas y la que se está mirando
  // Las jugadas propuestas dejan de valer en cuanto cambia la partida (sig distinta)
  const [advisorState, setAdvisor] = useState<{ sig: string; plays: PlaySuggestion[] | null; error: string | null } | null>(null)
  const [advisorHoverState, setAdvisorHover] = useState<PlaySuggestion | null>(null)
  const advisorSig = gameState ? `${gameState.activeUnitId}|${gameState.log.length}|${gameState.hasUsedPrimaryAction}|${gameState.activation?.advanced}` : ''
  // Modo mesa, "Nadie responde": pasa solas las ventanas de Response de la acción en curso
  const passSig = gameState ? `${gameState.activeUnitId}|${gameState.hasUsedPrimaryAction}|${gameState.activation?.attacksMade.length ?? 0}|${gameState.activation?.cardPlayed}` : ''
  const [autoPassSig, setAutoPassSig] = useState<string | null>(null)
  const lastAutoPass = useRef('')
  useEffect(() => {
    const pr = gameState?.pendingResponse
    if (!gameState?.mesa || !pr || gameState.pendingDice || autoPassSig !== passSig) return
    const key = `${passSig}|${pr.trigger}|${pr.forPlayerId}|${gameState.log.length}`
    if (lastAutoPass.current === key) return
    lastAutoPass.current = key
    socket.emit('GAME_ACTION', { action: { type: 'PASS_RESPONSE' } })
  }, [gameState, autoPassSig, passSig])
  const advisor = advisorState?.sig === advisorSig ? advisorState : null
  const advisorHover = advisor ? advisorHoverState : null
  const [selectedSquad, setSelectedSquad] = useState<string[]>([])
  const [selectedDeck, setSelectedDeck] = useState<string[]>([])
  const [squadStep, setSquadStep] = useState<'units' | 'deck'>('units')
  const [squadSubmitted, setSquadSubmitted] = useState(false)
  const [setupConfirmed, setSetupConfirmed] = useState(false)
  const [isSearching, setIsSearching] = useState(false)
  const [lobbyMode, setLobbyMode] = useState<'main' | 'private'>('main')
  const [maps, setMaps] = useState<{ id: string; name: string; description?: string }[]>([{ id: 'DemoMap', name: 'Sleeping Leviathan' }])
  const [mapId, setMapId] = useState('DemoMap')
  const [squadSize, setSquadSize] = useState(3)
  useEffect(() => { fetchMapList().then(r => setMaps(r.maps)).catch(() => {}) }, [])
  const [showProfile, setShowProfile] = useState(false)
  // Espectador, revancha y repeticiones
  const [spectating, setSpectating] = useState(false)
  const [spectators, setSpectators] = useState(0)
  const [replayId, setReplayId] = useState<string | null>(null)
  const [rematch, setRematch] = useState<'none' | 'sent' | 'rival' | 'unavailable'>('none')
  const [replay, setReplay] = useState<{ id: string; summary: ReplaySummary; total: number; index: number } | null>(null)
  const [replayPlaying, setReplayPlaying] = useState(false)
  const [replaySpeed, setReplaySpeed] = useState(1)
  const [replayLoading, setReplayLoading] = useState(false)
  const replayReq = useRef(0)
  const spectatingRef = useRef(false)
  useEffect(() => { spectatingRef.current = spectating }, [spectating])
  const pendingLink = useRef(readLink())
  const [needsUsernameSetup, setNeedsUsernameSetup] = useState(false)
  const [usernameSuggestion, setUsernameSuggestion] = useState('')

  const gameStateRef = useRef<GameState | null>(null)
  const myPlayerIdRef = useRef<'player1' | 'player2' | null>(null)
  const { toasts, addToast } = useToasts()

  useEffect(() => { gameStateRef.current = gameState }, [gameState])
  useEffect(() => { myPlayerIdRef.current = seatId }, [seatId])

  const clearSelection = useCallback(() => {
    setSelectedUnitId(null)
    setSelectionMode('none')
    setReachableHexes(new Set())
    setAttackableHexes(new Set())
    setSelectedWeaponIndex(null)
    setPendingAbilityIndex(null)
    setPendingCardId(null)
    setAimLock(null)
    setStepPick(null)
  }, [])

  // ─── SELECCIÓN EN VARIOS PASOS ─────────────────────────────────────────────
  const showStep = useCallback((step: PickStep) => {
    setSelectionMode('step_pick')
    setReachableHexes(step.tone === 'target' ? new Set() : step.hexes)
    setAttackableHexes(step.tone === 'target' ? step.hexes : new Set())
    setMessage(step.prompt + (step.optional ? ' (o «Saltar»)' : ''))
  }, [])
  const startSteps = useCallback((next: StepPick['next'], done: StepPick['done']) => {
    const step = next([])
    if (!step) { done([]); return }
    if (step.hexes.size === 0) { setMessage(`${step.prompt}: no hay opciones válidas`); return }
    setStepPick({ next, picks: [], step, done })
    showStep(step)
  }, [showStep])
  // key = hex elegido; '' = saltar este paso
  const advanceStep = useCallback((key: string) => {
    if (!stepPick) return
    const picks = [...stepPick.picks, key]
    let step = stepPick.next(picks)
    // Pasos sin opciones: si son opcionales se saltan solos
    while (step && step.hexes.size === 0 && step.optional) { picks.push(''); step = stepPick.next(picks) }
    if (!step) {
      const done = stepPick.done
      setStepPick(null)
      setSelectionMode('none')
      setReachableHexes(new Set())
      setAttackableHexes(new Set())
      done(picks)
      return
    }
    setStepPick({ ...stepPick, picks, step })
    showStep(step)
  }, [stepPick, showStep])

  // Envía un ATTACK con las opciones de DX01: gastar Energy (Arm Mega Particle Cannon)
  // y enemigos adicionales (Saturated Fire del Oggo)
  const emitAttack = useCallback((action: { type: 'ATTACK'; unitId: string; weaponIndex: number; targetId: string; aim?: AreaAim }) => {
    if (!gameState || !myPlayerId) return
    const unit = gameState.units[action.unitId]
    const weapon = unit?.weapons[action.weaponIndex]
    const go = (extra: object) => socket.emit('GAME_ACTION', { action: { ...action, ...extra } })
    if (!unit || !weapon) { go({}); return }
    const withExtraTargets = (extra: object) => {
      const et = gameState.activation?.unitId === unit.id ? gameState.activation.extraTargets?.[weapon.name] : undefined
      const cands = et && unit.position ? Object.values(gameState.units)
        .filter(u => u.playerId !== myPlayerId && u.position && u.id !== action.targetId && withinRange(gameState, myPlayerId, unit.position!, u.position, et.range))
        .map(u => hexKey(u.position!)) : []
      if (!et || cands.length === 0) { go(extra); return }
      startSteps(picks => picks.length < et.count
        ? { prompt: `${weapon.name}: elige el enemigo adicional`, hexes: new Set(cands.filter(k => !picks.includes(k))), tone: 'target', optional: true }
        : null,
      picks => go({ ...extra, extraTargetIds: picks.filter(Boolean).map(k => gameState.board[k].occupiedBy!) }))
    }
    if (weapon.effectData?.type === 'energy_for_strength' && unit.energy > 0) {
      setChoice({ kind: 'single', title: `${weapon.name}: ¿gastas 1 Energy para ganar [Strength +${weapon.effectData.amount ?? 2}] en este ataque?`,
        options: [{ value: '1', label: 'Sí, gastar 1 Energy' }, { value: '0', label: 'No' }],
        onPick: v => { setChoice(null); withExtraTargets(v === '1' ? { spendEnergy: 1 } : {}) } })
      return
    }
    withExtraTargets({})
  }, [gameState, myPlayerId, startSteps])

  // ─── AUTH ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    async function applySession(u: User) {
      setUser(u)
      const { data: prof } = await supabase
        .from('profiles')
        .select('username, avatar_url')
        .eq('id', u.id)
        .maybeSingle()
      if (prof) {
        setProfile(prof)
        setPlayerName(prof.username)
        if (/^player_[0-9a-f]{8}$/.test(prof.username)) {
          const meta = u.user_metadata
          const suggestion = (
            (meta?.full_name as string) || (meta?.name as string) || (meta?.user_name as string) || ''
          ).trim().slice(0, 32)
          setUsernameSuggestion(suggestion)
          setNeedsUsernameSetup(true)
        }
      } else {
        const meta = u.user_metadata
        const suggestion = (
          (meta?.full_name as string) || (meta?.name as string) || (meta?.user_name as string) || ''
        ).trim().slice(0, 32)
        setUsernameSuggestion(suggestion)
        setNeedsUsernameSetup(true)
        setPlayerName(suggestion || 'Piloto')
      }
    }

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session?.user) {
        await applySession(session.user)
        socket.connect()
        // Solo desde la pantalla de login: si ya se está reconectando a una partida, no se toca
        setScreen(s => s === 'auth' ? 'lobby' : s)
      }
      setAuthLoading(false)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      // Supabase vuelve a emitir SIGNED_IN al volver a la pestaña: solo se va al lobby
      // si se venía de la pantalla de login (antes sacaba al jugador de la partida)
      if (event === 'SIGNED_IN' && session?.user) {
        await applySession(session.user)
        if (!socket.connected) socket.connect()
        setScreen(s => s === 'auth' ? 'lobby' : s)
        setAuthLoading(false)
      } else if (event === 'SIGNED_OUT') {
        setUser(null)
        socket.disconnect()
        setScreen('auth')
      }
      // TOKEN_REFRESHED: no hace falta reconectar. El servidor solo comprueba el token
      // al conectar y el socket pide el token actual en cada reconexión (auth callback);
      // cortar la conexión avisaba al rival de una desconexión cada hora.
    })

    return () => subscription.unsubscribe()
  }, [])

  // ─── SOCKET EVENTS ────────────────────────────────────────────────────────
  useEffect(() => {
    socket.on('connect', () => {
      setConnected(true)
      // Registro de partidas físicas: también se retoma si el móvil cerró la pestaña
      const saved = sessionStorage.getItem('reconnectData') ?? mesaResume.get()
      if (saved) {
        try {
          const { roomId, playerId } = JSON.parse(saved)
          socket.emit('RECONNECT', { roomId, playerId })
        } catch {
          sessionStorage.removeItem('reconnectData')
        }
      }
    })
    socket.on('disconnect', () => setConnected(false))
    socket.on('connect_error', (err) => {
      if (['AUTH_REQUIRED', 'AUTH_INVALID', 'AUTH_ERROR'].includes(err.message)) {
        setUser(null)
        setScreen('auth')
      }
    })

    socket.on('ROOM_CREATED', ({ roomId, playerId }: { roomId: string; playerId: 'player1' | 'player2' }) => {
      setRoomId(roomId)
      setMyPlayerId(playerId)
      sessionStorage.setItem('reconnectData', JSON.stringify({ roomId, playerId }))
      setScreen('waiting')
    })

    socket.on('JOIN_ERROR', ({ message }: { message: string }) => { setLobbyError(message); setLobbyMode('private') })
    socket.on('SPECTATE_ERROR', ({ message }: { message: string }) => { setLobbyError(message); setLobbyMode('private') })
    socket.on('SPECTATE_STARTED', ({ roomId: rId, gameState: gs, replayId: rid }: { roomId: string; gameState: GameState; replayId: string | null }) => {
      setSpectating(true)
      setMyPlayerId(null)
      setRoomId(rId)
      setGameState(gs)
      setReplayId(rid)
      setChat([])
      setScreen('playing')
      setMessage('Viendo la partida como espectador')
    })
    socket.on('SPECTATE_ENDED', ({ message: msg }: { message: string }) => {
      if (myPlayerIdRef.current) return
      setSpectating(false)
      setGameState(null)
      setScreen('lobby')
      addToast(msg, C.amber, 4000)
    })
    socket.on('SPECTATORS', ({ count }: { count: number }) => setSpectators(count))
    socket.on('REMATCH_REQUESTED', ({ playerId }: { playerId: string }) => {
      if (!myPlayerIdRef.current) return
      setRematch(playerId === myPlayerIdRef.current ? 'sent' : 'rival')
    })
    socket.on('REMATCH_UNAVAILABLE', () => { if (myPlayerIdRef.current) setRematch('unavailable') })
    socket.on('MATCH_SEARCHING', () => setIsSearching(true))
    socket.on('MATCH_CANCELLED', () => setIsSearching(false))

    socket.on('SQUAD_SELECTION_STARTED', ({ playerId, roomId: rId, squadSize: size, mesa }: { playerId: 'player1' | 'player2'; roomId: string; squadSize?: number; mesa?: boolean }) => {
      setMyPlayerId(playerId)
      setMesaPhase(mesa ? 'rival' : null)
      setRivalFirst('player1')
      setRoomId(rId)
      setSquadSize(size ?? 3)
      setSelectedSquad([])
      setSelectedDeck([])
      setSquadStep('units')
      setSquadSubmitted(false)
      setIsSearching(false)
      setLobbyMode('main')
      setRematch('none')
      setReplayId(null)
      setGameState(null)
      setSpectating(false)
      setSpectators(0)
      sessionStorage.setItem('reconnectData', JSON.stringify({ roomId: rId, playerId }))
      if (mesa) mesaResume.set(JSON.stringify({ roomId: rId, playerId }))
      setScreen('squad_selection')
    })

    socket.on('SQUAD_ACCEPTED', () => setSquadSubmitted(true))
    // Registro de partida física terminado (guardado aunque no haya acabado)
    socket.on('MESA_FINISHED', ({ replayId: rid }: { replayId: string | null }) => {
      sessionStorage.removeItem('reconnectData')
      mesaResume.clear()
      setGameState(null)
      setMyPlayerId(null)
      setPanelUnitId(null)
      setScreen('lobby')
      addToast(rid ? 'Partida guardada. La tienes en Repeticiones.' : 'Registro cerrado (no había jugadas que guardar)', C.ok, 5000)
    })
    // Modo mesa: escuadra del rival aceptada → ahora la tuya
    socket.on('MESA_RIVAL_ACCEPTED', () => { setMesaPhase('mine'); setSelectedSquad([]); setSelectedDeck([]); setSquadStep('units') })
    socket.on('CHAT_MESSAGE', (m: ChatMessage) => { setChat(prev => [...prev.slice(-99), m]); sfx.chat() })

    socket.on('GAME_STARTED', ({ gameState, playerId }: { gameState: GameState; playerId: 'player1' | 'player2' }) => {
      setGameState(gameState)
      setMyPlayerId(playerId)
      setSetupConfirmed(false)
      setScreen(gameState.phase === 'setup' ? 'setup' : 'playing')
      setMessage(gameState.phase === 'setup' ? 'Ordena tus unidades en el Timeline' : '¡Partida iniciada!')
    })

    socket.on('GAME_STATE_UPDATE', ({ gameState: newState, diceRolls }: { gameState: GameState; diceRolls?: number[] }) => {
      const prevState = gameStateRef.current

      if (prevState) {
        if (diceRolls?.length) sfx.dice()
        const someoneHurt = Object.values(newState.units).some(u => prevState.units[u.id] && u.position && u.currentHp < prevState.units[u.id].currentHp)
        if (someoneHurt) sfx.hit()
        const moved = Object.values(newState.units).some(u => {
          const p = prevState.units[u.id]?.position
          return p && u.position && (p.q !== u.position.q || p.r !== u.position.r)
        })
        if (moved) sfx.move()
        if (prevState.activeUnitId !== newState.activeUnitId && newState.activeUnitId) {
          if (newState.activePlayerId === myPlayerIdRef.current) sfx.myTurn()
          const unit = newState.units[newState.activeUnitId]
          const mine = newState.activePlayerId === myPlayerIdRef.current
          setMessage('')
          addToast(mine ? `Tu turno: ${unit?.name ?? '?'}` : `Turno de ${newState.players[newState.activePlayerId]?.name}: ${unit?.name ?? '?'}`,
            mine ? C.amber : C.enemy, 2600)
        }

        Object.values(newState.units).forEach(unit => {
          const prev = prevState.units[unit.id]
          if (prev?.position && !unit.position) { addToast(`¡${unit.name} derrotado!`, C.danger, 4000); sfx.defeat() }
        })

        Object.values(newState.board).forEach(hex => {
          if (!hex.objectiveToken) return
          const prev = prevState.board[hexKey(hex.coord)]?.objectiveToken?.controlledBy
          const next = hex.objectiveToken.controlledBy
          if (prev === undefined || prev === next) return
          addToast(next ? (next === myPlayerIdRef.current ? '¡Objetivo capturado!' : `${newState.players[next].name} captura un Objetivo`) : 'Objetivo neutralizado', C.amber, 3500)
        })

        Object.values(prevState.board).forEach(hex => {
          if (hex.garrisonToken && !newState.board[hexKey(hex.coord)]?.garrisonToken) addToast('Garrison retirada del tablero (+2 VP)', C.ok)
        })

        if (newState.activeUnitId && prevState.activeUnitId === newState.activeUnitId) {
          const prevUnit = prevState.units[newState.activeUnitId]
          const newUnit = newState.units[newState.activeUnitId]
          if (prevUnit && newUnit) {
            if (newUnit.upgrades.length > prevUnit.upgrades.length) {
              const gained = newUnit.upgrades[newUnit.upgrades.length - 1]
              const labels: Record<string, string> = {
                attack: 'Strength Upgrade', shield: 'Shield Upgrade', movement: 'Speed Upgrade',
              }
              addToast(`${labels[gained.type] ?? 'Upgrade'} conseguido`, C.ok)
            } else if (newUnit.energy > prevUnit.energy) {
              addToast('+1 Energy', C.amber, 2000)
            }
          }
        }
      }

      if (newState.phase === 'phase1' && prevState?.phase !== 'phase1') {
        setScreen('playing')
        setSetupConfirmed(false)
        setMessage('¡Partida iniciada!')
      }

      setGameState(newState)
      // H1: al empezar la activación de una unidad tuya queda seleccionada
      // (sus acciones aparecen sin tener que pulsar el modelo)
      setSelectedUnitId(prev => {
        if (newState.activeUnitId !== prev) {
          setReachableHexes(new Set())
          setAttackableHexes(new Set())
          setSelectionMode('none')
          setSelectedWeaponIndex(null)
          setPanelUnitId(null)
          return newState.activePlayerId === myPlayerIdRef.current || newState.mesa || newState.sandbox ? newState.activeUnitId : null
        }
        return prev
      })
    })

    socket.on('GAME_OVER', ({ gameState, winner, reason, replayId: rid }: { gameState: GameState; winner: string | null; reason: string; replayId?: string | null }) => {
      if (gameState.mesa) mesaResume.clear()
      setGameState(gameState)
      setReplayId(rid ?? null)
      setMessage(winner
        ? `¡Gana ${gameState.players[winner as 'player1' | 'player2'].name}! — ${reason}`
        : `Empate — ${reason}`)
      clearSelection()
    })

    socket.on('ACTION_ERROR', ({ message }: { message: string }) => {
      setMessage(`Error: ${message}`)
      setSelectionMode('none')
      setReachableHexes(new Set())
      setAttackableHexes(new Set())
    })

    socket.on('OPPONENT_DISCONNECTED', ({ message }: { message: string }) => setMessage(message))
    socket.on('OPPONENT_RECONNECTED', ({ message }: { message: string }) => setMessage(message))
    socket.on('OPPONENT_ABANDONED', ({ message }: { message: string }) => {
      setMessage(message)
      sessionStorage.removeItem('reconnectData')
    })

    socket.on('RECONNECT_SUCCESS', ({ playerId, roomId: rId, roomStatus, gameState: gs, squadSubmitted: submitted, squadSize: size, replayId: rid }: {
      playerId: 'player1' | 'player2'; roomId: string; roomStatus: string
      gameState?: GameState; squadSubmitted: boolean; squadSize?: number; replayId?: string | null
    }) => {
      setReplayId(rid ?? null)
      if (size) setSquadSize(size)
      setMyPlayerId(playerId)
      setRoomId(rId)
      if (roomStatus === 'waiting') {
        setScreen('waiting')
      } else if (roomStatus === 'squad_selection') {
        setSquadSubmitted(submitted)
        if (!submitted) { setSelectedSquad([]); setSelectedDeck([]); setSquadStep('units') }
        setScreen('squad_selection')
      } else if (roomStatus === 'playing' && gs) {
        setGameState(gs)
        setScreen(gs.phase === 'setup' ? 'setup' : 'playing')
        setMessage('Reconectado a la partida')
      } else if (roomStatus === 'finished' && gs) {
        setGameState(gs)
        setScreen('playing')
        setMessage('Partida finalizada')
        sessionStorage.removeItem('reconnectData')
      }
    })

    socket.on('RECONNECT_FAILED', ({ message }: { message: string }) => {
      sessionStorage.removeItem('reconnectData')
      mesaResume.clear()
      setMessage(message)
    })

    socket.on('PHASE_TRANSITION', ({ gameState: newState, message: msg }: { gameState: GameState; message: string }) => {
      setGameState(newState)
      setMessage(msg)
      clearSelection()
    })

    return () => {
      socket.off('connect'); socket.off('disconnect'); socket.off('connect_error')
      socket.off('ROOM_CREATED'); socket.off('JOIN_ERROR'); socket.off('MATCH_SEARCHING')
      socket.off('MATCH_CANCELLED'); socket.off('SQUAD_SELECTION_STARTED'); socket.off('SQUAD_ACCEPTED'); socket.off('MESA_RIVAL_ACCEPTED'); socket.off('MESA_FINISHED'); socket.off('GAME_STARTED')
      socket.off('CHAT_MESSAGE')
      socket.off('GAME_STATE_UPDATE'); socket.off('GAME_OVER'); socket.off('ACTION_ERROR')
      socket.off('OPPONENT_DISCONNECTED'); socket.off('OPPONENT_RECONNECTED'); socket.off('OPPONENT_ABANDONED')
      socket.off('RECONNECT_SUCCESS'); socket.off('RECONNECT_FAILED'); socket.off('PHASE_TRANSITION')
      socket.off('SPECTATE_ERROR'); socket.off('SPECTATE_STARTED'); socket.off('SPECTATE_ENDED'); socket.off('SPECTATORS')
      socket.off('REMATCH_REQUESTED'); socket.off('REMATCH_UNAVAILABLE')
    }
  }, [clearSelection, addToast])

  // ─── REPETICIONES ─────────────────────────────────────────────────────────
  // El servidor reconstruye la partida; aquí se pide cada paso al moverse por ella.
  const seekReplay = useCallback((id: string, index: number) => {
    const req = ++replayReq.current
    setReplay(r => r && r.id === id ? { ...r, index: Math.max(0, Math.min(r.total - 1, index)) } : r)
    setReplayLoading(true)
    socket.emit('REPLAY_FRAME', { id, index }, (frame: GameState | null) => {
      if (req !== replayReq.current) return   // ya se pidió otro paso
      setReplayLoading(false)
      if (frame) setGameState(frame)
    })
  }, [])

  const openReplay = useCallback((id: string) => {
    setReplayLoading(true)
    socket.emit('REPLAY_OPEN', { id }, (r: { summary: ReplaySummary; frames: number } | null) => {
      setReplayLoading(false)
      if (!r) { addToast('No se encontró la repetición', C.danger, 4000); return }
      sessionStorage.removeItem('reconnectData')
      if (spectatingRef.current) socket.emit('STOP_SPECTATING')
      setSpectating(false)
      setMyPlayerId(null)
      setPanelUnitId(null)
      clearSelection()
      setReplay({ id, summary: r.summary, total: r.frames, index: 0 })
      setReplayPlaying(false)
      setMessage('')
      setScreen('playing')
      seekReplay(id, 0)
    })
  }, [addToast, clearSelection, seekReplay])

  const exitReplay = () => {
    setReplay(null)
    setReplayPlaying(false)
    setGameState(null)
    setScreen('lobby')
  }

  // Reproducción automática
  useEffect(() => {
    if (!replay || !replayPlaying || replayLoading) return
    if (replay.index >= replay.total - 1) { const t = setTimeout(() => setReplayPlaying(false), 0); return () => clearTimeout(t) }
    const t = setTimeout(() => seekReplay(replay.id, replay.index + 1), 1100 / replaySpeed)
    return () => clearTimeout(t)
  }, [replay, replayPlaying, replayLoading, replaySpeed, seekReplay])

  // Enlaces compartidos (?sala=, ?ver=, ?repeticion=): se usan al llegar al lobby
  useEffect(() => {
    const link = pendingLink.current
    if (!link || !connected || screen !== 'lobby') return
    pendingLink.current = null
    clearLink()
    if (link.kind === 'sala') socket.emit('JOIN_ROOM', { roomId: link.id, playerName: playerName.trim() })
    else if (link.kind === 'ver') socket.emit('SPECTATE', { roomId: link.id })
    else openReplay(link.id)
  }, [connected, screen, playerName, openReplay])

  const leaveSpectating = () => {
    socket.emit('STOP_SPECTATING')
    setSpectating(false)
    setGameState(null)
    setScreen('lobby')
  }

  // ─── HELPERS ──────────────────────────────────────────────────────────────
  // Los resaltados usan las mismas consultas que valida el servidor (game/queries.ts)
  const calcReachable = useCallback((unitId: string, state: GameState, kind: 'advance' | 'dash' | 'move' = 'advance', base?: number) =>
    new Set(reachableFor(state, unitId, { kind, base }).keys()), [])

  const calcAttackable = useCallback((unitId: string, state: GameState, weaponIndex: number = 0) =>
    new Set(calcAttackableHexes(state, unitId, weaponIndex)), [])

  const calcCanRescue = useCallback((unitId: string, state: GameState, playerId: 'player1' | 'player2') => {
    const unit = state.units[unitId]
    if (!unit?.position) return false
    for (const hex of Object.values(state.board)) {
      if (!hex.garrisonToken || hex.garrisonToken.owner !== playerId) continue
      if (gridDistance(unit.position, hex.coord) <= 1) return true
    }
    return false
  }, [])

  // ─── PLANTILLAS DE ÁREA ────────────────────────────────────────────────────
  // Armas "SP": el jugador orienta la cuña o centra la flor y confirma con un clic.
  const areaWeapon: Weapon | null = useMemo(() => {
    if (!gameState || !selectedUnitId || !myPlayerId) return null
    const w = selectionMode === 'attacking' ? gameState.units[selectedUnitId]?.weapons[selectedWeaponIndex ?? 0]
      : selectionMode === 'playing_card' && pendingCardId ? gameState.players[myPlayerId].tactics.hand.find(c => c.id === pendingCardId)?.weapon
        : undefined
    return w?.area ? w : null
  }, [gameState, selectedUnitId, myPlayerId, selectionMode, selectedWeaponIndex, pendingCardId])
  const currentAim = useMemo(() => !areaWeapon || !gameState || !selectedUnitId ? null
    : aimLock ?? (hoverKey ? aimToward(gameState, selectedUnitId, areaWeapon, hoverKey) : null),
  [areaWeapon, aimLock, hoverKey, gameState, selectedUnitId])
  const aimInfo = useMemo(() => currentAim && areaWeapon && gameState && selectedUnitId
    ? aimTargets(gameState, selectedUnitId, areaWeapon, currentAim, hoverKey) : null,
  [currentAim, areaWeapon, gameState, selectedUnitId, hoverKey])

  // Declara el ataque de área con la plantilla actual, o la coloca si el hex queda fuera
  const areaClick = useCallback((key: string) => {
    if (!areaWeapon || !gameState || !selectedUnitId || !myPlayerId) return
    // En móvil (sin ratón) el primer toque coloca la plantilla y el segundo ataca
    if (currentAim && (!isMobile || aimLock) && aimInfo?.primary && aimInfo.hexes.includes(key)) {
      const k = aimInfo.primary
      const unitTarget = gameState.board[k]?.occupiedBy
      const rws = rwsAt(gameState, k)
      const garrison = gameState.board[k]?.garrisonToken
      const targetId = unitTarget ?? (rws && rws.owner !== myPlayerId ? rws.id : garrison?.id)
      if (!targetId) return
      const weaponIndex = selectedWeaponIndex ?? 0
      if (selectionMode !== 'playing_card' && unitTarget) {
        const attackerId = selectedUnitId
        clearSelection()
        emitAttack({ type: 'ATTACK', unitId: attackerId, weaponIndex, targetId, aim: currentAim ?? undefined })
        return
      }
      const action = selectionMode === 'playing_card'
        ? { type: 'PLAY_CARD', unitId: selectedUnitId, cardId: pendingCardId, targetId, aim: currentAim }
        : rws && rws.owner !== myPlayerId ? { type: 'ATTACK_RWS', unitId: selectedUnitId, weaponIndex, rwsId: rws.id }
          : { type: 'ATTACK_GARRISON', unitId: selectedUnitId, weaponIndex, garrisonId: garrison!.id }
      socket.emit('GAME_ACTION', { action })
      clearSelection()
      return
    }
    const next = aimToward(gameState, selectedUnitId, areaWeapon, key)
    setAimLock(next)
    if (next) setMessage('Plantilla colocada: toca dentro de ella para atacar')
  }, [areaWeapon, gameState, selectedUnitId, myPlayerId, currentAim, aimInfo, selectedWeaponIndex, selectionMode, pendingCardId, clearSelection, isMobile, aimLock, emitAttack])

  // Previsión del ataque (también con la plantilla colocada)
  const previewSig = areaWeapon ? (aimInfo?.primary ? `area:${aimKey(currentAim)}:${aimInfo.primary}` : null) : hoverKey
  useEffect(() => {
    const unitId = gameState?.activeUnitId
    const attacking = selectionMode === 'attacking' || (selectionMode === 'playing_card' && !!pendingCardId)
    if (!previewSig || !unitId || !attacking) return
    const targetKey = areaWeapon ? aimInfo?.primary : hoverKey
    if (!targetKey || (!areaWeapon && !attackableHexes.has(targetKey))) return
    const aim = areaWeapon ? currentAim ?? undefined : undefined
    const req = selectionMode === 'attacking'
      ? { unitId, weaponIndex: selectedWeaponIndex ?? 0, targetKey, aim }
      : { unitId, cardId: pendingCardId, targetKey, aim }
    let alive = true
    socket.emit('PREVIEW_ATTACK', req, (p: AttackPreview | null) => { if (alive) setPreview(p ? { key: previewSig, data: p } : null) })
    return () => { alive = false }
  }, [previewSig, hoverKey, areaWeapon, aimInfo, currentAim, selectionMode, selectedWeaponIndex, pendingCardId, attackableHexes, gameState?.activeUnitId])

  // ─── ACCIONES ─────────────────────────────────────────────────────────────
  const handleUnitClick = useCallback((unitId: string) => {
    if (!gameState || !myPlayerId) return
    const unit = gameState.units[unitId]
    if (!unit) return
    // Sandbox en modo edición: pulsar una unidad la selecciona (o es el destino de "Mover")
    if (gameState.sandbox && sbxEdit && unit.position) {
      const key = hexKey(unit.position)
      if (sbxMoving) { setMessage('Ese hex ya está ocupado'); return }
      setSbxHex(key)
      setSbxUnit(unitId)
      setPanelUnitId(unitId)
      return
    }

    // Selección por pasos: pulsar una unidad elige su hex
    if (stepPick) {
      if (unit.position && stepPick.step.hexes.has(hexKey(unit.position))) advanceStep(hexKey(unit.position))
      return
    }
    setPanelUnitId(unitId)
    // Iron-Blooded Tenacity (paso 2): pulsar al enemigo lo ataca
    const fu = myFollowUp(gameState, myPlayerId)
    if (fu) {
      const step = followTo?.id === `${fu.unitId}:${gameState.log.length}` ? followTo : null
      if (step && unit.position && followUpAttackHexes(gameState, fu, step.to).has(hexKey(unit.position))) {
        socket.emit('GAME_ACTION', { action: { type: 'FOLLOW_UP', to: step.to, targetId: unit.id } })
        setFollowTo(null)
      }
      return
    }
    // Push / Pull: pulsar la unidad contra la que se quiere chocar
    const forced = gameState.pendingForcedMove
    if (forced && forced.forPlayerId === myPlayerId) {
      const to = unit.position && forced.request.collisions?.find(o => o.q === unit.position!.q && o.r === unit.position!.r)
      if (to) socket.emit('GAME_ACTION', { action: { type: 'CHOOSE_FORCED_MOVE', to } })
      return
    }

    if (selectionMode === 'ally_target' && unit.playerId === myPlayerId && unitId !== selectedUnitId && allyPickRef.current) {
      const pick = allyPickRef.current
      allyPickRef.current = null
      setSelectionMode('none')
      setAttackableHexes(new Set())
      pick(unitId)
      return
    }

    if (areaWeapon && unit.position && (selectionMode === 'attacking' || selectionMode === 'playing_card')) {
      areaClick(hexKey(unit.position))
      return
    }

    if (selectionMode === 'attacking' && selectedUnitId && unit.playerId !== myPlayerId) {
      const action = { type: 'ATTACK' as const, unitId: selectedUnitId, weaponIndex: selectedWeaponIndex ?? 0, targetId: unitId }
      clearSelection()
      emitAttack(action)
      return
    }

    if (selectionMode === 'using_ability' && selectedUnitId && pendingAbilityIndex !== null && unit.playerId !== myPlayerId) {
      socket.emit('GAME_ACTION', { action: { type: 'USE_ABILITY', unitId: selectedUnitId, abilityIndex: pendingAbilityIndex, targetId: unitId } })
      clearSelection()
      return
    }

    if (selectionMode === 'playing_card' && selectedUnitId && pendingCardId !== null && unit.playerId !== myPlayerId) {
      const playing = myPlayerId ? gameState.players[myPlayerId].tactics.hand.find(c => c.id === pendingCardId) : null
      const types = [...new Set(unit.upgrades.map(u => u.type))]
      if (playing?.effectData?.type === 'steal_upgrade' && types.length > 1) {
        const cardId = pendingCardId, from = selectedUnitId
        setChoice({ kind: 'single', title: `${playing.name}: ¿qué Upgrade te llevas?`,
          options: UPGRADE_OPTIONS.filter(o => types.includes(o.value as typeof types[number])),
          onPick: v => { setChoice(null); socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId: from, cardId, targetId: unitId, choice: v } }); clearSelection() } })
        return
      }
      socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId: selectedUnitId, cardId: pendingCardId, targetId: unitId } })
      setPendingCardId(null)
      setSelectionMode('none')
      setAttackableHexes(new Set())
      setReachableHexes(new Set())
      return
    }

    if (unit.playerId !== myPlayerId) { setMessage('Esa unidad no es tuya'); return }
    if (gameState.activePlayerId !== myPlayerId) { setMessage('No es tu turno'); return }
    if (unitId !== gameState.activeUnitId) { setMessage('Esta unidad no puede actuar ahora'); return }

    setSelectedUnitId(unitId)
    setSelectionMode('none')
    setReachableHexes(gameState.activation?.advanced ? new Set() : calcReachable(unitId, gameState))
    setAttackableHexes(new Set())
    setSelectedWeaponIndex(null)
    setMessage(`${unit.name} seleccionado`)
  }, [gameState, myPlayerId, selectionMode, selectedUnitId, selectedWeaponIndex, pendingAbilityIndex, pendingCardId, calcReachable, clearSelection, followTo, areaWeapon, areaClick, sbxEdit, sbxMoving, stepPick, advanceStep, emitAttack])

  const handleHexClick = useCallback((key: string) => {
    // Sandbox en modo edición: seleccionar el hex o colocar lo que se está moviendo
    if (gameState?.sandbox && sbxEdit) {
      if (sbxMoving) {
        sandboxEdit(sbxMoving.kind === 'unit'
          ? { op: 'move_unit', unitId: sbxMoving.id, to: keyToHex(key) }
          : { op: 'move_rws', rwsId: sbxMoving.id, to: keyToHex(key) })
        setSbxMoving(null)
      }
      setSbxHex(key)
      const occ = gameState.board[key]?.occupiedBy
      if (occ) { setSbxUnit(occ); setPanelUnitId(occ) }
      return
    }
    // Iron-Blooded Tenacity: primero el hex al que moverse, luego el enemigo
    const fu = gameState ? myFollowUp(gameState, myPlayerId) : null
    if (fu && gameState) {
      const id = `${fu.unitId}:${gameState.log.length}`
      const step = followTo?.id === id ? followTo : null
      if (!step) {
        if (!followUpMoveHexes(gameState, fu).has(key)) return
        // Sin arma (crítico "This unit Moves 2"): solo hay que elegir el hex
        if (!fu.weaponName) socket.emit('GAME_ACTION', { action: { type: 'FOLLOW_UP', to: keyToHex(key), targetId: null } })
        else setFollowTo({ id, to: keyToHex(key) })
      } else if (followUpAttackHexes(gameState, fu, step.to).has(key)) {
        const target = gameState.board[key]?.occupiedBy
        socket.emit('GAME_ACTION', { action: { type: 'FOLLOW_UP', to: step.to, targetId: target } })
        setFollowTo(null)
      }
      return
    }
    // Push / Pull a elegir: el servidor espera el siguiente hex de quien empuja
    const forced = gameState?.pendingForcedMove
    if (forced && forced.forPlayerId === myPlayerId) {
      const to = [...forced.request.options, ...(forced.request.collisions ?? [])].find(o => `${o.q},${o.r}` === key)
      if (to) socket.emit('GAME_ACTION', { action: { type: 'CHOOSE_FORCED_MOVE', to } })
      return
    }
    if (stepPick) {
      if (stepPick.step.hexes.has(key)) advanceStep(key)
      return
    }
    if (!gameState || !selectedUnitId) return

    if (areaWeapon && (selectionMode === 'attacking' || selectionMode === 'playing_card')) {
      areaClick(key)
      return
    }

    if (selectionMode === 'attacking' && attackableHexes.has(key)) {
      const rws = rwsAt(gameState, key)
      if (rws && rws.owner !== myPlayerId && !gameState.board[key]?.occupiedBy) {
        socket.emit('GAME_ACTION', { action: { type: 'ATTACK_RWS', unitId: selectedUnitId, weaponIndex: selectedWeaponIndex ?? 0, rwsId: rws.id } })
        clearSelection()
        return
      }
      const hex = gameState.board[key]
      if (hex?.garrisonToken && hex.garrisonToken.owner !== myPlayerId) {
        socket.emit('GAME_ACTION', { action: { type: 'ATTACK_GARRISON', unitId: selectedUnitId, weaponIndex: selectedWeaponIndex ?? 0, garrisonId: hex.garrisonToken.id } })
        clearSelection()
        return
      }
    }

    if (selectionMode === 'playing_card' && pendingCardId && attackableHexes.has(key)) {
      const rws = rwsAt(gameState, key)
      if (rws && rws.owner !== myPlayerId && !gameState.board[key]?.occupiedBy) {
        socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId: selectedUnitId, cardId: pendingCardId, targetId: rws.id } })
        clearSelection()
        return
      }
      const hex = gameState.board[key]
      if (hex?.garrisonToken && hex.garrisonToken.owner !== myPlayerId) {
        socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId: selectedUnitId, cardId: pendingCardId, targetId: hex.garrisonToken.id } })
        clearSelection()
        return
      }
    }

    if (!reachableHexes.has(key)) return
    const [q, r] = key.split(',').map(Number)

    if (selectionMode === 'bit_assault' && bitAssault) {
      const picks = [...bitAssault.picks, `${bitAssault.queue[0]}=${key}`]
      const queue = bitAssault.queue.slice(1)
      if (queue.length === 0) {
        const { unitId, cardId } = bitAssault
        const send = (extra: string[]) => {
          socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId, cardId, choices: [...picks, ...extra] } })
          setBitAssault(null)
          clearSelection()
        }
        // Unidades enemigas adyacentes al nuevo hex de cada RWS: si alguna tiene varias, elige el jugador
        const rows = picks.map(p => p.split('=')).map(([rid, k]) => ({
          rid, opts: getNeighbors(keyToHex(k)).map(n => targetAt(gameState, hexKey(n), myPlayerId!)).filter(t => t?.kind === 'unit')
            .map(t => ({ value: t!.id, label: gameState.units[t!.id].name })),
        })).filter(r => r.opts.length > 0)
        if (!rows.some(r => r.opts.length > 1)) { send([]); return }
        setChoice({ kind: 'rows', title: 'Bit Assault: ¿a quién daña cada RWS?', options: [],
          rows: rows.map(r => ({ id: r.rid, label: gameState.rws[r.rid].name, options: r.opts })),
          onConfirm: vals => { setChoice(null); send(rows.map((r, i) => `${r.rid}>${vals[i]}`)) } })
        return
      }
      const next = new Set(reachableHexes)
      next.delete(key)
      setReachableHexes(next)
      setBitAssault({ ...bitAssault, queue, picks })
      setMessage(`Bit Assault — elige un hex vacío para ${gameState.rws[queue[0]].name}`)
      return
    }

    if (selectionMode === 'card_hex' && pendingCardId) {
      socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId: selectedUnitId, cardId: pendingCardId, targetHex: { q, r } } })
      clearSelection()
      return
    }

    if (selectionMode === 'ability_hex' && pendingAbilityIndex !== null) {
      const ability = gameState.units[selectedUnitId]?.abilities[pendingAbilityIndex]
      const near = getNeighbors({ q, r }).map(n => targetAt(gameState, hexKey(n), myPlayerId!)).filter(t => t?.kind === 'unit')
      if (ability?.abilityData?.type === 'deploy_rws' && ability.abilityData.rws === 'isvara' && near.length > 1) {
        const unitId = selectedUnitId, abilityIndex = pendingAbilityIndex
        setChoice({ kind: 'single', title: `${ability.name}: ¿a quién daña al desplegarse?`,
          options: near.map(t => ({ value: t!.id, label: gameState.units[t!.id].name })),
          onPick: v => { setChoice(null); socket.emit('GAME_ACTION', { action: { type: 'USE_ABILITY', unitId, abilityIndex, targetHex: { q, r }, targetId: v } }); clearSelection() } })
        return
      }
      socket.emit('GAME_ACTION', { action: { type: 'USE_ABILITY', unitId: selectedUnitId, abilityIndex: pendingAbilityIndex, targetHex: { q, r } } })
      clearSelection()
      return
    }
    if (selectionMode === 'moving') {
      socket.emit('GAME_ACTION', { action: { type: 'ADVANCE', unitId: selectedUnitId, to: { q, r } } })
      setReachableHexes(new Set())
      setSelectionMode('none')
    }
    if (selectionMode === 'dashing') {
      socket.emit('GAME_ACTION', { action: { type: 'DASH', unitId: selectedUnitId, to: { q, r } } })
      setReachableHexes(new Set())
      setSelectionMode('none')
    }
  }, [gameState, selectedUnitId, selectionMode, reachableHexes, attackableHexes, myPlayerId, selectedWeaponIndex, pendingAbilityIndex, pendingCardId, bitAssault, clearSelection, followTo, areaWeapon, areaClick, sbxEdit, sbxMoving, sandboxEdit, stepPick, advanceStep])

  const handleAttackMode = useCallback((weaponIndex: number, attackerId?: string) => {
    const uid = attackerId ?? selectedUnitId
    if (!gameState || !uid) return
    if (attackerId) setSelectedUnitId(attackerId)
    const attackable = calcAttackable(uid, gameState, weaponIndex)
    if (attackable.size === 0) {
      // Decir el motivo de cada enemigo cercano (alcance, línea de visión, Engagement…)
      const w = gameState.units[uid]?.weapons[weaponIndex]
      const why = w ? attackBlockers(gameState, uid, w) : []
      const text = why.length ? `${w?.name}: no puedes atacar a nadie — ${why.join(' · ')}` : 'No hay enemigos en el tablero'
      setMessage(text)
      addToast(text, C.warn, 7000)
      return
    }
    setSelectedWeaponIndex(weaponIndex)
    setSelectionMode('attacking')
    setAttackableHexes(attackable)
    setReachableHexes(new Set())
    setAimLock(null)
    const weapon = gameState.units[uid]?.weapons[weaponIndex]
    const engaged = engagementNote(gameState, uid)
    setMessage((weapon?.area
      ? `${weapon.name} — ${weapon.area !== 'flower' ? 'orienta la plantilla con el ratón (o gírala)' : 'centra la plantilla en un hex a alcance'} y haz clic para atacar`
      : `${weapon?.name} — Selecciona un enemigo (rango ${weapon?.range})`) + (engaged ? ` · ${engaged}` : ''))
  }, [gameState, selectedUnitId, calcAttackable, addToast])

  const handleUseAbility = useCallback((abilityIndex: number) => {
    if (!gameState || !selectedUnitId || !myPlayerId) return
    const unit = gameState.units[selectedUnitId]
    if (!unit) return
    const ability = unit.abilities[abilityIndex]
    if (!ability) return

    const data = ability.abilityData
    // Habilidades que necesitan elegir un enemigo
    if (data && (data.type === 'status_enemy' || data.type === 'push_and_damage' || data.type === 'fracture_enemy')) {
      const range = data.type === 'push_and_damage' || data.adjacentOnly ? 1 : (data.range ?? 1)
      const enemyHexes = new Set(
        Object.values(gameState.units)
          .filter(u => u.playerId !== myPlayerId && u.position && unit.position && gridDistance(unit.position, u.position) <= range)
          .map(u => hexKey(u.position!))
      )
      if (enemyHexes.size === 0) { setMessage(`${ability.name}: no hay enemigos a alcance ${range}`); return }
      setPendingAbilityIndex(abilityIndex)
      setSelectionMode('using_ability')
      setAttackableHexes(enemyHexes)
      setReachableHexes(new Set())
      setMessage(`${ability.name} — elige un enemigo`)
      return
    }
    const emitAbility = (extra: object) => {
      socket.emit('GAME_ACTION', { action: { type: 'USE_ABILITY', unitId: selectedUnitId, abilityIndex, ...extra } })
      clearSelection()
    }
    const pickAlly = (range: number, filter: (u: Unit) => boolean, then: (allyId: string) => void) => {
      const allies = Object.values(gameState.units).filter(u => u.playerId === myPlayerId && u.id !== selectedUnitId && u.position &&
        unit.position && gridDistance(unit.position, u.position) <= range && filter(u))
      if (allies.length === 0) { setMessage(`${ability.name}: no hay aliados válidos`); return }
      allyPickRef.current = then
      setSelectionMode('ally_target')
      setAttackableHexes(new Set(allies.map(u => hexKey(u.position!))))
      setReachableHexes(new Set())
      setMessage(`${ability.name} — elige un aliado`)
    }
    // White Base Unity: aliado con ≤1 Upgrades + tipo de Upgrade
    if (data?.type === 'upgrade_ally_choice') {
      pickAlly(data.range ?? 3, u => u.upgrades.length <= (data.amount ?? 1), allyId =>
        setChoice({ kind: 'single', title: `${ability.name}: Upgrade para ${gameState.units[allyId].name}`, options: UPGRADE_OPTIONS,
          onPick: v => { setChoice(null); emitAbility({ targetId: allyId, choice: v }) } }))
      return
    }
    // Material Transfer: aliado + reparto de Upgrades
    if (data?.type === 'redistribute_upgrades') {
      pickAlly(data.range ?? 3, () => true, allyId => {
        const ally = gameState.units[allyId]
        const all = [...unit.upgrades.map(u => ({ u, owner: 'self' })), ...ally.upgrades.map(u => ({ u, owner: 'ally' }))]
        if (all.length === 0) { setMessage('Ninguna de las dos unidades tiene Upgrades'); return }
        setChoice({ kind: 'rows', title: `${ability.name}: ¿quién se queda cada Upgrade?`,
          rows: all.map((x, i) => ({ id: String(i), label: x.u.type })),
          options: [{ value: 'self', label: unit.name }, { value: 'ally', label: ally.name }],
          initial: all.map(x => x.owner),
          onConfirm: vals => { setChoice(null); emitAbility({ targetId: allyId, choices: vals }) } })
      })
      return
    }
    // Zeon Zealotry: mover hasta 5 ignorando el terreno, acercándose a un enemigo dañado
    if (data?.type === 'move_toward_damaged' && unit.position) {
      const damaged = Object.values(gameState.units).filter(u => u.playerId !== myPlayerId && u.position && u.currentHp < u.maxHp)
      const hexes = new Set([...reachableFor(gameState, selectedUnitId, { kind: 'move', base: data.amount ?? 5, ignoreTerrain: true }).keys()]
        .filter(k => damaged.some(e => gridDistance(keyToHex(k), e.position!) < gridDistance(unit.position!, e.position!))))
      if (hexes.size === 0) { setMessage(`${ability.name}: no hay destinos que acerquen a un enemigo dañado`); return }
      setPendingAbilityIndex(abilityIndex)
      setSelectionMode('ability_hex')
      setReachableHexes(hexes)
      setAttackableHexes(new Set())
      setMessage(`${ability.name} — elige el hex de destino`)
      return
    }
    // Rescue Maneuver: qué Garrison aliada a [Range N]
    if (data?.type === 'rescue_at_range' && unit.position) {
      const gs = Object.values(gameState.board).filter(h => h.garrisonToken?.owner === myPlayerId && withinRange(gameState, myPlayerId!, unit.position!, h.coord, data.range ?? 3))
      if (gs.length === 0) { setMessage(`${ability.name}: no hay Garrisons aliadas a alcance`); return }
      if (gs.length === 1) { emitAbility({ targetId: gs[0].garrisonToken!.id }); return }
      setChoice({ kind: 'single', title: `${ability.name}: ¿qué Garrison rescatas?`,
        options: gs.map(h => ({ value: h.garrisonToken!.id, label: `Garrison en ${h.coord.q},${h.coord.r}` })),
        onPick: v => { setChoice(null); emitAbility({ targetId: v }) } })
      return
    }
    // Desplegar o recolocar una RWS: elegir un hex vacío a alcance
    if (data?.type === 'deploy_rws') {
      const hexes = new Set(rwsDeployHexes(gameState, selectedUnitId, data.range ?? 3))
      if (hexes.size === 0) { setMessage(`${ability.name}: no hay hexes vacíos a alcance`); return }
      setPendingAbilityIndex(abilityIndex)
      setSelectionMode('ability_hex')
      setReachableHexes(hexes)
      setAttackableHexes(new Set())
      setMessage(`${ability.name} — elige un hex vacío`)
      return
    }
    // ── Deluxe Set 01 ──
    const allyHexes = (filter: (u: Unit) => boolean) => new Set(Object.values(gameState.units)
      .filter(u => u.playerId === myPlayerId && u.id !== unit.id && u.position && filter(u)).map(u => hexKey(u.position!)))
    const enemyHexesNear = (from: { q: number; r: number }, range: number) => new Set(Object.values(gameState.units)
      .filter(u => u.playerId !== myPlayerId && u.position && withinRange(gameState, myPlayerId, from, u.position, range)).map(u => hexKey(u.position!)))
    const occ = (k: string) => gameState.board[k].occupiedBy!
    const here = unit.position ? hexKey(unit.position) : ''
    if (data?.type === 'move_ally' && unit.position) {
      // Federation Icon: otro aliado (Earth Federation) a 4 hexes o menos Moves 2
      startSteps(p => p.length === 0
        ? { prompt: `${ability.name} — elige el aliado que se mueve`, tone: 'target', hexes: allyHexes(u => (!data.trait || u.traits.includes(data.trait)) && gridDistance(unit.position!, u.position!) <= (data.range ?? 4)) }
        : p.length === 1 ? { prompt: `${ability.name} — elige el hex de destino`, hexes: new Set(reachableFor(gameState, occ(p[0]), { kind: 'move', base: data.amount ?? 2 }).keys()) } : null,
      p => emitAbility({ targetId: occ(p[0]), targetHex: keyToHex(p[1]) }))
      return
    }
    if ((data?.type === 'repair_ally' || data?.type === 'repair_ally_per_rescue' || data?.type === 'ally_deals_damage') && unit.position) {
      // Battlefield Assistance / Emergency Repairs / Call to Arms: otro aliado y, en Call to Arms, un enemigo a [Range 2] de él
      const range = data.range ?? 3
      const near = (u: Unit) => data.type === 'repair_ally_per_rescue' ? withinRange(gameState, myPlayerId, unit.position!, u.position!, range) : gridDistance(unit.position!, u.position!) <= range
      startSteps(p => p.length === 0 ? { prompt: `${ability.name} — elige el aliado`, tone: 'target', hexes: allyHexes(near) }
        : p.length === 1 && data.type === 'ally_deals_damage' ? { prompt: `${ability.name} — elige el enemigo a [Range 2] de ese aliado`, tone: 'target', hexes: enemyHexesNear(keyToHex(p[0]), 2) } : null,
      p => emitAbility({ targetId: occ(p[0]), ...(p[1] ? { choice: occ(p[1]) } : {}) }))
      return
    }
    if (data?.type === 'move_then_push' && unit.position) {
      // Push Through: Move 1 (su propio hex = no moverse) y Push 2 a un enemigo adyacente
      startSteps(p => p.length === 0
        ? { prompt: `${ability.name} — elige adónde se mueve (su hex para no moverse)`, hexes: new Set([here, ...reachableFor(gameState, unit.id, { kind: 'move', base: data.amount ?? 1 }).keys()]) }
        : p.length === 1 ? { prompt: `${ability.name} — elige el enemigo adyacente`, tone: 'target', hexes: new Set(getNeighbors(keyToHex(p[0])).map(hexKey).filter(k => { const o = gameState.board[k]?.occupiedBy; return o && gameState.units[o].playerId !== myPlayerId })) } : null,
      p => emitAbility({ ...(p[0] !== here ? { targetHex: keyToHex(p[0]) } : {}), targetId: occ(p[1]) }))
      return
    }
    if (data?.type === 'deploy_mines' && unit.position) {
      // Mine Cluster: hasta 2 Space Mines en hexes vacíos a [Range 3]
      const max = Math.min(data.amount ?? 2, unit.supply?.space_mine ?? 0)
      if (max === 0) { setMessage(`${ability.name}: no le quedan Space Mines`); return }
      const cands = Object.keys(gameState.board).filter(k => emptyForToken(gameState, k) && withinRange(gameState, myPlayerId, unit.position!, gameState.board[k].coord, data.range ?? 3))
      startSteps(p => p.length < max && !p.includes('')
        ? { prompt: `${ability.name} — elige un hex vacío (${p.length + 1} de ${max})`, hexes: new Set(cands.filter(k => !p.includes(k))), optional: p.length > 0 } : null,
      p => emitAbility({ choices: p.filter(Boolean) }))
      return
    }
    if (data?.type === 'mine_thrusters' && unit.position) {
      // Mine Pack Thrusters: Move 1 (su hex = no moverse); recoge las Space Mines que tenga al lado
      startSteps(p => p.length === 0
        ? { prompt: `${ability.name} — elige adónde se mueve (su hex para no moverse)`, hexes: new Set([here, ...reachableFor(gameState, unit.id, { kind: 'move', base: data.amount ?? 1 }).keys()]) } : null,
      p => emitAbility(p[0] !== here ? { targetHex: keyToHex(p[0]) } : {}))
      return
    }
    // Habilidades "Move N": elegir el hex de destino
    if (data && (data.type === 'move' || data.type === 'self_damage_move')) {
      const amount = data.type === 'move' ? (data.amount ?? 2) : (data.range ?? 2)
      const hexes = calcReachable(selectedUnitId, gameState, 'move', amount)
      if (hexes.size === 0) { setMessage(`${ability.name}: no hay hexes alcanzables`); return }
      setPendingAbilityIndex(abilityIndex)
      setSelectionMode('ability_hex')
      setReachableHexes(hexes)
      setAttackableHexes(new Set())
      setMessage(`${ability.name} — elige el hex de destino`)
      return
    }

    socket.emit('GAME_ACTION', { action: { type: 'USE_ABILITY', unitId: selectedUnitId, abilityIndex } })
    setMessage(`${ability.name} usada`)
  }, [gameState, selectedUnitId, myPlayerId, calcReachable, clearSelection, startSteps])

  const handlePlayCard = useCallback((cardId: string) => {
    if (!gameState || !myPlayerId) return

    if (gameState.pendingResponse?.forPlayerId === myPlayerId) {
      socket.emit('GAME_ACTION', { action: { type: 'PLAY_RESPONSE', cardId } })
      setMessage('Carta RSP jugada')
      return
    }

    const unitId = selectedUnitId ?? gameState.activeUnitId
    if (!unitId) return
    const unit = gameState.units[unitId]
    if (!unit || unit.playerId !== myPlayerId) { setMessage('No tienes una unidad activa'); return }

    const card = gameState.players[myPlayerId].tactics.hand.find(c => c.id === cardId)
    if (!card) return
    if (gameState.activation?.cardPlayed) { setMessage('Ya jugaste una carta en esta activación'); return }
    if (card.signature && card.signature !== unit.signature) { setMessage(`Solo "${card.signature}" puede jugar esta carta`); return }

    const startTargeting = (hexes: Set<string>, mode: SelectionMode, what: string) => {
      if (hexes.size === 0) { setMessage(`${card.name}: no hay ${what} válidos`); return }
      setSelectedUnitId(unitId)
      setPendingCardId(cardId)
      setSelectionMode(mode)
      setAttackableHexes(mode === 'card_hex' ? new Set() : hexes)
      setReachableHexes(mode === 'card_hex' ? hexes : new Set())
      setMessage(`${card.name} — elige ${what}`)
    }

    const emitCard = (extra: object) => {
      socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId, cardId, ...extra } })
      clearSelection()
    }
    if (card.effectData?.type === 'gain_upgrade_choice') {
      setChoice({ kind: 'single', title: `${card.name}: elige la Upgrade`, options: UPGRADE_OPTIONS,
        onPick: v => { setChoice(null); emitCard({ choice: v }) } })
      return
    }
    if (card.effectData?.type === 'special_ops') {
      const lb = Object.values(gameState.units).filter(u => u.playerId === myPlayerId && u.position && u.traits.includes('Londo Bell'))
      if (lb.length === 0) { setMessage('No tienes unidades Londo Bell en el tablero'); return }
      setChoice({ kind: 'rows', title: `${card.name}: una Upgrade distinta para cada unidad`,
        rows: lb.map(u => ({ id: u.id, label: u.name })),
        options: [{ value: '', label: 'Nada' }, ...UPGRADE_OPTIONS],
        initial: lb.map((_, i) => UPGRADE_OPTIONS[i]?.value ?? ''),
        onConfirm: vals => { setChoice(null); emitCard({ choices: lb.map((u, i) => `${u.id}=${vals[i]}`).filter((_, i) => vals[i]) }) } })
      return
    }
    if (card.effectData?.type === 'rws_damage') {
      const rows = alliedRws(gameState, myPlayerId).map(r => ({
        r, opts: getNeighbors(r.position!).map(n => targetAt(gameState, hexKey(n), myPlayerId)).filter(t => t !== null)
          .map(t => ({ value: t!.key, label: t!.kind === 'unit' ? gameState.units[t!.id].name : t!.kind === 'rws' ? gameState.rws[t!.id].name : `Garrison (${t!.key})` })),
      })).filter(x => x.opts.length > 0)
      if (rows.length === 0) { setMessage(`${card.name}: ninguna RWS tiene enemigos adyacentes`); return }
      if (!rows.some(x => x.opts.length > 1)) { emitCard({ choices: rows.map(x => `${x.r.id}=${x.opts[0].value}`) }); return }
      setChoice({ kind: 'rows', title: `${card.name}: ¿a quién daña cada RWS?`, options: [],
        rows: rows.map(x => ({ id: x.r.id, label: x.r.name, options: x.opts })),
        onConfirm: vals => { setChoice(null); emitCard({ choices: rows.map((x, i) => `${x.r.id}=${vals[i]}`) }) } })
      return
    }
    if (card.effectData?.type === 'bit_assault') {
      const onBoard = Object.values(gameState.rws).filter(r => r.position)
      if (onBoard.length === 0) { setMessage('No hay RWS en el tablero'); return }
      // Destinos: hexes vacíos contando como libres los que ocupan ahora las RWS
      const empty = new Set(Object.keys(gameState.board).filter(k => isEmptyHex(gameState, k) || onBoard.some(r => hexKey(r.position!) === k)))
      setSelectedUnitId(unitId)
      setPendingCardId(cardId)
      setBitAssault({ unitId, cardId, queue: onBoard.map(r => r.id), picks: [] })
      setSelectionMode('bit_assault')
      setReachableHexes(empty)
      setAttackableHexes(new Set())
      setMessage(`Bit Assault — elige un hex vacío para ${onBoard[0].name}`)
      return
    }

    // Carta Attack: objetivos según el arma de la carta
    if (card.type === 'attack') {
      if (!card.weapon) { setMessage(`"${card.name}" no está implementada aún`); return }
      if (gameState.hasUsedPrimaryAction) { setMessage('Las cartas Attack sustituyen al ataque primario, que ya usaste'); return }
      setAimLock(null)
      startTargeting(new Set(attackableHexesWith(gameState, unitId, card.weapon)), 'playing_card', card.weapon.area ? 'la colocación de la plantilla' : 'un objetivo')
      return
    }
    const e = card.effectData
    if (!e) { setMessage(`"${card.name}" no está implementada aún`); return }

    // ── Deluxe Set 01: elecciones por pasos ──
    const occ = (k: string) => gameState.board[k].occupiedBy!
    const mine = (u: Unit) => u.playerId === myPlayerId && !!u.position
    const enemyKeysNear = (from: { q: number; r: number }, range: number, units = false) => Object.keys(gameState.board).filter(k => {
      const t = targetAt(gameState, k, myPlayerId)
      return t && (!units || t.kind === 'unit') && t.kind !== 'rws' && withinRange(gameState, myPlayerId, from, gameState.board[k].coord, range)
    })
    if (e.type === 'faction_move' || e.type === 'faction_damage') {
      // Federation Advance (cada unidad EF Moves 1) / Zeonic Devotion (cada unidad Zeon hace 1 de daño a [Range 2])
      const team = Object.values(gameState.units).filter(u => mine(u) && (!e.trait || u.traits.includes(e.trait)))
      if (team.length === 0) { setMessage(`${card.name}: no tienes unidades ${e.trait} en el tablero`); return }
      setSelectedUnitId(unitId)
      startSteps(p => {
        const u = team[p.length]
        if (!u) return null
        return e.type === 'faction_move'
          ? { prompt: `${card.name} — ¿adónde se mueve ${u.name}?`, optional: true, hexes: new Set(reachableFor(gameState, u.id, { kind: 'move', base: e.amount ?? 1, ignoreEngagement: true, ignoreTerrain: true }).keys()) }
          : { prompt: `${card.name} — ¿a quién dispara ${u.name}?`, optional: true, tone: 'target', hexes: new Set(enemyKeysNear(u.position!, e.range ?? 2)) }
      }, p => emitCard({ choices: team.map((u, i) => p[i] ? `${u.id}${e.type === 'faction_move' ? '=' : '>'}${p[i]}` : '').filter(Boolean) }))
      return
    }
    if (e.type === 'garrison_move_rescue' || e.type === 'garrison_move_damage') {
      // White Base Support / Guerrilla Tactics: una Garrison aliada Moves 2 (y rescate o 2 de daño)
      const garrisons = Object.keys(gameState.board).filter(k => gameState.board[k].garrisonToken?.owner === myPlayerId)
      const free = (k: string) => { const h = gameState.board[k]; return !!h && !h.occupiedBy && !h.garrisonToken && h.terrain !== 'impassable' }
      setSelectedUnitId(unitId)
      startSteps(p => p.length === 0 ? { prompt: `${card.name} — elige la Garrison aliada`, hexes: new Set(garrisons) }
        : p.length === 1 ? { prompt: `${card.name} — ¿adónde se mueve? (su hex para no moverla)`, hexes: new Set([p[0], ...Object.keys(gameState.board).filter(k => free(k) && gridDistance(keyToHex(k), keyToHex(p[0])) <= (e.amount ?? 2))]) }
          : p.length === 2 && e.type === 'garrison_move_damage' ? { prompt: `${card.name} — elige el enemigo adyacente`, tone: 'target', hexes: new Set(getNeighbors(keyToHex(p[1])).map(hexKey).filter(k => targetAt(gameState, k, myPlayerId))) } : null,
      p => emitCard({ targetId: gameState.board[p[0]].garrisonToken!.id, targetHex: keyToHex(p[1]), ...(p[2] ? { choice: p[2] } : {}) }))
      return
    }
    if (e.type === 'damage_near_objective') {
      // Kycilia's Final Stand: hasta 2 enemigos a [Range 3] de un Objetivo que controlas
      const objs = Object.values(gameState.board).filter(h => h.objectiveToken?.controlledBy === myPlayerId)
      const cands = Object.values(gameState.units).filter(u => u.playerId !== myPlayerId && u.position && objs.some(h => withinRange(gameState, myPlayerId, h.coord, u.position!, e.range ?? 3))).map(u => hexKey(u.position!))
      setSelectedUnitId(unitId)
      startSteps(p => p.length < (e.max ?? 2) && !p.includes('')
        ? { prompt: `${card.name} — elige un enemigo (${p.length + 1} de ${e.max ?? 2})`, tone: 'target', optional: p.length > 0, hexes: new Set(cands.filter(k => !p.includes(k))) } : null,
      p => emitCard({ choices: p.filter(Boolean).map(occ) }))
      return
    }
    if (e.type === 'mine_cascade') {
      // Minefield Cascade: hasta 2 Space Mines Move 1 y luego se detonan las que quieras
      const mines = Object.values(gameState.tokens ?? {}).filter(t => t.kind === 'space_mine' && t.owner === myPlayerId)
      if (mines.length === 0) { setMessage(`${card.name}: no tienes Space Mines en el tablero`); return }
      setChoice({ kind: 'rows', title: `${card.name}: mueve hasta 2 Space Mines 1 hex`, options: [],
        rows: mines.map(m => ({ id: m.id, label: `Mina en ${hexKey(m.position)}`, options: [{ value: '', label: 'No se mueve' },
          ...getNeighbors(m.position).map(hexKey).filter(k => emptyForToken(gameState, k)).map(k => ({ value: k, label: `A ${k}` }))] })),
        onConfirm: moves => setChoice({ kind: 'rows', title: `${card.name}: ¿qué Space Mines detonan?`,
          rows: mines.map(m => ({ id: m.id, label: `Mina ${moves[mines.indexOf(m)] ? `(ahora en ${moves[mines.indexOf(m)]})` : `en ${hexKey(m.position)}`}` })),
          options: [{ value: '', label: 'No' }, { value: 'x', label: 'Detonar' }], initial: mines.map(() => 'x'),
          onConfirm: blasts => { setChoice(null); emitCard({ choices: [...mines.map((m, i) => moves[i] ? `${m.id}=${moves[i]}` : ''), ...mines.map((m, i) => blasts[i] ? `!${m.id}` : '')].filter(Boolean) }) } }) })
      return
    }

    // Cartas que necesitan un enemigo
    const enemyTarget: Record<string, number> = {
      destroy_upgrade_and_slow: e.range ?? 3, destroy_upgrade_and_fracture: e.range ?? 3, move_and_push: 3,
      status_adjacent: 1, push_adjacent: 1, damage_per_own_upgrade: e.range ?? 2, steal_upgrade: e.range ?? 3,
      slow_and_energize: e.range ?? 2, damage_enemy: e.range ?? 3,
    }
    if (e.type in enemyTarget && unit.position) {
      const range = enemyTarget[e.type]
      startTargeting(new Set(Object.values(gameState.units)
        .filter(u => u.playerId !== myPlayerId && u.position && gridDistance(unit.position!, u.position) <= range)
        .map(u => hexKey(u.position!))), 'playing_card', 'un enemigo')
      return
    }
    // Dismantle: enemigo junto a una RWS aliada
    if (e.type === 'dismantle') {
      startTargeting(new Set(Object.values(gameState.units)
        .filter(u => u.playerId !== myPlayerId && u.position && rwsAdjacentTo(gameState, hexKey(u.position), myPlayerId).length > 0)
        .map(u => hexKey(u.position!))), 'playing_card', 'un enemigo junto a tu RWS')
      return
    }
    // Iśvara Assault: hex vacío junto a tu RWS
    if (e.type === 'reposition_near_rws') {
      const own = alliedRws(gameState, myPlayerId, e.rws).find(r => r.ownerUnitId === unitId)
      startTargeting(new Set(own ? getNeighbors(own.position!).map(hexKey).filter(k => isEmptyHex(gameState, k)) : []), 'card_hex', 'un hex junto a tu RWS')
      return
    }
    // Cartas de movimiento: elegir el hex de destino
    if (e.type === 'move' || e.type === 'move_and_rescue') {
      startTargeting(calcReachable(unitId, gameState, 'move', e.amount ?? 2), 'card_hex', 'el hex de destino')
      return
    }

    socket.emit('GAME_ACTION', { action: { type: 'PLAY_CARD', unitId, cardId } })
    setMessage(`Carta jugada: ${card.name}`)
  }, [gameState, selectedUnitId, myPlayerId, calcReachable, clearSelection, startSteps])

  const handlePassResponse = useCallback(() => {
    socket.emit('GAME_ACTION', { action: { type: 'PASS_RESPONSE' } })
  }, [])

  const handleEndTurn = useCallback(() => {
    if (!selectedUnitId) return
    socket.emit('GAME_ACTION', { action: { type: 'END_ACTIVATION', unitId: selectedUnitId } })
    clearSelection()
  }, [selectedUnitId, clearSelection])

  const handleRescue = useCallback(() => {
    if (!selectedUnitId || !gameState || !myPlayerId) return
    const unit = gameState.units[selectedUnitId]
    if (!unit?.position) return
    for (const hex of Object.values(gameState.board)) {
      if (!hex.garrisonToken || hex.garrisonToken.owner !== myPlayerId) continue
      if (gridDistance(unit.position, hex.coord) <= 1) {
        socket.emit('GAME_ACTION', { action: { type: 'RESCUE', unitId: selectedUnitId, garrisonId: hex.garrisonToken.id } })
        setMessage('Rescate solicitado')
        return
      }
    }
  }, [selectedUnitId, gameState, myPlayerId])

  // Armas de esta unidad con un ataque adicional de una carta (Three Man Team, Dig In…)
  // una vez gastada la acción primaria
  const extraWeaponIndexes = (gs: GameState, u: Unit): number[] => {
    if (gs.activeUnitId !== u.id || !gs.hasUsedPrimaryAction) return []
    const extras = (gs.activation?.extraAttacks ?? []).filter(x => x.unitId === u.id)
    return u.weapons.map((w, i) => ({ w, i })).filter(({ w }) => extras.some(x => (!x.weapon || x.weapon === w.name) && (x.maxWeaponTl === undefined || w.tlCost <= x.maxWeaponTl))).map(x => x.i)
  }

  // Acciones del Deluxe Set 01 para la unidad activa: soltar la caja (Azure Fang), colocar
  // Fusion Charges (Gravedigger) y ataques adicionales de otras unidades aliadas
  const extraActions = (u: Unit): { label: string; title?: string; onClick: () => void }[] => {
    if (!gameState || !myPlayerId || u.playerId !== myPlayerId) return []
    const out: { label: string; title?: string; onClick: () => void }[] = []
    if (u.carrying) out.push({ label: 'Soltar caja', title: 'Deja la caja de suministros en este hex', onClick: () => socket.emit('GAME_ACTION', { action: { type: 'DROP_CRATE', unitId: u.id } }) })
    const charges = u.supply?.fusion_charge ?? 0
    if (charges > 0 && u.position && !(gameState.activation?.usedCommands ?? []).includes(-1)) {
      out.push({ label: `Colocar Fusion Charges (${charges})`, title: 'Command: hasta 2 en hexes vacíos a [Range 3]', onClick: () => {
        const cands = Object.keys(gameState.board).filter(k => emptyForToken(gameState, k) && withinRange(gameState, myPlayerId, u.position!, gameState.board[k].coord, 3))
        const max = Math.min(2, charges)
        startSteps(p => p.length < max && !p.includes('')
          ? { prompt: `Fusion Charge ${p.length + 1} de ${max}: elige un hex vacío`, hexes: new Set(cands.filter(k => !p.includes(k))), optional: p.length > 0 } : null,
        p => socket.emit('GAME_ACTION', { action: { type: 'PLACE_CHARGES', unitId: u.id, hexes: p.filter(Boolean).map(keyToHex) } }))
      } })
    }
    const others = [...new Set((gameState.activation?.extraAttacks ?? []).map(x => x.unitId))].filter(id => id !== u.id)
    for (const id of others) {
      const other = gameState.units[id]
      if (!other?.position) continue
      const entries = (gameState.activation?.extraAttacks ?? []).filter(x => x.unitId === id)
      const weapons = other.weapons.map((w, i) => ({ w, i })).filter(({ w }) => entries.some(x => (!x.weapon || x.weapon === w.name) && (x.maxWeaponTl === undefined || w.tlCost <= x.maxWeaponTl)))
      if (weapons.length === 0) continue
      out.push({ label: `Ataque adicional: ${other.shortName ?? other.name}`, title: entries[0].source, onClick: () => {
        if (weapons.length === 1) { handleAttackMode(weapons[0].i, id); return }
        setChoice({ kind: 'single', title: `${other.name}: ¿con qué arma ataca?`, options: weapons.map(({ w, i }) => ({ value: String(i), label: `${w.name} (R${w.range} S${w.strength})` })),
          onPick: v => { setChoice(null); handleAttackMode(Number(v), id) } })
      } })
    }
    return out
  }

  // ─── PREVIEW MODE (dev only) ─────────────────────────────────────────────
  // Acceso: localhost:5173?preview  (solo funciona en desarrollo, nunca en prod)
  // Para quitar: elimina este bloque + la línea de import de GameScreenPreview arriba
  if (import.meta.env.DEV && location.search.includes('preview')) {
    return <GameScreenPreview />
  }
  // ─────────────────────────────────────────────────────────────────────────

  // ─── PANTALLAS PREVIAS ────────────────────────────────────────────────────
  if (authLoading) return (
    <div style={{ width: '100vw', height: '100vh', background: '#0d0d1a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: 18, color: '#4fc3f7', marginBottom: 8 }}>GUNDAM ASSEMBLE</div>
        <div style={{ color: '#666' }}>Verificando sesión...</div>
      </div>
    </div>
  )

  if (screen === 'auth' || !user) return <AuthScreen />

  if (needsUsernameSetup) return (
    <UsernameSetupModal
      user={user}
      suggestion={usernameSuggestion}
      onDone={username => {
        const p = { username, avatar_url: profile?.avatar_url ?? null }
        setProfile(p)
        setPlayerName(username)
        setNeedsUsernameSetup(false)
      }}
    />
  )

  if (!gameData.loaded) return (
    <div style={{ width: '100vw', height: '100vh', background: '#0d0d1a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: 18, color: '#4fc3f7', marginBottom: 8 }}>GUNDAM ASSEMBLE</div>
        <div style={{ color: '#666' }}>Cargando datos...</div>
      </div>
    </div>
  )

  if (gameData.error) return (
    <div style={{ width: '100vw', height: '100vh', background: '#0d0d1a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ef5350' }}>
      Error cargando datos: {gameData.error}
    </div>
  )

  if (screen === 'lobby') return (
    <>
      <LobbyScreen
        user={user}
        profile={profile}
        connected={connected}
        playerName={playerName}
        onPlayerNameChange={setPlayerName}
        isSearching={isSearching}
        lobbyMode={lobbyMode}
        onSetLobbyMode={setLobbyMode}
        lobbyError={lobbyError}
        onClearLobbyError={() => setLobbyError('')}
        roomInput={roomInput}
        onRoomInputChange={setRoomInput}
        showProfile={showProfile}
        onShowProfile={setShowProfile}
        onProfileUpdated={p => { setProfile(p); setPlayerName(p.username) }}
        onFindMatch={() => socket.emit('FIND_MATCH', { playerName: playerName.trim() })}
        onCancelMatch={() => socket.emit('CANCEL_MATCH')}
        onCreateRoom={() => socket.emit('CREATE_ROOM', { playerName: playerName.trim(), mapId, squadSize })}
        onPlayBot={level => socket.emit('PLAY_BOT', { playerName: playerName.trim(), mapId, squadSize, level })}
        onCreateMesa={rivalName => { setMesaRivalName(rivalName); socket.emit('CREATE_MESA', { playerName: playerName.trim(), rivalName, mapId, squadSize }) }}
        onCreateSandbox={(p1, p2) => socket.emit('CREATE_SANDBOX', { mapId, p1, p2 })}
        units={gameData.allUnitCards}
        maps={maps}
        mapId={mapId}
        onMapIdChange={setMapId}
        squadSize={squadSize}
        onSquadSizeChange={setSquadSize}
        onJoinRoom={() => { setLobbyError(''); socket.emit('JOIN_ROOM', { roomId: roomInput.trim(), playerName: playerName.trim() }) }}
        onSpectate={() => { setLobbyError(''); socket.emit('SPECTATE', { roomId: roomInput.trim() }) }}
        onListReplays={() => new Promise<ReplaySummary[]>(res => socket.emit('REPLAY_LIST', {}, res))}
        onOpenReplay={openReplay}
      />
      {showProfile && (
        <ProfileModal
          user={user}
          profile={profile}
          onClose={() => setShowProfile(false)}
          onProfileUpdated={p => { setProfile(p); setPlayerName(p.username) }}
        />
      )}
    </>
  )

  if (screen === 'waiting') return <WaitingScreen roomId={roomId} />

  if (screen === 'squad_selection') return (
    <SquadSelectionScreen
      squadSize={squadSize}
      playerName={playerName}
      myPlayerId={myPlayerId ?? 'player1'}
      availableUnitCards={gameData.allUnitCards}
      availableTacticsCards={gameData.allTacticsCards}
      selectedSquad={selectedSquad}
      onToggleUnit={cardId => {
        // Las unidades Mass Produced admiten copias: cada clic añade una mientras quepa.
        const card = gameData.allUnitCards.find(c => c.cardId === cardId)
        const copies = selectedSquad.filter(id => id === cardId).length
        const mass = card?.traits.includes('Mass Produced') ?? false
        if (copies > 0 && (!mass || selectedSquad.length >= squadSize)) setSelectedSquad(prev => prev.filter(id => id !== cardId))
        else if (selectedSquad.length < squadSize) setSelectedSquad(prev => [...prev, cardId])
        setSelectedDeck([])
      }}
      selectedDeck={selectedDeck}
      onToggleCard={cardId => {
        if (selectedDeck.includes(cardId)) setSelectedDeck(prev => prev.filter(id => id !== cardId))
        else setSelectedDeck(prev => [...prev, cardId])
      }}
      squadStep={squadStep}
      onSetSquadStep={setSquadStep}
      squadSubmitted={squadSubmitted}
      onConfirm={(unitCardIds, cardIds) => mesaPhase === 'rival'
        ? socket.emit('MESA_RIVAL', { unitCardIds, cardIds, first: rivalFirst })
        : socket.emit('SELECT_SQUAD', { unitCardIds, cardIds })}
      mesa={mesaPhase !== null}
      rivalStep={mesaPhase === 'rival' ? { name: mesaRivalName, first: rivalFirst, onFirst: setRivalFirst } : undefined}
    />
  )

  if (screen === 'setup' && gameState) return (
    <SetupScreen
      gameState={gameState}
      myPlayerId={myPlayerId}
      setupConfirmed={setupConfirmed}
      onConfirm={() => { socket.emit('CONFIRM_SETUP'); setSetupConfirmed(true) }}
      onReorderSlot={(slotRound, unitIds) => socket.emit('REORDER_SLOT', { slotRound, unitIds })}
    />
  )

  // ─── PARTIDA ──────────────────────────────────────────────────────────────
  if (!gameState) return null

  const activeUnit = gameState.activeUnitId ? gameState.units[gameState.activeUnitId] : null
  const isMyTurn = gameState.activePlayerId === myPlayerId
  const isFinished = gameState.phase === 'finished'
  const panelUnit = panelUnitId ? gameState.units[panelUnitId] : activeUnit ?? null

  const hasHandStrip = !isFinished && myPlayerId && (
    gameState.players[myPlayerId].tactics.hand.length > 0 ||
    gameState.pendingResponse?.forPlayerId === myPlayerId
  )

  // Push / Pull pendiente de elegir hex (Q&A 7: se puede mover menos, incluso 0)
  const forced = gameState.pendingForcedMove ?? null
  const myForced = forced && forced.forPlayerId === myPlayerId ? forced : null
  const forcedUnitName = forced ? gameState.units[forced.request.unitId]?.name ?? 'la unidad' : ''
  const forcedHexes = myForced ? new Set(myForced.request.options.map(o => `${o.q},${o.r}`)) : null
  // Chocar es una opción más (2 de daño): se marca en rojo
  const forcedCollisions = myForced ? new Set((myForced.request.collisions ?? []).map(o => `${o.q},${o.r}`)) : null
  const myFU = myFollowUp(gameState, myPlayerId)
  const fuStep = myFU && followTo?.id === `${myFU.unitId}:${gameState.log.length}` ? followTo : null
  const fuMove = myFU && !fuStep ? followUpMoveHexes(gameState, myFU) : null
  const fuAttack = myFU && fuStep ? followUpAttackHexes(gameState, myFU, fuStep.to) : null
  const sendFollowUp = (targetId: string | null) => {
    socket.emit('GAME_ACTION', { action: { type: 'FOLLOW_UP', to: fuStep?.to ?? null, targetId } })
    setFollowTo(null)
  }
  const rivalFU = gameState.pendingFollowUp && !myFU && !gameState.pendingAttack && !gameState.pendingResponse ? gameState.pendingFollowUp : null
  const statusMessage = rivalFU ? `El rival resuelve ${rivalFU.source}…` : forced && !myForced
    ? `El rival está eligiendo hacia dónde mover a ${forcedUnitName}…`
    : gameState.pendingResponse && gameState.pendingResponse.forPlayerId !== myPlayerId ? 'Esperando la respuesta del rival…'
    : isMyTurn && gameState.activation?.mustAdvance ? 'Te has desplegado en una Base ocupada: haz Advance a un hex libre' : message

  const handStrip = hasHandStrip && myPlayerId && (
    <div style={{ height: isMobile ? 132 : HAND_STRIP_H, flexShrink: 0, background: `linear-gradient(180deg, ${C.bg}, ${C.bgDeep})`, borderTop: `1px solid ${C.line}`, position: 'relative', zIndex: 20 }}>
      <TacticsHand
        hand={mesaHand(gameState, myPlayerId, seatId)}
        isMyTurn={isMyTurn}
        selectedCardId={pendingCardId}
        deckCount={gameState.players[myPlayerId].tactics.deck.length}
        onPlayCard={handlePlayCard}
        pendingResponseTrigger={gameState.pendingResponse?.forPlayerId === myPlayerId ? gameState.pendingResponse.trigger : null}
        canRespond={c => canPlayResponseCard(gameState, myPlayerId, c)}
        onPassResponse={handlePassResponse}
        responseAbilities={responseAbilityOptions(gameState, myPlayerId).map(o => {
          const u = gameState.units[o.unitId]
          const a = u.abilities[o.abilityIndex]
          const send = (extra: object = {}) => socket.emit('GAME_ACTION', { action: { type: 'USE_RESPONSE_ABILITY', unitId: o.unitId, abilityIndex: o.abilityIndex, ...extra } })
          return {
            key: `${o.unitId}:${o.abilityIndex}`,
            label: `${a.name}${a.energyCost ? ` (−${a.energyCost} Energy)` : ''} · ${u.shortName ?? u.name}`,
            onUse: () => {
              // Permet Burst: qué dado pasa a crítico
              if (o.choose === 'die') {
                const pa = gameState.pendingAttack
                const rolls = pa?.rolls ?? []
                const free = rolls.map((r, i) => ({ r, i })).filter(x => x.r < (pa?.critThreshold ?? 9))
                const n = Math.min(o.count ?? 1, free.length)
                // Uno a uno (Newtype Reflexes elige 2)
                const pickDie = (chosen: number[]) => {
                  if (chosen.length >= n) { setChoice(null); send({ choice: chosen.join(',') }); return }
                  setChoice({ kind: 'single', title: n > 1 ? `${a.name}: elige el dado ${chosen.length + 1} de ${n} que pasa a crítico` : `${a.name}: elige el dado que pasa a crítico`,
                    options: free.filter(x => !chosen.includes(x.i)).map(x => ({ value: String(x.i), label: `Dado ${x.i + 1}: ${x.r}` })),
                    onPick: v => pickDie([...chosen, Number(v)]) })
                }
                pickDie([])
                return
              }
              // Char Kick: a qué enemigo adyacente
              if (o.choose === 'target') {
                const opts = (o.targets ?? []).map(k => targetAt(gameState, k, myPlayerId)).filter(t => t !== null)
                  .map(t => ({ value: t!.id, label: t!.kind === 'unit' ? gameState.units[t!.id].name : `Garrison (${t!.key})` }))
                if (opts.length === 1) { send({ targetId: opts[0].value }); return }
                setChoice({ kind: 'single', title: `${a.name}: elige el enemigo`, options: opts, onPick: v => { setChoice(null); send({ targetId: v }) } })
                return
              }
              send()
            },
          }
        })}
        cardPlayed={gameState.activation?.cardPlayed ?? false}
        compact={isMobile}
      />
    </div>
  )

  const unitPanel = panelUnit && !isFinished && (
    <UnitPanel
      unit={panelUnit}
      compact={isMobile}
      mode={selectionMode}
      isActive={gameState.activeUnitId === panelUnit.id}
      // Sin bando propio (espectador, repetición) los colores siguen la vista del jugador 1, como sideColor
      isMyUnit={panelUnit.playerId === (myPlayerId ?? 'player1')}
      ally={panelUnit.playerId === (seatId ?? 'player1')}
      isMyTurn={isMyTurn}
      isSelected={panelUnit.id === selectedUnitId}
      advanced={gameState.activation?.advanced ?? false}
      usedCommands={gameState.activation?.usedCommands ?? []}
      freeDashes={gameState.activation?.freeDashes ?? 0}
      freeAttacks={[...(gameState.activation?.freeAttacks ?? []), ...extraWeaponIndexes(gameState, panelUnit)]}
      extraActions={gameState.activeUnitId === panelUnit.id ? extraActions(panelUnit) : []}
      hasUsedPrimary={gameState.hasUsedPrimaryAction}
      selectedWeaponIndex={selectedWeaponIndex}
      currentTlRound={getUnitRound(gameState.timeline, panelUnit.id)}
      canRescue={myPlayerId && gameState.activeUnitId ? calcCanRescue(gameState.activeUnitId, gameState, myPlayerId) : false}
      mustLeaveBase={gameState.activeUnitId === panelUnit.id && !!panelUnit.position && baseOwnerAt(gameState, hexKey(panelUnit.position)) !== null
        && !(gameState.activation?.advanced ?? false) && reachableFor(gameState, panelUnit.id, { kind: 'advance' }).size > 0}
      onMove={() => {
        const id = gameState.activeUnitId
        if (!id) return
        setSelectedUnitId(id)
        setSelectionMode('moving')
        setReachableHexes(calcReachable(id, gameState))
        setAttackableHexes(new Set())
        setMessage(`Avanzar: ${movementSummary(gameState, id, 'advance')} — elige un hex resaltado`)
      }}
      onDash={() => {
        const id = gameState.activeUnitId
        if (!id) return
        setSelectedUnitId(id)
        setSelectionMode('dashing')
        setReachableHexes(calcReachable(id, gameState, 'dash'))
        setAttackableHexes(new Set())
        setMessage(`Dash: ${movementSummary(gameState, id, 'dash')} — elige un hex resaltado`)
      }}
      onAttack={handleAttackMode}
      onUseAbility={handleUseAbility}
      onEnergize={() => {
        const id = gameState.activeUnitId
        if (!id) return
        socket.emit('GAME_ACTION', { action: { type: 'ENERGIZE', unitId: id } })
        setMessage('Energize: +1 Energy')
      }}
      onRescue={handleRescue}
      onEndTurn={handleEndTurn}
      onCancel={() => {
        setStepPick(null)
        setSelectionMode('none')
        setReachableHexes(new Set())
        setAttackableHexes(new Set())
        setSelectedWeaponIndex(null)
        setMessage('')
      }}
      onClose={panelUnitId && panelUnitId !== gameState.activeUnitId ? () => setPanelUnitId(null) : undefined}
    />
  )

  return (
    <div style={{ width: '100vw', height: '100dvh', background: C.bg, display: 'flex', flexDirection: 'column', color: C.text }}>

      <TimelineBar gameState={gameState} myPlayerId={seatId} compact={isMobile} />

      <GameStatusBar gameState={gameState} myPlayerId={seatId} isMyTurn={gameState.activePlayerId === seatId}
        message={replay ? gameState.log[gameState.log.length - 1]?.message ?? '' : statusMessage}
        badge={replay ? 'Repetición' : spectating ? 'Espectador' : undefined}
        spectators={replay ? 0 : spectators}
        onShareSpectate={myPlayerId && roomId ? () => { copyText(shareUrl('ver', roomId)) } : undefined}
        onLeave={spectating ? leaveSpectating : undefined}
        onSurrender={myPlayerId ? () => socket.emit('GAME_ACTION', { action: { type: 'SURRENDER' } }) : undefined} />

      {gameState.mesa && seatId && myPlayerId && !isFinished && (
        <MesaBar gameState={gameState} seatId={seatId} acting={myPlayerId} compact={isMobile}
          onUndo={() => socket.emit('MESA_UNDO')}
          onFinish={() => socket.emit('MESA_FINISH')}
          toPick={pickSide ? gameState.players[pickSide].tactics.toPick ?? 0 : 0}
          pickName={pickSide && pickSide !== seatId ? gameState.players[pickSide].name : undefined}
          onPick={() => setDrawLater(null)}
          onNobodyResponds={() => setAutoPassSig(passSig)} />
      )}

      <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
        <div style={{ position: 'absolute', inset: 0 }}>
          <GameScene
            gameState={gameState}
            myPlayerId={seatId}
            selectedUnitId={selectedUnitId}
            reachableHexes={gameState.sandbox && sbxEdit ? (sbxHex ? new Set([sbxHex]) : EMPTY_SET) : forcedHexes ?? fuMove ?? (myFU ? EMPTY_SET : reachableHexes)}
            attackableHexes={forcedHexes ? forcedCollisions ?? EMPTY_SET : fuAttack ?? (myFU ? EMPTY_SET : aimInfo ? new Set(aimInfo.hexes) : attackableHexes)}
            onHexClick={handleHexClick}
            onUnitClick={handleUnitClick}
            onTokenHover={setTokenTooltip}
            logHighlightedHexes={advisorHover ? new Set([advisorHover.end, ...(advisorHover.target ? [advisorHover.target] : [])]) : logHoveredHexes}
            focusKey={activeUnit?.position ? hexKey(activeUnit.position) : null}
            onHexHover={setHoverKey}
            compact={isMobile}
          />
        </div>

        <DiceTray gameState={gameState} myPlayerId={seatId} />
        {preview && preview.key === previewSig && (areaWeapon || attackableHexes.has(hoverKey ?? '')) && (selectionMode === 'attacking' || selectionMode === 'playing_card') && (
          <AttackPreviewBox preview={preview.data}
            targetName={(() => {
              const k = areaWeapon ? aimInfo?.primary ?? '' : preview.key
              const u = gameState.board[k]?.occupiedBy
              const name = u ? gameState.units[u].name : rwsAt(gameState, k)?.name ?? 'Garrison'
              return areaWeapon && preview.data.targets > 1 ? `${name} y ${preview.data.targets - 1} más` : name
            })()} />
        )}

        {areaWeapon && (
          <div role="dialog" aria-label="Plantilla de área" style={{
            position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30,
            background: C.panel, border: `1px solid ${C.enemy}`, borderRadius: 8,
            padding: '8px 14px', fontSize: 13, display: 'flex', gap: 10, alignItems: 'center',
            maxWidth: 'calc(100% - 32px)', flexWrap: 'wrap', justifyContent: 'center',
          }}>
            <span>
              <b style={{ color: C.enemy }}>{areaWeapon.name}</b>: {!currentAim
                ? (areaWeapon.area !== 'flower' ? 'apunta la plantilla hacia los enemigos' : 'elige el hex central (a alcance)')
                : aimInfo?.primary
                  ? `${aimInfo.hexes.filter(k => myPlayerId && targetAt(gameState, k, myPlayerId)).length} objetivo(s) dentro · clic dentro para atacar`
                  : 'ningún objetivo válido dentro'}
            </span>
            {areaWeapon.area !== 'flower' && (
              <>
                <button type="button" aria-label="Girar a la izquierda" title="Girar a la izquierda" style={button('subtle')}
                  onClick={() => setAimLock(rotateAim(currentAim ?? { facing: 0 }, 1))}>⟲</button>
                <button type="button" aria-label="Girar a la derecha" title="Girar a la derecha" style={button('subtle')}
                  onClick={() => setAimLock(rotateAim(currentAim ?? { facing: 0 }, -1))}>⟳</button>
              </>
            )}
            {aimLock && <button type="button" onClick={() => setAimLock(null)} style={button('ghost')} title="La plantilla vuelve a seguir al ratón">Seguir al ratón</button>}
            {aimInfo?.primary && isMobile && (
              <button type="button" onClick={() => areaClick(aimInfo.primary!)} style={button('danger')}>Atacar</button>
            )}
          </div>
        )}
        <ToastContainer toasts={toasts} tooltip={tokenTooltip} />

        {gameState.mesa && seatId && pickSide && !isFinished && !gameState.pendingDice
          && drawLater !== `${pickSide}:${gameState.players[pickSide].tactics.toPick}` && (
          <DrawPicker key={`${pickSide}:${gameState.players[pickSide].tactics.toPick}`} compact={isMobile}
            owner={pickSide === seatId ? undefined : gameState.players[pickSide].name}
            deck={gameState.players[pickSide].tactics.deck} count={gameState.players[pickSide].tactics.toPick ?? 0}
            onLater={() => setDrawLater(`${pickSide}:${gameState.players[pickSide].tactics.toPick}`)}
            onConfirm={cardIds => socket.emit('GAME_ACTION', { action: { type: 'MESA_DRAW', cardIds, player: pickSide } })} />
        )}

        {(gameState.mesa || gameState.sandbox) && gameState.pendingDice && seatId && (
          <DiceEntry key={`${gameState.pendingDice.reason}|${gameState.pendingDice.rolls.length}|${gameState.log.length}`}
            pending={gameState.pendingDice} compact={isMobile}
            mine={gameState.pendingDice.forPlayerId === seatId}
            rollerName={gameState.players[gameState.pendingDice.forPlayerId].name}
            onSubmit={values => socket.emit('GAME_ACTION', { action: { type: 'SUBMIT_DICE', values } })} />
        )}

        {(gameState.vsBot || gameState.mesa || gameState.sandbox) && myPlayerId && isMyTurn && !replay && !isFinished && activeUnit?.playerId === myPlayerId && !myFU && !areaWeapon
          && !gameState.pendingAttack && !gameState.pendingResponse && !gameState.pendingForcedMove && !gameState.pendingDice && (
          advisor
            ? <AdvisorPanel plays={advisor.plays} error={advisor.error} compact={isMobile}
                subtitle={gameState.mesa && activeUnit.playerId !== seatId ? `Lo más peligroso que puede hacer ${gameState.players[activeUnit.playerId].name}` : undefined}
                onHover={setAdvisorHover} onClose={() => { setAdvisor(null); setAdvisorHover(null) }} />
            : <button type="button" title="Las mejores jugadas para esta unidad, según el bot experto"
                onClick={() => {
                  const sig = advisorSig
                  setAdvisor({ sig, plays: null, error: null })
                  socket.emit('SUGGEST_PLAYS', {}, (r: { plays: PlaySuggestion[]; error?: string }) => setAdvisor({ sig, plays: r.plays, error: r.error ?? null }))
                }}
                style={{ ...button('amber'), position: 'absolute', top: 12, zIndex: 31, ...(isMobile ? { left: '50%', transform: 'translateX(-50%)' } : { left: 324 }) }}>
                {gameState.mesa ? (activeUnit.playerId === seatId ? 'Mejor jugada' : '¿Qué puede hacer el rival?') : '¿Qué haría el experto?'}
              </button>
        )}

        {myFU && (
          <div role="dialog" aria-label={myFU.source} style={{
            position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30,
            background: C.panel, border: `1px solid ${C.amber}`, borderRadius: 8,
            padding: '8px 14px', fontSize: 13, display: 'flex', gap: 10, alignItems: 'center',
            maxWidth: 'calc(100% - 32px)', flexWrap: 'wrap', justifyContent: 'center',
          }}>
            <span>
              <b style={{ color: C.amber }}>{myFU.source}</b>:{' '}
              {!fuStep ? `elige un hex resaltado para mover hasta ${myFU.move}` : `elige el enemigo para ${myFU.weaponName} (Timeline 0)`}
            </span>
            {!fuStep
              ? <button onClick={() => myFU.weaponName ? setFollowTo({ id: `${myFU.unitId}:${gameState.log.length}`, to: null }) : sendFollowUp(null)} style={button('amber')}>No moverse</button>
              : <>
                  <button onClick={() => sendFollowUp(null)} style={button('amber')}>No atacar</button>
                  <button onClick={() => setFollowTo(null)} style={button('ghost')}>Volver</button>
                </>}
            {fuStep && fuAttack?.size === 0 && <span style={{ color: C.textSoft }}>No hay enemigos a alcance desde ahí</span>}
          </div>
        )}

        {myForced && (
          <div role="dialog" aria-label="Elegir movimiento forzado" style={{
            position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30,
            background: C.panel, border: `1px solid ${C.amber}`, borderRadius: 8,
            padding: '8px 14px', fontSize: 13, display: 'flex', gap: 12, alignItems: 'center',
            maxWidth: 'calc(100% - 32px)', flexWrap: 'wrap', justifyContent: 'center',
          }}>
            <span>
              <b style={{ color: C.amber }}>{myForced.request.mode === 'push' ? 'Push' : 'Pull'}</b> de {forcedUnitName}:
              {' '}hex {myForced.request.step} de {myForced.request.total}. Elige un hex resaltado
              {(myForced.request.collisions?.length ?? 0) > 0 && ' (en rojo: chocar, 2 de daño)'}
            </span>
            <button onClick={() => socket.emit('GAME_ACTION', { action: { type: 'CHOOSE_FORCED_MOVE', to: null } })} style={button('amber')}>
              {myForced.request.step === 1 ? 'No mover' : 'Parar aquí'}
            </button>
          </div>
        )}

        {choice && <ChoiceModal request={choice} onCancel={() => { setChoice(null); clearSelection() }} />}

        {stepPick && (
          <div style={{ position: 'absolute', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30, maxWidth: 'calc(100% - 32px)',
            display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 12px', borderRadius: 10,
            background: C.panel, border: `1px solid ${C.amber}`, boxShadow: '0 8px 24px rgba(0,0,0,0.45)' }}>
            <span style={{ fontSize: 13 }}>{stepPick.step.prompt}</span>
            {stepPick.step.optional && <button onClick={() => advanceStep('')} style={button('subtle')}>Saltar</button>}
            <button onClick={() => clearSelection()} style={button('ghost')}>Cancelar</button>
          </div>
        )}

        {gameState.sandbox && !replay && (
          <div style={isMobile
            ? { position: 'absolute', left: 8, right: 8, bottom: 8, zIndex: 25 }
            : { position: 'absolute', right: 324, bottom: 12, zIndex: 25 }}>
            <SandboxPanel gameState={gameState} units={gameData.allUnitCards} cards={gameData.allTacticsCards} compact={isMobile}
              editMode={sbxEdit} onEditMode={on => { setSbxEdit(on); if (!on) setSbxMoving(null); clearSelection() }}
              hexKey={sbxHex} unitId={sbxUnit} onUnitId={setSbxUnit} moving={sbxMoving} onMoving={setSbxMoving}
              onEdit={sandboxEdit} onUndo={() => socket.emit('MESA_UNDO')}
              onExport={() => socket.emit('SANDBOX_EXPORT', {}, (sc: unknown) => {
                if (!sc) return
                const url = URL.createObjectURL(new Blob([JSON.stringify(sc, null, 2)], { type: 'application/json' }))
                const a = document.createElement('a')
                a.href = url
                a.download = `sandbox-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
                a.click()
                URL.revokeObjectURL(url)
              })}
              onImport={scenario => socket.emit('SANDBOX_IMPORT', { scenario })} />
          </div>
        )}

        {!isMobile && (
          <>
            {unitPanel && <div style={{ position: 'absolute', top: 12, left: 12, zIndex: 15, maxHeight: 'calc(100% - 24px)', display: 'flex' }}>{unitPanel}</div>}
            <div style={{ position: 'absolute', top: 12, right: 12, bottom: 12, width: 300, zIndex: 15, display: 'flex', flexDirection: 'column' }}>
              <SideRail gameState={gameState} myPlayerId={seatId} chat={chat}
                onSendChat={text => socket.emit('CHAT', { text })}
                onHoverHexes={hexes => setLogHoveredHexes(hexes ? new Set(hexes) : new Set())}
                muted={muted} onToggleMute={() => { setMuted(!muted); setMutedState(!muted) }} />
            </div>
          </>
        )}

        {isMobile && (
          <>
            <div style={{ position: 'absolute', top: 10, right: 10, zIndex: 20, display: 'flex', gap: 6 }}>
              <button onClick={() => setMobileSheet(s => s === 'info' ? null : 'info')} style={button(mobileSheet === 'info' ? 'primary' : 'subtle')}>
                Objetivos · registro
              </button>
            </div>
            {mobileSheet === 'info' && (
              <div style={{ position: 'absolute', top: 50, left: 10, right: 10, bottom: 10, zIndex: 25, display: 'flex', flexDirection: 'column' }}>
                <SideRail gameState={gameState} myPlayerId={seatId} chat={chat}
                  onSendChat={text => socket.emit('CHAT', { text })}
                  onHoverHexes={hexes => setLogHoveredHexes(hexes ? new Set(hexes) : new Set())}
                  muted={muted} onToggleMute={() => { setMuted(!muted); setMutedState(!muted) }} />
              </div>
            )}
            {unitPanel && mobileSheet !== 'info' && (
              <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20, padding: '0 8px 8px' }}>
                {mobileSheet === 'unit' || (isMyTurn && mobileSheet !== 'hidden') ? unitPanel : (
                  <button onClick={() => setMobileSheet('unit')} style={{ ...button('subtle'), width: '100%', padding: '9px 12px', textAlign: 'left' }}>
                    {panelUnit!.name} · ver ficha
                  </button>
                )}
                {(mobileSheet === 'unit' || (isMyTurn && mobileSheet !== 'hidden')) && (
                  <button onClick={() => setMobileSheet('hidden')} style={{ ...button('subtle'), width: '100%', marginTop: 4 }}>Ocultar ficha</button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {!replay && handStrip}

      {replay && (
        <ReplayBar summary={replay.summary} index={replay.index} total={replay.total} playing={replayPlaying} speed={replaySpeed}
          loading={replayLoading} compact={isMobile}
          onSeek={i => { setReplayPlaying(false); seekReplay(replay.id, i) }}
          onTogglePlay={() => {
            if (!replayPlaying && replay.index >= replay.total - 1) seekReplay(replay.id, 0)
            setReplayPlaying(p => !p)
          }}
          onSpeed={setReplaySpeed}
          onExit={exitReplay} />
      )}

      {isFinished && !replay && (
        <GameOverModal
          gameState={gameState}
          myPlayerId={seatId}
          rematch={rematch}
          onRematch={myPlayerId && !gameState.mesa ? () => { setRematch('sent'); socket.emit('REMATCH') } : undefined}
          onWatchReplay={replayId ? () => openReplay(replayId) : undefined}
          onReturnToLobby={() => {
            if (spectating) socket.emit('STOP_SPECTATING')
            setSpectating(false)
            sessionStorage.removeItem('reconnectData')
            if (gameState.mesa) mesaResume.clear()
            setScreen('lobby')
            setGameState(null)
            setMyPlayerId(null)
            setPanelUnitId(null)
          }}
        />
      )}
    </div>
  )
}
