import { useState, type CSSProperties, type ReactNode } from 'react'
import type { GameState, PlayerId, SandboxEdit } from '../../types/gameState'
import type { TerrainType } from '../../types/units'
import type { UnitCardData, TacticsCardData } from '../../api/gameData'
import { getUnitRound } from '../../game/timeline'
import { keyToHex } from '../../game/hexGrid'
import { C, FONT, eyebrow, button } from '../../theme'

// Panel del sandbox de pruebas: edita la partida en el servidor (SANDBOX_EDIT).
// Con "Editar tablero" activo, pulsar un hex lo selecciona (y su unidad); "Mover"
// espera el siguiente hex pulsado.
export type SandboxMoving = { kind: 'unit' | 'rws'; id: string } | null

interface Props {
  gameState: GameState
  units: UnitCardData[]
  cards: TacticsCardData[]
  editMode: boolean
  onEditMode: (on: boolean) => void
  hexKey: string | null
  unitId: string | null
  onUnitId: (id: string | null) => void
  moving: SandboxMoving
  onMoving: (m: SandboxMoving) => void
  onEdit: (e: SandboxEdit) => void
  onUndo: () => void
  onExport: () => void
  onImport: (json: unknown) => void
  compact?: boolean
}

type Tab = 'unit' | 'hex' | 'game' | 'cards'
const SIDES: { id: PlayerId; label: string }[] = [{ id: 'player1', label: 'Azul' }, { id: 'player2', label: 'Rojo' }]
const TERRAINS: { id: TerrainType; label: string }[] = [
  { id: 'normal', label: 'Normal' }, { id: 'water', label: 'Agua' }, { id: 'debris', label: 'Debris' },
  { id: 'impassable', label: 'Impassable' }, { id: 'minovsky', label: 'Minovsky' },
]

const field: CSSProperties = { width: '100%', padding: '5px 7px', background: C.bgDeep, border: `1px solid ${C.lineStrong}`, borderRadius: 6, color: C.text, fontSize: 12.5 }
const small = (v: Parameters<typeof button>[0] = 'subtle'): CSSProperties => ({ ...button(v), padding: '5px 9px', fontSize: 12 })

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: 'grid', gridTemplateColumns: '92px 1fr', gap: 6, alignItems: 'center', fontSize: 12, color: C.textSoft }}>
      <span>{label}</span>{children}
    </label>
  )
}

export function SandboxPanel(p: Props) {
  const [tab, setTab] = useState<Tab>('unit')
  const [open, setOpen] = useState(true)
  const s = p.gameState
  const unit = p.unitId ? s.units[p.unitId] : null
  const hex = p.hexKey ? s.board[p.hexKey] : null

  return (
    <div style={{
      background: C.panel, border: `1px solid ${C.amber}88`, borderRadius: 10, color: C.text,
      width: p.compact ? '100%' : 330, maxHeight: p.compact ? '50vh' : 'calc(100vh - 260px)', display: 'flex', flexDirection: 'column',
      boxShadow: '0 12px 30px rgba(0,0,0,0.45)', fontSize: 12.5,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: `1px solid ${C.line}` }}>
        <span style={{ fontFamily: FONT.display, fontWeight: 700, color: C.amber, letterSpacing: '0.08em' }}>SANDBOX</span>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, marginLeft: 'auto' }}>
          <input type="checkbox" checked={p.editMode} onChange={e => p.onEditMode(e.target.checked)} /> Editar tablero
        </label>
        <button type="button" onClick={p.onUndo} style={small('ghost')} title="Deshacer la última acción o cambio">↶</button>
        <button type="button" onClick={() => setOpen(!open)} style={small('ghost')} aria-expanded={open}>{open ? '–' : '+'}</button>
      </div>
      {p.moving && (
        <div style={{ padding: '6px 10px', background: C.amberDeep, fontSize: 12 }}>
          Pulsa el hex de destino de {p.moving.kind === 'unit' ? s.units[p.moving.id]?.name : s.rws[p.moving.id]?.name}
          <button type="button" onClick={() => p.onMoving(null)} style={{ ...small('ghost'), marginLeft: 8 }}>Cancelar</button>
        </div>
      )}
      {open && (
        <>
          <div role="tablist" style={{ display: 'flex', gap: 4, padding: '6px 10px' }}>
            {([['unit', 'Unidad'], ['hex', 'Hex'], ['game', 'Partida'], ['cards', 'Cartas']] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                style={{ ...small(tab === id ? 'primary' : 'subtle'), flex: 1 }}>{label}</button>
            ))}
          </div>
          <div style={{ overflowY: 'auto', padding: '4px 10px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {tab === 'unit' && <UnitTab {...p} unit={unit} />}
            {tab === 'hex' && (hex ? <HexTab {...p} /> : <span style={{ color: C.textDim }}>Activa "Editar tablero" y pulsa un hex.</span>)}
            {tab === 'game' && <GameTab {...p} />}
            {tab === 'cards' && <CardsTab {...p} />}
          </div>
        </>
      )}
    </div>
  )
}

// ─── UNIDAD ───────────────────────────────────────────────────────────────────
function UnitTab(p: Props & { unit: GameState['units'][string] | null }) {
  const s = p.gameState
  const u = p.unit
  const count = (t: string) => u?.upgrades.filter(x => x.type === t).length ?? 0
  const sig = u ? `${u.id}|${u.currentHp}|${u.energy}|${u.upgrades.length}|${u.statusEffects.length}|${s.log.length}` : ''
  return (
    <>
      <select value={u?.id ?? ''} onChange={e => p.onUnitId(e.target.value || null)} style={field} aria-label="Unidad">
        <option value="">Elige una unidad…</option>
        {SIDES.map(side => (
          <optgroup key={side.id} label={side.label}>
            {Object.values(s.units).filter(x => x.playerId === side.id).map(x => (
              <option key={x.id} value={x.id}>{x.name}{x.position ? '' : ' (Reserva)'}{s.activeUnitId === x.id ? ' — activa' : ''}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {u && <UnitForm key={sig} {...p} unitId={u.id} upgrades={{ attack: count('attack'), movement: count('movement'), shield: count('shield') }} />}
    </>
  )
}

function UnitForm(p: Props & { unitId: string; upgrades: { attack: number; movement: number; shield: number } }) {
  const s = p.gameState
  const u = s.units[p.unitId]
  const [hp, setHp] = useState(u.currentHp)
  const [energy, setEnergy] = useState(u.energy)
  const [ups, setUps] = useState(p.upgrades)
  const [status, setStatus] = useState(u.statusEffects.map(x => x.type))
  const [round, setRound] = useState<string>(String(getUnitRound(s.timeline, u.id) ?? ''))
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0))
  return (
    <>
      <span style={{ ...eyebrow, color: u.playerId === 'player1' ? C.ally : C.enemy }}>
        {u.name} · {u.position ? `hex ${u.position.q},${u.position.r}` : 'en la Reserva'}
      </span>
      <Row label={`HP (máx. ${u.maxHp})`}><input type="number" min={1} max={u.maxHp} value={hp} onChange={e => setHp(num(e.target.value))} style={field} /></Row>
      <Row label="Energy"><input type="number" min={0} max={20} value={energy} onChange={e => setEnergy(num(e.target.value))} style={field} /></Row>
      {(['attack', 'movement', 'shield'] as const).map(t => (
        <Row key={t} label={t === 'attack' ? 'Strength' : t === 'movement' ? 'Speed' : 'Shield'}>
          <input type="number" min={0} max={10} value={ups[t]} onChange={e => setUps({ ...ups, [t]: num(e.target.value) })} style={field} />
        </Row>
      ))}
      <Row label="Estados">
        <span style={{ display: 'flex', gap: 8 }}>
          {(['slow', 'fracture', 'disarm'] as const).map(st => (
            <label key={st} style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
              <input type="checkbox" checked={status.includes(st)} onChange={e => setStatus(e.target.checked ? [...status, st] : status.filter(x => x !== st))} />{st}
            </label>
          ))}
        </span>
      </Row>
      <button type="button" style={small('primary')}
        onClick={() => p.onEdit({ op: 'set_unit', unitId: u.id, hp: Math.min(Math.max(1, hp), u.maxHp), energy, upgrades: ups, status })}>Aplicar</button>
      <Row label="Ronda (1-20)">
        <span style={{ display: 'flex', gap: 4 }}>
          <input type="number" min={1} max={20} value={round} onChange={e => setRound(e.target.value)} style={field} />
          <button type="button" style={small()} title="Arriba de la pila: actúa antes que las demás de esa ronda"
            onClick={() => p.onEdit({ op: 'set_round', unitId: u.id, round: round ? Number(round) : null, top: true })}>Poner</button>
        </span>
      </Row>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button type="button" style={small()} onClick={() => { p.onEditMode(true); p.onMoving({ kind: 'unit', id: u.id }) }}>Mover…</button>
        <button type="button" style={small()} onClick={() => p.onEdit({ op: 'move_unit', unitId: u.id, to: null })}>A la Reserva</button>
        <button type="button" style={small('amber')} onClick={() => p.onEdit({ op: 'activate', unitId: u.id })}>Activar ahora</button>
        <button type="button" style={small('danger')} onClick={() => { p.onEdit({ op: 'remove_unit', unitId: u.id }); p.onUnitId(null) }}>Quitar</button>
      </div>
    </>
  )
}

// ─── HEX ──────────────────────────────────────────────────────────────────────
function HexTab(p: Props) {
  const s = p.gameState
  const key = p.hexKey!
  const hex = s.board[key]
  const rwsHere = Object.values(s.rws).find(r => r.position && `${r.position.q},${r.position.r}` === key)
  const [vp, setVp] = useState(String(hex.objectiveToken?.vpValue ?? ''))
  const edit = (e: SandboxEdit) => p.onEdit(e)
  return (
    <>
      <span style={eyebrow}>Hex {key}{hex.occupiedBy ? ` · ${s.units[hex.occupiedBy]?.name}` : ''}{rwsHere ? ` · ${rwsHere.name}` : ''}</span>
      <Row label="Terreno">
        <select value={hex.terrain} onChange={e => edit({ op: 'set_hex', key, terrain: e.target.value as TerrainType })} style={field}>
          {TERRAINS.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </Row>
      <Row label="Elevación">
        <select value={hex.elevation} onChange={e => edit({ op: 'set_hex', key, elevation: Number(e.target.value) })} style={field}>
          {[0, 1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </Row>
      <Row label="Garrison">
        <select value={hex.garrisonToken?.owner ?? ''} onChange={e => edit({ op: 'set_garrison', key, owner: (e.target.value || null) as PlayerId | null })} style={field}>
          <option value="">Ninguna</option>
          {SIDES.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </Row>
      <Row label="Upgrade">
        <select value={hex.upgradeToken?.type ?? ''} onChange={e => edit({ op: 'set_upgrade_token', key, type: (e.target.value || null) as 'attack' | null })} style={field}>
          <option value="">Ninguno</option><option value="attack">Strength</option><option value="movement">Speed</option>
          <option value="shield">Shield</option><option value="energy">Energy</option>
        </select>
      </Row>
      <Row label="Objetivo (VP)">
        <span style={{ display: 'flex', gap: 4 }}>
          <input type="number" min={0} max={20} value={vp} placeholder="sin" onChange={e => setVp(e.target.value)} style={field} />
          <button type="button" style={small()} onClick={() => edit({ op: 'set_objective', key, vp: vp === '' ? null : Number(vp) })}>Poner</button>
        </span>
      </Row>
      {hex.objectiveToken && (
        <Row label="Controlado por">
          <select value={hex.objectiveToken.controlledBy ?? ''} onChange={e => edit({ op: 'set_objective', key, vp: hex.objectiveToken!.vpValue, controlledBy: (e.target.value || null) as PlayerId | null })} style={field}>
            <option value="">Neutral</option>
            {SIDES.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </Row>
      )}
      {Object.values(s.rws).length > 0 && (
        <>
          <span style={eyebrow}>RWS</span>
          {Object.values(s.rws).map(r => (
            <div key={r.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <span style={{ flex: 1, color: r.owner === 'player1' ? C.ally : C.enemy }}>{r.name} · {r.position ? `${r.position.q},${r.position.r}` : 'reserva'}</span>
              <button type="button" style={small()} onClick={() => edit({ op: 'move_rws', rwsId: r.id, to: keyToHex(key) })}>Aquí</button>
              {r.position && <button type="button" style={small('ghost')} onClick={() => edit({ op: 'move_rws', rwsId: r.id, to: null })}>Retirar</button>}
            </div>
          ))}
        </>
      )}
    </>
  )
}

// ─── PARTIDA ──────────────────────────────────────────────────────────────────
function GameTab(p: Props) {
  const s = p.gameState
  const [cardId, setCardId] = useState('')
  const [side, setSide] = useState<PlayerId>('player2')
  const [dice, setDice] = useState((s.sandbox?.dice ?? []).join(', '))
  const official = p.units.filter(u => u.set !== 'demo' && !u.cardId.startsWith('DM'))
  const importFile = (f: File | undefined) => {
    if (!f) return
    f.text().then(t => { try { p.onImport(JSON.parse(t)) } catch { alert('El archivo no es un JSON válido') } })
  }
  return (
    <>
      <span style={eyebrow}>Añadir unidad</span>
      <div style={{ display: 'flex', gap: 4 }}>
        <select value={cardId} onChange={e => setCardId(e.target.value)} style={field} aria-label="Unidad">
          <option value="">Elige…</option>
          {official.map(u => <option key={u.cardId} value={u.cardId}>{u.name} ({u.signature ?? u.cardId})</option>)}
        </select>
        <select value={side} onChange={e => setSide(e.target.value as PlayerId)} style={{ ...field, width: 70 }} aria-label="Bando">
          {SIDES.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
        <button type="button" disabled={!cardId} style={small('primary')} onClick={() => p.onEdit({ op: 'add_unit', cardId, playerId: side, to: p.hexKey && !s.board[p.hexKey]?.occupiedBy ? keyToHex(p.hexKey) : null })}>+</button>
      </div>
      <span style={{ fontSize: 11, color: C.textDim }}>Se coloca en el hex seleccionado (si está libre) o en la Reserva.</span>

      <span style={eyebrow}>Dados</span>
      <Row label="Forzados">
        <input value={dice} onChange={e => setDice(e.target.value)} placeholder="p. ej. 9, 9, 1" style={field} />
      </Row>
      <span style={{ fontSize: 11, color: C.textDim }}>Se usan en orden antes que el azar. Quedan {s.sandbox?.dice.length ?? 0}.</span>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <button type="button" style={small('primary')} onClick={() => p.onEdit({ op: 'set_dice', dice: dice.split(/[\s,;]+/).filter(Boolean).map(Number) })}>Guardar dados</button>
        <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12 }}>
          <input type="checkbox" checked={!!s.sandbox?.manualDice} onChange={e => p.onEdit({ op: 'set_dice', manualDice: e.target.checked })} /> Dados a mano
        </label>
      </div>

      <span style={eyebrow}>Activación</span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button type="button" style={small()} onClick={() => p.onEdit({ op: 'reset_activation' })} title="La unidad activa recupera Advance, acción primaria, Commands y carta">Recuperar acciones</button>
        <button type="button" style={small()} onClick={() => p.onEdit({ op: 'end_activation' })}>Terminar activación</button>
        <button type="button" style={small('ghost')} onClick={() => p.onEdit({ op: 'clear_pending' })} title="Cancela ataques, ventanas de Response y elecciones a medias">Cancelar pendientes</button>
      </div>

      <span style={eyebrow}>Partida</span>
      {SIDES.map(x => (
        <Row key={x.id} label={`VP ${x.label}`}>
          <input type="number" min={0} defaultValue={s.players[x.id].vp} key={`${x.id}${s.players[x.id].vp}`}
            onBlur={e => p.onEdit({ op: 'set_vp', playerId: x.id, vp: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} style={field} />
        </Row>
      ))}
      <Row label="Fase">
        <select value={s.phase === 'phase2' ? 'phase2' : 'phase1'} onChange={e => p.onEdit({ op: 'set_phase', phase: e.target.value as 'phase1' | 'phase2' })} style={field}>
          <option value="phase1">Fase 1</option><option value="phase2">Fase 2</option>
        </select>
      </Row>

      <span style={eyebrow}>Escenario</span>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" style={small()} onClick={p.onExport}>Guardar (JSON)</button>
        <label style={{ ...small(), cursor: 'pointer' }}>
          Cargar…<input type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={e => { importFile(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
    </>
  )
}

// ─── CARTAS ───────────────────────────────────────────────────────────────────
function CardsTab(p: Props) {
  const s = p.gameState
  const [side, setSide] = useState<PlayerId>('player1')
  const [demo, setDemo] = useState(false)
  const handSig = s.players[side].tactics.hand.map(c => c.id).join(',')
  const [picked, setPicked] = useState<{ sig: string; ids: string[] } | null>(null)
  const ids = picked?.sig === `${side}|${handSig}` ? picked.ids : s.players[side].tactics.hand.map(c => c.id)
  const set = (next: string[]) => setPicked({ sig: `${side}|${handSig}`, ids: next })
  const list = p.cards.filter(c => demo || c.source !== 'demo')
  return (
    <>
      <div style={{ display: 'flex', gap: 4 }}>
        {SIDES.map(x => <button key={x.id} type="button" onClick={() => setSide(x.id)} style={{ ...small(side === x.id ? 'primary' : 'subtle'), flex: 1 }}>Mano {x.label}</button>)}
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" style={small()} onClick={() => set(list.filter(c => c.source !== 'demo').map(c => c.cardId))}>Todas</button>
        <button type="button" style={small()} onClick={() => set([])}>Ninguna</button>
        <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12 }}><input type="checkbox" checked={demo} onChange={e => setDemo(e.target.checked)} /> Demo</label>
        <button type="button" style={{ ...small('primary'), marginLeft: 'auto' }} onClick={() => p.onEdit({ op: 'set_hand', playerId: side, cardIds: ids })}>Guardar ({ids.length})</button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {list.map(c => (
          <label key={c.cardId} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 12 }} title={c.effect}>
            <input type="checkbox" checked={ids.includes(c.cardId)} onChange={e => set(e.target.checked ? [...ids, c.cardId] : ids.filter(x => x !== c.cardId))} />
            <span>{c.name}</span>
            <span style={{ color: c.type === 'response' ? C.response : c.type === 'attack' ? C.attack : C.command, fontSize: 10.5 }}>{c.type}</span>
            {c.signature && <span style={{ color: C.textDim, fontSize: 10.5 }}>{c.signature}</span>}
          </label>
        ))}
      </div>
    </>
  )
}
