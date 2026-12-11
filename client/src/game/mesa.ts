// Modo mesa (registro de partidas físicas): de la mano del rival solo se enseñan las
// cartas que tienen sentido ahora, para elegir rápido la que ha jugado: en una ventana
// de Response, las que puede jugar; en su activación, las que no son Response y puede
// usar la unidad activa.
import type { GameState, PlayerId } from '../types/gameState'
import type { TacticsCard } from '../types/tactics'
import { canPlayResponseCard } from './queries'

export function mesaHand(state: GameState, acting: PlayerId, seat: PlayerId | null): TacticsCard[] {
  const hand = state.players[acting].tactics.hand
  if (!state.mesa || acting === seat) return hand
  if (state.pendingResponse?.forPlayerId === acting) return hand.filter(c => canPlayResponseCard(state, acting, c))
  const unit = state.activeUnitId ? state.units[state.activeUnitId] : null
  return hand.filter(c => c.type !== 'response' && (!c.signature || c.signature === unit?.signature))
}

// Registro de partidas físicas: la sala se guarda en localStorage (no solo en la pestaña)
// para retomarla si el móvil cierra la pestaña durante la partida
const MESA_KEY = 'mesaResume'
export const mesaResume = {
  get(): string | null { try { return localStorage.getItem(MESA_KEY) } catch { return null } },
  set(v: string): void { try { localStorage.setItem(MESA_KEY, v) } catch { /* sin almacenamiento */ } },
  clear(): void { try { localStorage.removeItem(MESA_KEY) } catch { /* sin almacenamiento */ } },
}
