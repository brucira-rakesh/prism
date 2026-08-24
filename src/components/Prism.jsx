import { forwardRef, useMemo } from 'react'
import * as THREE from 'three'

/** Extrusion along Z — close to side length so both end caps read as the same triangle. */
const DEPTH = 1.1

/**
 * Triangular prism: true equilateral cross-section in XY (apex up, base down),
 * extruded along Z. Slanted sides are the beam entry/exit faces; ±Z caps face
 * the camera when viewing along Z.
 *
 * Equilateral vertices (side = 1.4):
 *   apex (0, 0.808), base (−0.7, −0.404) / (0.7, −0.404)
 */
function createPrismGeometry() {
  const shape = new THREE.Shape()
  shape.moveTo(-0.7, -0.404)
  shape.lineTo(0.7, -0.404)
  shape.lineTo(0, 0.808)
  shape.closePath()

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: DEPTH,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 3,
  })
  geometry.center()

  return geometry
}

const DEFAULT_ROTATION = [0, 0, 0]

const Prism = forwardRef(function Prism(
  { position = [0, 0, 0], rotation = DEFAULT_ROTATION },
  ref,
) {
  const geometry = useMemo(() => createPrismGeometry(), [])

  return (
    <mesh
      ref={ref}
      position={position}
      rotation={rotation}
      scale={1.1}
      geometry={geometry}
    >
      <meshPhysicalMaterial
        color="#0c0c10"
        transmission={1}
        transparent
        opacity={0.9}
        roughness={0.015}
        ior={1.5}
        thickness={0.65}
        envMapIntensity={1.75}
        clearcoat={0.55}
        clearcoatRoughness={0.12}
      />
    </mesh>
  )
})

export default Prism
