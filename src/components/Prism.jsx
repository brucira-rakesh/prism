import { forwardRef, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * Cross-section triangle (XY), extruded along Z, then reoriented so:
 * - one flat face points toward -X (light entry)
 * - the opposite vertex points toward +X (light exit)
 * - extrusion axis becomes +Y (prism stands upright)
 */
function createPrismGeometry() {
  const shape = new THREE.Shape()
  shape.moveTo(-1, -0.6)
  shape.lineTo(1, -0.6)
  shape.lineTo(0, 0.8)
  shape.closePath()

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 2,
    bevelEnabled: false,
  })
  geometry.center()

  // Stand the prism up: extrusion (Z) → Y
  geometry.rotateX(-Math.PI / 2)

  // After rotateX, the base face normals point +Z and the tip toward -Z.
  // Rotate around Y so the flat base faces -X and the tip faces +X.
  geometry.rotateY(-Math.PI / 2)

  return geometry
}

const DEFAULT_ROTATION = [0, 0, 0]

const Prism = forwardRef(function Prism(
  { position = [0, 0, 0], rotation = DEFAULT_ROTATION },
  ref,
) {
  const meshRef = useRef(null)
  const geometry = useMemo(() => createPrismGeometry(), [])

  useFrame((_, delta) => {
    if (meshRef.current) {
      meshRef.current.rotation.y += delta * 0.05
    }
  })

  return (
    <mesh
      ref={(node) => {
        meshRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      }}
      position={position}
      rotation={rotation}
      geometry={geometry}
    >
      <meshPhysicalMaterial
        color="white"
        transmission={1}
        roughness={0.05}
        ior={1.5}
        thickness={1}
        envMapIntensity={1.2}
        clearcoat={0.3}
      />
    </mesh>
  )
})

export default Prism
