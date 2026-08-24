import { useEffect, useLayoutEffect, useMemo, useRef, useState, Suspense } from 'react'
import {
  ContactShadows,
  Environment,
  OrbitControls,
  PerspectiveCamera,
} from '@react-three/drei'
import { Bloom, DepthOfField, EffectComposer } from '@react-three/postprocessing'
import { useThree, useFrame } from '@react-three/fiber'
import gsap from 'gsap'
import * as THREE from 'three'
import Prism from './Prism'
import VolumetricBeam from './VolumetricBeam'
import BeamStreak from './BeamStreak'
import {
  ChromaticAberrationPass,
  FilmGrainPass,
} from './effects/ShaderPasses'
import { tracePrismDispersion } from '../physics/raytracer'

/**
 * Entry incidence from findWorkingEntryAngle() re-sweep on the equilateral
 * apex-up prism (slanted faces, beam in XY / rotation about Z, minMarginDeg=4):
 * chosenAngleDeg=7, worstMarginDeg≈4.21°.
 * Run `node scripts/find-entry-angle.mjs` to recompute.
 */
const ENTRY_ANGLE_DEG = 7
const ENTRY_ANGLE_RAD = THREE.MathUtils.degToRad(ENTRY_ANGLE_DEG)
const Z_AXIS = new THREE.Vector3(0, 0, 1)
const Y_AXIS = new THREE.Vector3(0, 1, 0)
/** Must match Prism.jsx mesh scale — aim is in world space. */
const PRISM_SCALE = 1.1
/** Static yaw so the extruded side face reads in ¾ view (not animated). */
const PRISM_YAW_DEG = 18
const PRISM_YAW_RAD = THREE.MathUtils.degToRad(PRISM_YAW_DEG)
const PRISM_ROTATION = [0, PRISM_YAW_RAD, 0]
/** Local AABB min.y after geometry.center() (incl. bevel); world bottom = this × scale */
const PRISM_LOCAL_BOTTOM_Y = -0.638
const PRISM_BOTTOM_Y = PRISM_LOCAL_BOTTOM_Y * PRISM_SCALE

// Local XY incidence, then yaw with the prism so entry still hits the left slant
const BEAM_DIRECTION = new THREE.Vector3(1, 0, 0)
  .applyAxisAngle(Z_AXIS, ENTRY_ANGLE_RAD)
  .applyAxisAngle(Y_AXIS, PRISM_YAW_RAD)
  .normalize()

/**
 * Aim at the lower-left slant near vertical center (left-edge midpoint ≈
 * (−0.35, 0) after center(); slight downward nudge), then yaw with the prism.
 */
const ENTRY_AIM = new THREE.Vector3(-0.35, -0.04, 0)
  .multiplyScalar(PRISM_SCALE)
  .applyAxisAngle(Y_AXIS, PRISM_YAW_RAD)
const BEAM_ORIGIN = ENTRY_AIM.clone().addScaledVector(BEAM_DIRECTION, -8)

/** Visual fan exaggeration of inter-band chromatic spread (relative to fan mean). */
const SPREAD_MULTIPLIER = 4.5
/** Cap on exaggerated deviation from mean — keep near 25–30° for visible separation. */
const MAX_SPREAD_DEG = 28

/** Uniform soft additive energy — same for every band (no luminance gains). */
const BEAM_INTENSITY = 0.28
const ENTRY_BEAM_OPACITY = 0.45
const ENTRY_CORE_OPACITY = 0.5

/** Elevation step (°): small per-band tilt around camera.right (on top of GLOBAL_TILT). */
const ELEVATION_STEP_DEG = 4.5
/** Single fixed lift of the whole fan around camera.right (only global tilt). */
const GLOBAL_TILT_DEG = 65
/** Streak width at 1:1-mapping baseline (not the later 1.5×–2.5× widenings). */
const STREAK_WIDTH_RATIO = 0.4

/**
 * Kept short so the dispersed beam's far end stays in front of the camera —
 * at GLOBAL_TILT_DEG=65 a longer beam (e.g. 9.5) rotates far enough that its
 * tail crosses behind the camera position and the projection breaks.
 */
const DISPERSED_BEAM_LENGTH = 4.5

/** DEBUG: set false to re-enable GSAP beam scale animation */
const DEBUG_BYPASS_GSAP = false
/** DEV-only axes at exit points (position already verified). */
const DEBUG_SHOW_EXIT_AXES = false

/**
 * Planar fan only: exaggerate each band's deviation from the mean exit direction.
 * Elevation is applied later around the camera's local right axis.
 */
function exaggerateBandSpread(bands, multiplier = SPREAD_MULTIPLIER) {
  if (!bands.length) return bands

  const maxSpreadRad = THREE.MathUtils.degToRad(MAX_SPREAD_DEG)

  const meanDirection = bands
    .reduce((acc, band) => acc.add(band.exitDirection), new THREE.Vector3())
    .normalize()

  return bands.map((band, index) => {
    const exit = band.exitDirection.clone().normalize()
    const axis = new THREE.Vector3().crossVectors(meanDirection, exit)
    const axisLen = axis.length()

    let planar = exit

    if (axisLen >= 1e-6) {
      axis.multiplyScalar(1 / axisLen)
      const relativeRad = meanDirection.angleTo(exit)
      const exaggeratedRad = Math.min(relativeRad * multiplier, maxSpreadRad)

      planar = meanDirection
        .clone()
        .applyAxisAngle(axis, exaggeratedRad)
        .normalize()
    }

    // Camera-right elevation: (index−3) so violet (−) lands higher on screen than red (+)
    const elevationDeg = (index - 3) * ELEVATION_STEP_DEG

    return {
      ...band,
      exitDirection: planar.clone(),
      exitDirectionPlanar: planar.clone(),
      elevationDeg,
    }
  })
}

/**
 * Lift the whole fan around camera.right (tiltedMean), then apply each band's
 * relative planar offset + individual elevation — preserves violet↔red order.
 */
function applyCameraElevation(bands, camera) {
  if (!bands?.length || !camera) return bands ?? []

  camera.updateMatrixWorld(true)
  const rightAxis = new THREE.Vector3(1, 0, 0)
    .applyQuaternion(camera.quaternion)
    .normalize()

  const meanDirection = bands
    .reduce(
      (acc, band) =>
        acc.add((band.exitDirectionPlanar ?? band.exitDirection).clone()),
      new THREE.Vector3(),
    )
    .normalize()

  // Axis ⊥ meanDirection, in the plane spanned by mean & camera.right → full GLOBAL_TILT_DEG applies
  const perpAxis = new THREE.Vector3().crossVectors(meanDirection, rightAxis)
  if (perpAxis.lengthSq() < 1e-10) {
    perpAxis.crossVectors(meanDirection, new THREE.Vector3(0, 1, 0))
  }
  perpAxis.normalize()
  const tiltAxis = new THREE.Vector3()
    .crossVectors(perpAxis, meanDirection)
    .normalize()

  // Sign so world-Y increases (less negative / toward upward) — +θ moves along tiltAxis×mean
  const dYdTheta = new THREE.Vector3().crossVectors(tiltAxis, meanDirection).y
  const tiltSign = Math.abs(dYdTheta) < 1e-8 ? 1 : Math.sign(dYdTheta)
  const signedTiltDeg = tiltSign * Math.abs(GLOBAL_TILT_DEG)

  const tiltedMean = meanDirection
    .clone()
    .applyAxisAngle(tiltAxis, THREE.MathUtils.degToRad(signedTiltDeg))
    .normalize()

  return bands.map((band) => {
    const planar = (band.exitDirectionPlanar ?? band.exitDirection)
      .clone()
      .normalize()

    // Existing spread offset relative to mean, rebased onto tiltedMean
    let fromTilted
    if (meanDirection.dot(planar) > 0.999999) {
      fromTilted = tiltedMean.clone()
    } else {
      const q = new THREE.Quaternion().setFromUnitVectors(meanDirection, planar)
      fromTilted = tiltedMean.clone().applyQuaternion(q).normalize()
    }

    const elevationDeg = band.elevationDeg ?? 0
    const elevated = fromTilted
      .clone()
      .applyAxisAngle(rightAxis, THREE.MathUtils.degToRad(elevationDeg))
      .normalize()

    return { ...band, exitDirection: elevated }
  })
}

/**
 * One soft BeamStreak per VIBGYOR band — no grouping/averaging.
 * Each streak uses that band's elevated exitDirection and spectral hex.
 */
function buildBandStreaks(bands) {
  if (!bands?.length) return []

  return bands.map((band, index) => ({
    id: band.name,
    start: band.exitPoint.clone(),
    direction: band.exitDirection.clone().normalize(),
    // Flat spectral color; soft edges come from BeamStreak's feathered shader
    colorA: band.hex,
    colorB: band.hex,
    intensity: BEAM_INTENSITY,
    yOffset: 0,
    widthRatio: STREAK_WIDTH_RATIO,
    noiseSeed: 1.7 + index * 3.1,
    elevationDeg: band.elevationDeg ?? (index - 3) * ELEVATION_STEP_DEG,
  }))
}

/** Large BackSide sphere — near-black center → slightly cooler rim vignette. */
function GradientBackdrop() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uCenter: { value: new THREE.Color('#030303') },
          uEdge: { value: new THREE.Color('#0a0a12') },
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
  const streakRefs = useRef({})
  const elevQuatKeyRef = useRef('')
  const { camera } = useThree()
  const [trace, setTrace] = useState(null)
  const [elevatedBands, setElevatedBands] = useState([])
  const cameraRefCallback = useMemo(
    () => (cam) => {
      if (cam) cam.lookAt(0, 0, 0)
    },
    [],
  )

  useLayoutEffect(() => {
    const mesh = prismRef.current
    if (!mesh) return

    const result = tracePrismDispersion(mesh, BEAM_ORIGIN, BEAM_DIRECTION)
    result.bands = exaggerateBandSpread(result.bands, SPREAD_MULTIPLIER)
    setTrace(result)
    elevQuatKeyRef.current = ''
  }, [])

  // Re-apply elevation around camera.right whenever the view orientation changes
  useFrame(() => {
    if (!trace?.bands?.length || !camera) return
    const q = camera.quaternion
    const key = `${q.x.toFixed(5)}_${q.y.toFixed(5)}_${q.z.toFixed(5)}_${q.w.toFixed(5)}`
    if (key === elevQuatKeyRef.current) return
    elevQuatKeyRef.current = key
    setElevatedBands(applyCameraElevation(trace.bands, camera))
  })

  const entryLength = useMemo(() => {
    if (!trace?.entryPoint) return 0
    return BEAM_ORIGIN.distanceTo(trace.entryPoint)
  }, [trace])

  const streaks = useMemo(
    () => buildBandStreaks(elevatedBands),
    [elevatedBands],
  )

  useEffect(() => {
    if (!trace?.entryPoint || streaks.length === 0) return

    const entry = entryBeamRef.current
    const dispersed = streaks
      .map((s) => streakRefs.current[s.id])
      .filter(Boolean)

    if (DEBUG_BYPASS_GSAP) return
    if (!entry) return

    // Play once: grow entry → fan dispersed streaks → hold at final state
    const tl = gsap.timeline()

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
        { y: 1, duration: 1.0, ease: 'power2.out', stagger: 0.06 },
        '-=0.15',
      )
    }

    return () => {
      tl.kill()
    }
  }, [trace, streaks])

  return (
    <>
      <color attach="background" args={['#030303']} />
      <GradientBackdrop />
      {/* ¾ view — X/Z offset reveals extruded depth; prism yaw matches */}
      <PerspectiveCamera
        makeDefault
        position={[3, 1.5, 5]}
        fov={58}
        ref={cameraRefCallback}
      />

      {/* Temporary scene lights to test Environment-only lighting */}
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 5, 5]} intensity={1.2} />

      <Suspense fallback={null}>
        <Environment preset="studio" />
      </Suspense>
      <OrbitControls
        target={[0, 0, 0]}
        enableZoom={false}
        enablePan={false}
      />

      <Prism ref={prismRef} rotation={PRISM_ROTATION} />

      <ContactShadows
        position={[0, PRISM_BOTTOM_Y, 0]}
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
          color="#f0f4ff"
          opacity={ENTRY_BEAM_OPACITY}
          coreOpacity={ENTRY_CORE_OPACITY}
        />
      )}

      {streaks.map((streak) => (
        <group key={streak.id}>
          {DEBUG_SHOW_EXIT_AXES && (
            <axesHelper args={[2]} position={streak.start.toArray()} />
          )}
          <BeamStreak
            ref={(node) => {
              if (node) streakRefs.current[streak.id] = node
              else delete streakRefs.current[streak.id]
            }}
            start={streak.start}
            direction={streak.direction}
            length={DISPERSED_BEAM_LENGTH}
            colorA={streak.colorA}
            colorB={streak.colorB}
            intensity={streak.intensity}
            yOffset={streak.yOffset}
            widthRatio={streak.widthRatio}
            noiseSeed={streak.noiseSeed}
          />
        </group>
      ))}

      <EffectComposer>
        <DepthOfField focusDistance={0.02} focalLength={0.05} bokehScale={1.5} />
        <Bloom luminanceThreshold={0.35} luminanceSmoothing={0.75} intensity={0.55} />
        <ChromaticAberrationPass offsetPx={1.5} />
        <FilmGrainPass opacity={0.025} />
      </EffectComposer>
    </>
  )
}
