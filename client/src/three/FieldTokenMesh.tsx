import type { FieldToken } from '../types'
import { hexToWorld } from './hexUtils'
import { C } from '../theme'

const LABEL: Record<FieldToken['kind'], string> = {
  space_mine: 'Space Mine — detona si un enemigo acaba un movimiento en ella o al lado: 2 de daño a cada enemigo',
  fusion_charge: 'Fusion Charge — detona si un enemigo acaba un movimiento en ella o al lado: 1 de daño y Fracture',
  interaction_point: 'Punto de Interacción — la unidad que acabe aquí su movimiento recoge 2 Fusion Charges',
}

interface FieldTokenMeshProps {
  token: FieldToken
  elevation: number
  myPlayerId: string | null
  onClick: () => void
  onHover?: (info: string | null) => void
}

// Fichas del Deluxe Set 01 sobre el tablero: mina (icosaedro), carga (cilindro) y
// Punto de Interacción (anillo dorado). Del color del bando que la colocó.
export function FieldTokenMesh({ token, elevation, myPlayerId, onClick, onHover }: FieldTokenMeshProps) {
  const [x, y, z] = hexToWorld(token.position.q, token.position.r, elevation)
  const color = token.owner === null ? C.amber : token.owner === (myPlayerId ?? 'player1') ? C.ally : C.enemy
  const mine = token.owner === (myPlayerId ?? 'player1')
  const events = {
    onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); onClick() },
    onPointerEnter: (e: { stopPropagation: () => void }) => { e.stopPropagation(); onHover?.(`${token.owner && !mine ? 'Enemiga: ' : ''}${LABEL[token.kind]}`) },
    onPointerLeave: () => onHover?.(null),
  }
  if (token.kind === 'interaction_point') {
    return (
      <mesh position={[x, y + 0.12, z]} rotation={[Math.PI / 2, 0, 0]} {...events}>
        <torusGeometry args={[0.42, 0.07, 8, 6]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.5} metalness={0.7} roughness={0.3} />
      </mesh>
    )
  }
  if (token.kind === 'space_mine') {
    return (
      <mesh castShadow position={[x + 0.3, y + 0.25, z - 0.2]} {...events}>
        <icosahedronGeometry args={[0.2, 0]} />
        <meshStandardMaterial color="#2a2f3a" emissive={color} emissiveIntensity={0.45} metalness={0.8} roughness={0.35} />
      </mesh>
    )
  }
  return (
    <mesh castShadow position={[x + 0.3, y + 0.18, z - 0.2]} {...events}>
      <cylinderGeometry args={[0.16, 0.16, 0.3, 10]} />
      <meshStandardMaterial color="#c9a227" emissive={color} emissiveIntensity={0.5} metalness={0.6} roughness={0.35} />
    </mesh>
  )
}
