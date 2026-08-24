import { forwardRef, useMemo, useRef } from 'react'
import { shaderMaterial } from '@react-three/drei'
import { extend, useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/** Soft power along beam length. */
const LENGTH_FALLOFF_POWER = 0.5
/** Gentler power across thickness — wide soft vertical edges. */
const WIDTH_FALLOFF_POWER = 0.32
/**
 * Plane thickness as a fraction of length — 1:1-mapping baseline width.
 */
const DEFAULT_WIDTH_RATIO = 0.4
const DEFAULT_INTENSITY = 0.28

const BeamStreakMaterial = shaderMaterial(
  {
    uColorA: new THREE.Color('#0000ff'),
    uColorB: new THREE.Color('#00ffcc'),
    uIntensity: 0.28,
    uTime: 0,
    uNoiseSeed: 0,
  },
  /* glsl */ `
    varying vec2 vUv;

    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  /* glsl */ `
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    uniform float uIntensity;
    uniform float uTime;
    uniform float uNoiseSeed;

    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7)) + uNoiseSeed) * 43758.5453123);
    }

    float valueNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      float a = hash(i);
      float b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0));
      float d = hash(i + vec2(1.0, 1.0));
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 4; i++) {
        v += a * valueNoise(p);
        p = p * 2.15 + 17.0;
        a *= 0.5;
      }
      return v;
    }

    void main() {
      // UV: x = thickness (vertical fill), y = along beam
      vec2 c = vUv - 0.5;
      float along = vUv.y;

      // Multi-scale turbulence warps the thickness axis into a painterly ribbon
      float n1 = fbm(vec2(along * 3.5 + uTime * 0.15, c.x * 2.0 + uNoiseSeed));
      float n2 = fbm(vec2(along * 7.0 - uTime * 0.08, c.x * 4.0 + 3.1));
      float turbulence = (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.28;

      float warpedX = c.x + turbulence * 0.22;
      float widthT = abs(warpedX) * 2.0;

      // Extra-soft vertical edge feather (fills area, not a hard ribbon)
      float widthFade = pow(clamp(1.0 - widthT, 0.0, 1.0), ${WIDTH_FALLOFF_POWER.toFixed(2)});
      // Secondary broader halo so edges dissolve even more
      float widthHalo = pow(clamp(1.0 - widthT * 0.72, 0.0, 1.0), 0.55);
      widthFade = max(widthFade, widthHalo * 0.45);

      // Soft elliptical body (biased softer on thickness axis)
      float elliptical = length(vec2(warpedX * 1.35, c.y * 2.0));
      float radial = pow(clamp(1.0 - elliptical, 0.0, 1.0), ${LENGTH_FALLOFF_POWER.toFixed(2)});

      // Long feather along beam
      float lengthFade = smoothstep(0.0, 0.16, along) * smoothstep(1.0, 0.84, along);
      lengthFade = pow(lengthFade, ${LENGTH_FALLOFF_POWER.toFixed(2)});

      // Area-filling noise — mottled density across the wedge, not a flat sheet
      float fillNoise = fbm(vec2(along * 5.0 + uTime * 0.12, warpedX * 6.0));
      float fill = mix(0.42, 1.0, fillNoise);

      float mask = radial * lengthFade * widthFade * fill;

      float t = smoothstep(0.05, 0.95, along + turbulence * 0.08);
      float shimmer = 0.92 + 0.08 * sin(along * 7.0 + uTime * 1.1 + uNoiseSeed);
      vec3 graded = mix(uColorA, uColorB, t);

      float core = pow(widthFade * lengthFade, 1.45);
      graded = mix(graded, graded * 1.12, core * 0.22);

      vec3 rgb = graded * mask * uIntensity * shimmer;
      gl_FragColor = vec4(rgb, 1.0);
    }
  `,
)

extend({ BeamStreakMaterial })

function toVector3(value) {
  if (value instanceof THREE.Vector3) return value
  return new THREE.Vector3().fromArray(value)
}

const Y_AXIS = new THREE.Vector3(0, 1, 0)

/**
 * Wide, thick additive color streak — painterly wedge fill along a beam axis.
 * Animate via ref.scale.y (same contract as VolumetricBeam).
 *
 * @param {number} [yOffset=0] World-Y nudge so streaks stack into a 2D wedge.
 * @param {number} [widthRatio] Thickness / length (default ~1.0).
 * @param {number} [noiseSeed] Per-streak turbulence phase.
 */
const BeamStreak = forwardRef(function BeamStreak(
  {
    start,
    direction,
    length,
    colorA = '#4b0082',
    colorB = '#00ced1',
    widthRatio = DEFAULT_WIDTH_RATIO,
    intensity = DEFAULT_INTENSITY,
    yOffset = 0,
    noiseSeed = 0,
  },
  ref,
) {
  const matRefs = useRef([])

  const width = Math.max(length * widthRatio, 0.01)

  const planeGeometry = useMemo(() => {
    // More segments across thickness so soft falloff / noise sample cleanly
    const geo = new THREE.PlaneGeometry(width, length, 1, 1)
    geo.translate(0, length / 2, 0)
    return geo
  }, [length, width])

  // Crossed planes so the thick streak reads from more angles
  const crossed = useMemo(
    () => [
      { key: 'a', rotation: [0, 0, 0], renderOrder: 2 },
      { key: 'b', rotation: [0, Math.PI / 2, 0], renderOrder: 3 },
    ],
    [],
  )

  const quaternion = useMemo(() => {
    const dir = toVector3(direction).clone().normalize()
    return new THREE.Quaternion().setFromUnitVectors(Y_AXIS, dir)
  }, [direction])

  const position = useMemo(() => {
    const p = toVector3(start).clone()
    p.y += yOffset
    return p.toArray()
  }, [start, yOffset])

  useFrame((_, delta) => {
    for (const mat of matRefs.current) {
      if (mat) mat.uTime += delta
    }
  })

  if (length <= 0) return null

  return (
    <group position={position} quaternion={quaternion}>
      <group ref={ref} scale={[1, 0, 1]}>
        {crossed.map((plane, index) => (
          <mesh
            key={plane.key}
            geometry={planeGeometry}
            rotation={plane.rotation}
            renderOrder={plane.renderOrder}
            frustumCulled={false}
          >
            <beamStreakMaterial
              ref={(mat) => {
                matRefs.current[index] = mat
              }}
              uColorA={colorA}
              uColorB={colorB}
              uIntensity={intensity}
              uNoiseSeed={noiseSeed + index * 11.3}
              transparent
              depthWrite={false}
              depthTest
              blending={THREE.AdditiveBlending}
              side={THREE.DoubleSide}
              toneMapped={false}
            />
          </mesh>
        ))}
      </group>
    </group>
  )
})

export default BeamStreak
