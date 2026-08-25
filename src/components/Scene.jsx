import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Environment,
  Lightformer,
  OrbitControls,
  PerspectiveCamera,
} from '@react-three/drei'
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing'
import gsap from 'gsap'
import * as THREE from 'three'
import Prism from './Prism'
import VolumetricBeam from './VolumetricBeam'
import DispersionRibbon from './DispersionRibbon'
import ContactFlare from './ContactFlare'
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
/**
 * Static yaw so the extruded side face reads in ¾ view (not animated).
 * Steep enough that the prism shows real depth rather than a flat triangle —
 * the entry beam and trace derive from this, so they follow automatically.
 */
const PRISM_YAW_DEG = 24
const PRISM_YAW_RAD = THREE.MathUtils.degToRad(PRISM_YAW_DEG)
const PRISM_ROTATION = [0, PRISM_YAW_RAD, 0]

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

/**
 * Lift (° about world Z) applied to the traced mean exit direction so the
 * ribbon sweeps up-and-right out of frame like the reference hero, instead of
 * dropping below the prism the way the raw refraction does.
 */
const RIBBON_LIFT_DEG = 71

/** Ribbon geometry — long and wide enough to run off the top-right of frame. */
const RIBBON_LENGTH = 15
const RIBBON_WIDTH = 11
const RIBBON_START_WIDTH_RATIO = 0.045
const RIBBON_WIDEN_POWER = 0.78
const RIBBON_INTENSITY = 0.5

/** Entry beam — thin and understated, per the reference. */
const ENTRY_BEAM_RADIUS = 0.028
const ENTRY_BEAM_OPACITY = 0.5
const ENTRY_CORE_OPACITY = 0.85

/** DEBUG: set true to hold beams at full scale (bypasses the GSAP intro). */
const DEBUG_BYPASS_GSAP = false

/**
 * Collapse the traced per-wavelength exits into the single ribbon the
 * reference shows: one origin at the mean exit point, one direction from the
 * mean exit vector lifted about world Z.
 *
 * The physics still decides where light leaves the glass and which way it
 * bends; the spectral spread itself is rendered as the ribbon's colour ramp
 * rather than as discrete beams.
 */
function buildRibbon(bands) {
  if (!bands?.length) return null

  const start = bands
    .reduce((acc, band) => acc.add(band.exitPoint), new THREE.Vector3())
    .multiplyScalar(1 / bands.length)

  const direction = bands
    .reduce((acc, band) => acc.add(band.exitDirection), new THREE.Vector3())
    .normalize()
    .applyAxisAngle(Z_AXIS, THREE.MathUtils.degToRad(RIBBON_LIFT_DEG))
    .normalize()

  return { start, direction }
}

/** Large BackSide sphere — near-black centre → slightly cooler rim vignette. */
function GradientBackdrop() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uCenter: { value: new THREE.Color('#060608') },
          uEdge: { value: new THREE.Color('#000000') },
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
            float t = smoothstep(0.05, 0.9, radial * 0.8 + abs(vDir.y) * 0.5);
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
  const ribbonRef = useRef(null)
  const entryFlareRef = useRef(null)
  const exitFlareRef = useRef(null)
  const introPlayedRef = useRef(false)
  const [trace, setTrace] = useState(null)

  const cameraRefCallback = useMemo(
    () => (cam) => {
      if (cam) cam.lookAt(0, 0, 0)
    },
    [],
  )

  useLayoutEffect(() => {
    const mesh = prismRef.current
    if (!mesh) return
    setTrace(tracePrismDispersion(mesh, BEAM_ORIGIN, BEAM_DIRECTION))
  }, [])

  const entryLength = useMemo(() => {
    if (!trace?.entryPoint) return 0
    return BEAM_ORIGIN.distanceTo(trace.entryPoint)
  }, [trace])

  const ribbon = useMemo(() => buildRibbon(trace?.bands), [trace])

  useEffect(() => {
    if (introPlayedRef.current) return
    if (!trace?.entryPoint || !ribbon) return

    const entry = entryBeamRef.current
    const ribbonNode = ribbonRef.current
    const entryFlare = entryFlareRef.current
    const exitFlare = exitFlareRef.current

    if (DEBUG_BYPASS_GSAP) {
      introPlayedRef.current = true
      if (entry) entry.scale.y = 1
      if (ribbonNode) ribbonNode.scale.y = 1
      if (entryFlare) entryFlare.scale.setScalar(1)
      if (exitFlare) exitFlare.scale.setScalar(1)
      return
    }

    if (!entry || !ribbonNode || !entryFlare || !exitFlare) return
    introPlayedRef.current = true

    // Play once: beam arrives → strikes the glass → ribbon unfurls → hold.
    // Each flare lands with the light that causes it, never before.
    const tl = gsap.timeline()

    tl.set(entry.scale, { y: 0 })
    tl.set(ribbonNode.scale, { y: 0 }, 0)
    tl.set(entryFlare.scale, { x: 0, y: 0, z: 0 }, 0)
    tl.set(exitFlare.scale, { x: 0, y: 0, z: 0 }, 0)

    tl.to(entry.scale, { y: 1, duration: 1.0, ease: 'power2.out' })
    tl.to(
      entryFlare.scale,
      { x: 1, y: 1, z: 1, duration: 0.45, ease: 'back.out(2)' },
      '-=0.12',
    )
    tl.to(
      ribbonNode.scale,
      { y: 1, duration: 1.6, ease: 'power3.out' },
      '-=0.25',
    )
    tl.to(
      exitFlare.scale,
      { x: 1, y: 1, z: 1, duration: 0.7, ease: 'power2.out' },
      '<0.05',
    )

    return () => {
      tl.kill()
    }
  }, [trace, ribbon])

  return (
    <>
      <color attach="background" args={['#000000']} />
      <GradientBackdrop />
      {/* ¾ view — prism sits left of centre so the ribbon owns the right side */}
      <PerspectiveCamera
        makeDefault
        position={[2.6, 1.1, 6.2]}
        fov={46}
        ref={cameraRefCallback}
      />

      {/*
        Rim-lit from behind/above so the prism's facet edges read as bright
        lines against the black backdrop — the body stays dark, the edges glow.
      */}
      <ambientLight intensity={0.1} />
      <directionalLight position={[-4, 3, -5]} intensity={0.9} color="#cfe2ff" />
      <directionalLight position={[5, 2, -4]} intensity={0.6} color="#ffd9c2" />

      {/*
        Procedural env rig instead of a preset HDRI: the preset fetches from a
        CDN and silently yields no env map here, which renders a transmissive
        prism pure black. These lightformers are what the glass actually
        reflects, so they double as the prism's edge highlights.
      */}
      <Environment resolution={256}>
        <color attach="background" args={['#000000']} />
        {/*
          Key rim from behind-left. Its angle is load-bearing: swing it further
          left and the flat entry face mirrors it straight down the lens and
          blows out; pull it overhead and the prism goes black. This position
          lights the facet edges while leaving the faces dark.
        */}
        <Lightformer
          intensity={1.6}
          color="#dcebff"
          position={[-5, 3, -6]}
          scale={[7, 7, 1]}
        />
        {/* Grazing light picking out the extruded side so it reads as a solid */}
        <Lightformer
          intensity={0.9}
          color="#b9d4ff"
          position={[-2.5, 0.5, 3.5]}
          scale={[3, 3, 1]}
        />
        {/* Warm counter-rim so the lower-right facets pick up amber */}
        <Lightformer
          intensity={1.1}
          color="#ffc79a"
          position={[6, -1, -3]}
          scale={[6, 6, 1]}
        />
        {/* Cool fill from camera side keeps the body from going fully black */}
        <Lightformer
          intensity={0.45}
          color="#5566aa"
          position={[3, 2, 6]}
          scale={[10, 10, 1]}
        />
        {/* Narrow strip lights read as crisp specular lines along the edges */}
        <Lightformer
          intensity={3}
          color="#ffffff"
          position={[0, 5, -2]}
          scale={[8, 0.25, 1]}
        />
        <Lightformer
          intensity={2.2}
          color="#9fe8ff"
          position={[-2, -4, 1]}
          scale={[6, 0.2, 1]}
        />
        {/* Spectral glints — the coloured sparks along the ref's facet edges */}
        <Lightformer
          intensity={2.6}
          color="#ff5ec4"
          position={[2.5, -2, 2]}
          scale={[3, 0.18, 1]}
        />
        <Lightformer
          intensity={2.4}
          color="#3fd8ff"
          position={[-3, 1.5, 2.5]}
          scale={[3, 0.18, 1]}
        />
        <Lightformer
          intensity={2}
          color="#ffa24d"
          position={[1.5, -3.2, -1]}
          scale={[2.5, 0.16, 1]}
        />
      </Environment>
      <OrbitControls target={[0.9, 0.1, 0]} enableZoom={false} enablePan={false} />

      <Prism ref={prismRef} rotation={PRISM_ROTATION} />

      {trace?.entryPoint && (
        <>
          <VolumetricBeam
            ref={entryBeamRef}
            start={BEAM_ORIGIN}
            direction={BEAM_DIRECTION}
            length={entryLength}
            radius={ENTRY_BEAM_RADIUS}
            color="#eef4ff"
            opacity={ENTRY_BEAM_OPACITY}
            coreOpacity={ENTRY_CORE_OPACITY}
          />
          <ContactFlare
            ref={entryFlareRef}
            position={trace.entryPoint}
            size={0.45}
            intensity={0.75}
          />
        </>
      )}

      {ribbon && (
        <>
          {/* Hot spot where the ribbon leaves the glass — ties the two together */}
          <ContactFlare
            ref={exitFlareRef}
            position={ribbon.start}
            size={1.5}
            color="#fff0e2"
            intensity={0.42}
            streak={0}
            softness={2.4}
          />
          <DispersionRibbon
            ref={ribbonRef}
            start={ribbon.start}
            direction={ribbon.direction}
            length={RIBBON_LENGTH}
            width={RIBBON_WIDTH}
            startWidthRatio={RIBBON_START_WIDTH_RATIO}
            widenPower={RIBBON_WIDEN_POWER}
            intensity={RIBBON_INTENSITY}
            noiseSeed={2.4}
          />
        </>
      )}

      <EffectComposer>
        <Bloom
          luminanceThreshold={0.08}
          luminanceSmoothing={0.9}
          intensity={2.4}
          mipmapBlur
          radius={0.85}
        />
        <ChromaticAberrationPass offsetPx={1.2} />
        <Vignette eskil={false} offset={0.28} darkness={0.85} />
        <FilmGrainPass opacity={0.02} />
      </EffectComposer>
    </>
  )
}
