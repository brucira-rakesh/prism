import { useEffect, useLayoutEffect, useMemo, useRef, useState, Suspense } from 'react'
import {
  ContactShadows,
  Environment,
  Grid,
  OrbitControls,
  PerspectiveCamera,
} from '@react-three/drei'
import { Bloom, DepthOfField, EffectComposer } from '@react-three/postprocessing'
import { useThree } from '@react-three/fiber'
import gsap from 'gsap'
import * as THREE from 'three'
import Prism from './Prism'
import VolumetricBeam from './VolumetricBeam'
import {
  ChromaticAberrationPass,
  FilmGrainPass,
} from './effects/ShaderPasses'
import { tracePrismDispersion } from '../physics/raytracer'

/**
 * Entry incidence from findWorkingEntryAngle() sweep (minMarginDeg=4):
 * smallest angle where all 7 bands transmit — 28° (violet margin ≈ 4.4°).
 * Run `node scripts/find-entry-angle.mjs` to recompute.
 */
const ENTRY_ANGLE_DEG = 28
const ENTRY_ANGLE_RAD = THREE.MathUtils.degToRad(ENTRY_ANGLE_DEG)
const Y_AXIS = new THREE.Vector3(0, 1, 0)

const BEAM_DIRECTION = new THREE.Vector3(1, 0, 0)
  .applyAxisAngle(Y_AXIS, ENTRY_ANGLE_RAD)
  .normalize()

// Aim through the origin from off-screen along the angled direction
const BEAM_ORIGIN = new THREE.Vector3(0, 0, 0).addScaledVector(BEAM_DIRECTION, -8)

/** Visual fan exaggeration of inter-band chromatic spread (relative to fan mean). */
const SPREAD_MULTIPLIER = 6
/** Safety cap on exaggerated relative deviation (should rarely bind). */
const MAX_SPREAD_DEG = 30

const DISPERSED_BEAM_LENGTH = 6

/** DEBUG: set false to re-enable GSAP beam scale animation */
const DEBUG_BYPASS_GSAP = false
/** DEV-only axes at exit points (position already verified). */
const DEBUG_SHOW_EXIT_AXES = false

/**
 * Exaggerate each band's deviation from the fan's mean exit direction.
 * Preserves violet↔red ordering and which side of the mean each color sits on.
 * exitPoint is unchanged; only exitDirection is replaced.
 */
function exaggerateBandSpread(bands, multiplier = SPREAD_MULTIPLIER) {
  if (!bands.length) return bands

  const maxSpreadRad = THREE.MathUtils.degToRad(MAX_SPREAD_DEG)

  const meanDirection = bands
    .reduce((acc, band) => acc.add(band.exitDirection), new THREE.Vector3())
    .normalize()

  const rows = []

  const result = bands.map((band) => {
    const exit = band.exitDirection.clone().normalize()
    const axis = new THREE.Vector3().crossVectors(meanDirection, exit)
    const axisLen = axis.length()

    if (axisLen < 1e-6) {
      rows.push({
        name: band.name,
        relativeDeg: 0,
        exaggeratedDeg: 0,
        clamped: false,
        meanDot: +meanDirection.dot(exit).toFixed(4),
        dir: exit.toArray().map((v) => +v.toFixed(4)),
      })
      return { ...band, exitDirection: exit }
    }

    axis.multiplyScalar(1 / axisLen)
    const relativeRad = meanDirection.angleTo(exit)
    const relativeDeg = THREE.MathUtils.radToDeg(relativeRad)
    const unclampedRad = relativeRad * multiplier
    const exaggeratedRad = Math.min(unclampedRad, maxSpreadRad)
    const exaggeratedDeg = THREE.MathUtils.radToDeg(exaggeratedRad)

    const exaggerated = meanDirection
      .clone()
      .applyAxisAngle(axis, exaggeratedRad)
      .normalize()

    rows.push({
      name: band.name,
      relativeDeg: +relativeDeg.toFixed(3),
      exaggeratedDeg: +exaggeratedDeg.toFixed(3),
      clamped: unclampedRad > maxSpreadRad,
      meanDot: +meanDirection.dot(exaggerated).toFixed(4),
      dir: exaggerated.toArray().map((v) => +v.toFixed(4)),
    })

    return { ...band, exitDirection: exaggerated }
  })

  console.log(
    `[spread] meanDirection=[${meanDirection
      .toArray()
      .map((v) => v.toFixed(4))
      .join(',')}] SPREAD_MULTIPLIER=${multiplier} MAX_SPREAD_DEG=${MAX_SPREAD_DEG}`,
  )
  console.table(rows)

  return result
}

function RendererDebugProbe() {
  const gl = useThree((s) => s.gl)

  useEffect(() => {
    console.log(
      `[debug] toneMappingExposure=${gl.toneMappingExposure} toneMapping=${gl.toneMapping} (ACESFilmic=${THREE.ACESFilmicToneMapping})`,
    )
  }, [gl])

  return null
}

/** Large BackSide sphere — white center → soft cool-gray rim vignette. */
function GradientBackdrop() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uCenter: { value: new THREE.Color('#ffffff') },
          uEdge: { value: new THREE.Color('#eef0f5') },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uCenter;
          uniform vec3 uEdge;
          varying vec3 vDir;

          void main() {
            float radial = length(vDir.xz);
            float t = smoothstep(0.15, 0.95, radial * 0.85 + abs(vDir.y) * 0.4);
            gl_FragColor = vec4(mix(uCenter, uEdge, t), 1.0);
          }
        `,
      }),
    [],
  )

  return (
    <mesh scale={80} frustumCulled={false}>
      <sphereGeometry args={[1, 32, 24]} />
      <primitive object={material} attach="material" />
    </mesh>
  )
}

export default function Scene() {
  const prismRef = useRef(null)
  const entryBeamRef = useRef(null)
  const dispersedBeamRefs = useRef({})
  const [trace, setTrace] = useState(null)

  useLayoutEffect(() => {
    const mesh = prismRef.current
    if (!mesh) return

    const result = tracePrismDispersion(mesh, BEAM_ORIGIN, BEAM_DIRECTION)
    result.bands = exaggerateBandSpread(result.bands, SPREAD_MULTIPLIER)
    console.log(
      `[debug] trace result entry=${JSON.stringify(result.entryPoint?.toArray?.() ?? null)} bands=${result.bands?.length} names=${result.bands?.map((b) => b.name).join(',')} entryAngleDeg=${ENTRY_ANGLE_DEG} spread×${SPREAD_MULTIPLIER}`,
    )
    setTrace(result)
  }, [])

  const entryLength = useMemo(() => {
    if (!trace?.entryPoint) return 0
    return BEAM_ORIGIN.distanceTo(trace.entryPoint)
  }, [trace])

  useEffect(() => {
    if (!trace?.entryPoint) return

    const entry = entryBeamRef.current
    const dispersed = (trace.bands ?? [])
      .map((band) => dispersedBeamRefs.current[band.name])
      .filter(Boolean)

    const dispersedStatus = (trace.bands ?? []).map((band) => {
      const mesh = dispersedBeamRefs.current[band.name] ?? null
      return `${band.name}:${mesh ? 'OK' : 'NULL'}`
    })
    console.log(
      `[debug] GSAP setup — entryBeamRef=${entry ? 'OK' : 'NULL'} dispersed=[${dispersedStatus.join(', ')}] count=${dispersed.length}/${trace.bands?.length}`,
    )

    if (DEBUG_BYPASS_GSAP) {
      console.log('[debug] GSAP bypassed — beam scale.y hardcoded to 1 in VolumetricBeam')
      return
    }

    if (!entry) return

    // Play once: grow entry → fan dispersed beams → hold at final state
    const tl = gsap.timeline()

    // Initial zero-scale only (timeline start) — not replayed
    tl.set(entry.scale, { y: 0 })
    tl.to(entry.scale, { y: 1, duration: 1.1, ease: 'power2.out' })

    if (dispersed.length > 0) {
      tl.set(
        dispersed.map((mesh) => mesh.scale),
        { y: 0 },
        0,
      )
      tl.to(
        dispersed.map((mesh) => mesh.scale),
        { y: 1, duration: 0.9, ease: 'power2.out', stagger: 0.04 },
        '-=0.1',
      )
    }

    return () => {
      tl.kill()
    }
  }, [trace])

  return (
    <>
      <RendererDebugProbe />
      <color attach="background" args={['#ffffff']} />
      <GradientBackdrop />
      <PerspectiveCamera
        makeDefault
        position={[4, 2.5, 7]}
        fov={45}
        ref={(cam) => cam?.lookAt(0, 0, 0)}
      />

      {/* Temporary scene lights to test Environment-only lighting */}
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 5, 5]} intensity={1.2} />

      <Suspense fallback={null}>
        <Environment preset="studio" />
      </Suspense>
      <OrbitControls
        target={[0, 0, 0]}
        autoRotate
        autoRotateSpeed={0.6}
        enableZoom={false}
        enablePan={false}
      />

      <Prism ref={prismRef} />

      <Grid
        position={[0, -1.1, 0]}
        args={[20, 20]}
        cellSize={0.5}
        cellThickness={0.7}
        cellColor="#d8d8e0"
        sectionSize={2}
        sectionThickness={1.2}
        sectionColor="#b0b0c0"
        fadeDistance={15}
        fadeStrength={0.85}
        infiniteGrid
      />
      <ContactShadows
        position={[0, -1.05, 0]}
        opacity={0.55}
        blur={2}
        resolution={512}
        scale={10}
      />

      {trace?.entryPoint && (
        <VolumetricBeam
          ref={entryBeamRef}
          start={BEAM_ORIGIN}
          direction={BEAM_DIRECTION}
          length={entryLength}
          color="#6b6e78"
        />
      )}

      {trace?.bands.map((band) => (
        <group key={band.name}>
          {DEBUG_SHOW_EXIT_AXES && (
            <axesHelper args={[2]} position={band.exitPoint.toArray()} />
          )}
          <VolumetricBeam
            ref={(mesh) => {
              if (mesh) dispersedBeamRefs.current[band.name] = mesh
              else delete dispersedBeamRefs.current[band.name]
            }}
            start={band.exitPoint}
            direction={band.exitDirection}
            length={DISPERSED_BEAM_LENGTH}
            color={band.displayHex}
          />
        </group>
      ))}

      <EffectComposer>
        <DepthOfField focusDistance={0.02} focalLength={0.05} bokehScale={1.5} />
        <Bloom luminanceThreshold={0.85} luminanceSmoothing={0.9} intensity={0.3} />
        <ChromaticAberrationPass offsetPx={1.5} />
        <FilmGrainPass opacity={0.025} />
      </EffectComposer>
    </>
  )
}
