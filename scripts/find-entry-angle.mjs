/**
 * One-shot Node script: build the same prism mesh as Prism.jsx and sweep entry angles.
 * Run: node scripts/find-entry-angle.mjs
 */
import * as THREE from 'three'
import { findWorkingEntryAngle } from '../src/physics/raytracer.js'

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
  geometry.rotateX(-Math.PI / 2)
  geometry.rotateY(-Math.PI / 2)
  return geometry
}

const mesh = new THREE.Mesh(
  createPrismGeometry(),
  new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
)
mesh.updateMatrixWorld(true)

const result = findWorkingEntryAngle(mesh, {
  minDeg: 5,
  maxDeg: 45,
  stepDeg: 1,
  minMarginDeg: 4,
})

console.log(
  JSON.stringify(
    {
      chosenAngleDeg: result.chosenAngleDeg,
      chosenMarginDeg: result.chosenMarginDeg,
      note: 'Wire this into Scene.jsx as ENTRY_ANGLE_DEG',
    },
    null,
    2,
  ),
)
