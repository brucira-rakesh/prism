/**
 * One-shot Node script: build the same prism mesh as Prism.jsx and sweep entry angles.
 * Run: node scripts/find-entry-angle.mjs
 */
import * as THREE from 'three'
import { findWorkingEntryAngle } from '../src/physics/raytracer.js'

function createPrismGeometry() {
  const shape = new THREE.Shape()
  shape.moveTo(-0.7, -0.404)
  shape.lineTo(0.7, -0.404)
  shape.lineTo(0, 0.808)
  shape.closePath()

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 1.1,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 3,
  })
  geometry.center()
  return geometry
}

const mesh = new THREE.Mesh(
  createPrismGeometry(),
  new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
)
mesh.scale.setScalar(1.1)
mesh.updateMatrixWorld(true)

mesh.geometry.computeBoundingBox()
const box = mesh.geometry.boundingBox
console.log(
  `[geom] local AABB min.y=${box.min.y.toFixed(4)} max.y=${box.max.y.toFixed(4)} (world bottom=${(box.min.y * 1.1).toFixed(4)})`,
)

const positive = findWorkingEntryAngle(mesh, {
  minDeg: 5,
  maxDeg: 45,
  stepDeg: 1,
  minMarginDeg: 4,
})
const negative = findWorkingEntryAngle(mesh, {
  minDeg: -5,
  maxDeg: -45,
  stepDeg: 1,
  minMarginDeg: 4,
})

const chosen =
  positive.chosenAngleDeg != null && negative.chosenAngleDeg != null
    ? Math.abs(positive.chosenAngleDeg) <= Math.abs(negative.chosenAngleDeg)
      ? positive
      : negative
    : positive.chosenAngleDeg != null
      ? positive
      : negative

console.log(
  JSON.stringify(
    {
      positive: {
        chosenAngleDeg: positive.chosenAngleDeg,
        chosenMarginDeg: positive.chosenMarginDeg,
      },
      negative: {
        chosenAngleDeg: negative.chosenAngleDeg,
        chosenMarginDeg: negative.chosenMarginDeg,
      },
      chosenAngleDeg: chosen.chosenAngleDeg,
      chosenMarginDeg: chosen.chosenMarginDeg,
      note: 'Wire chosenAngleDeg into Scene.jsx as ENTRY_ANGLE_DEG (rotation about Z).',
    },
    null,
    2,
  ),
)
