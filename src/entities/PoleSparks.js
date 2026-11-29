/**
 * PoleSparks — the burst of sparks a refused pole throws (ruled 2026-11-28,
 * the designer: "the rod bounces off the open gate and there are sparks. In
 * the gate, just sparks without the rod becoming visible"). Drawn by
 * entities/PoleLook in its own scene (main view only, over the main view's
 * depth: a door's panel in front of them still hides them, so a burst off a
 * gate's face flies back toward the eye, never into it).
 *
 * ONE draw: a THREE.Points cloud whose every spark is placed in its vertex
 * shader from the time since the burst (flung out, slowed by drag, falling),
 * so a frame writes four uniforms and a burst rewrites SPARK_COUNT
 * directions — nothing allocated. Its one ShaderMaterial is shared by every
 * PoleSparks and by ShaderPrewarm's stand-in (`sparkStandIn`): warmed behind
 * the StartGate, never disposed.
 *
 * Two kinds of burst:
 *  - `at(point, nx, nz)` — off a gate's face (world space), flung back out
 *    of the face (normal nx, nz) with an upward bias;
 *  - `atHand()` — from the hand, in camera space (the pole stays in it): a
 *    smaller, slower fizzle just inside the lower right of the view.
 */
import * as THREE from 'three';

// --- Tunables (the designer's) -------------------------------------------
export const SPARK_COUNT = 18;
// Linear rgb: a hot gold; each spark's core runs to white while it is young
export const SPARK_COLOUR = Object.freeze([1.0, 0.62, 0.22]);
export const SPARKS = Object.freeze({
  // Off a gate's face (world units, seconds)
  gate: Object.freeze({ life: 0.42, speed: 3.2, drag: 5, gravity: 7, size: 0.05 }),
  // From the hand (camera-space units: the burst sits ~0.45 from the eye)
  hand: Object.freeze({ life: 0.32, speed: 0.55, drag: 6, gravity: 0.9, size: 0.009 }),
});
// How wide a gate burst fans out of the face (0 = all along the normal)
const GATE_SPREAD = 0.9;
// ...and how much it leans up
const GATE_LIFT = 0.45;
// The hand burst: where (camera space: x right, y up, -z ahead — just
// inside the lower right of the view, where the pole leaves the hand) and
// which way it sprays (up and ahead, wide)
export const HAND_SPARK_AT = Object.freeze({ x: 0.2, y: -0.19, z: -0.45 });
const HAND_TOWARD = Object.freeze({ x: -0.3, y: 0.8, z: -0.5 });
const HAND_SPREAD = 1.1;
// Each spark's own share of the burst's speed and life
const SPEED_SHARE = [0.4, 1];
const LIFE_SHARE = [0.55, 1];
// -------------------------------------------------------------------------

const VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uLife;
  uniform float uSpeed;
  uniform float uDrag;
  uniform vec3 uGravity;
  uniform vec3 uOrigin;
  uniform float uSize;
  uniform float uPixelScale;
  attribute vec2 aSeed;
  varying float vHeat;
  #include <common>
  #include <clipping_planes_pars_vertex>
  void main() {
    float life = uLife * aSeed.y;
    float t = min(uTime, life);
    float k = t / life;
    // Flung out at its speed, slowed by drag, falling
    float flung = (1.0 - exp(-uDrag * t)) / uDrag;
    vec3 p = uOrigin + position * (uSpeed * aSeed.x * flung) + 0.5 * uGravity * t * t;
    vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
    vHeat = 1.0 - k;
    float size = uSize * uPixelScale / max(-mvPosition.z, 1e-3);
    gl_PointSize = uTime < life ? max(1.5, size * (0.5 + 0.5 * vHeat)) : 0.0;
    gl_Position = projectionMatrix * mvPosition;
    #include <clipping_planes_vertex>
  }
`;

// A soft round spark, white-hot while young, its colour as it cools
const FRAGMENT = /* glsl */ `
  uniform vec3 uColour;
  varying float vHeat;
  #include <common>
  #include <clipping_planes_pars_fragment>
  void main() {
    #include <clipping_planes_fragment>
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(c, c);
    if (r2 > 1.0) discard;
    float core = 1.0 - r2;
    vec3 col = mix(uColour, vec3(1.0), core * vHeat * 0.85);
    gl_FragColor = vec4(col, core * vHeat);
    #include <tonemapping_fragment>
    #include <encodings_fragment>
  }
`;

const uniforms = {
  uTime: { value: 1e3 }, // long past: nothing shows
  uLife: { value: SPARKS.gate.life },
  uSpeed: { value: SPARKS.gate.speed },
  uDrag: { value: SPARKS.gate.drag },
  uGravity: { value: new THREE.Vector3(0, -SPARKS.gate.gravity, 0) },
  uOrigin: { value: new THREE.Vector3() },
  uSize: { value: SPARKS.gate.size },
  uPixelScale: { value: 600 },
  uColour: { value: new THREE.Vector3(...SPARK_COLOUR) },
};

// Additive, never writing depth; front-sided (points have no side)
const SPARK_MATERIAL = new THREE.ShaderMaterial({
  uniforms,
  vertexShader: VERTEX,
  fragmentShader: FRAGMENT,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  clipping: true,
});
SPARK_MATERIAL.userData.shared = true;

/** A spark cloud's geometry: a direction (`position`) and a seed per spark. */
function sparkGeometry() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(new Float32Array(SPARK_COUNT * 3), 3)
  );
  geometry.setAttribute(
    'aSeed',
    new THREE.Float32BufferAttribute(new Float32Array(SPARK_COUNT * 2), 2)
  );
  return geometry;
}

/** ShaderPrewarm's stand-in: a spark cloud in the very material sparks draw with. */
export function sparkStandIn() {
  const points = new THREE.Points(sparkGeometry(), SPARK_MATERIAL);
  points.frustumCulled = false;
  return points;
}

const between = ([lo, hi]) => lo + (hi - lo) * Math.random();

class PoleSparks {
  constructor() {
    this.object = new THREE.Points(sparkGeometry(), SPARK_MATERIAL);
    // Sparks fly past any bounds the directions would give
    this.object.frustumCulled = false;
    this.object.visible = false;
    this._t = Infinity; // seconds since the burst
    this._life = 0;
    this._kind = null; // 'gate' | 'hand'
    this._origin = { x: 0, y: 0, z: 0 };
    this.bursts = 0; // bursts thrown so far (tests, debugging)
    this._size = new THREE.Vector2();
  }

  /** Are sparks in the air now? */
  get live() {
    return this._t < this._life;
  }

  /** The live burst's kind: 'gate', 'hand' or null. */
  get kind() {
    return this.live ? this._kind : null;
  }

  /** Where the live burst started (world for 'gate', camera space for 'hand'). */
  get origin() {
    return this._origin;
  }

  /**
   * Sparks off a gate's face at `point` (world), flung back out along its
   * outward normal (nx, 0, nz).
   */
  at(point, nx, nz) {
    this._burst('gate', point, nx, GATE_LIFT, nz, GATE_SPREAD);
  }

  /** Sparks from the hand (the pole stays in it). */
  atHand() {
    this._burst('hand', HAND_SPARK_AT, HAND_TOWARD.x, HAND_TOWARD.y, HAND_TOWARD.z, HAND_SPREAD);
  }

  _burst(kind, origin, ax, ay, az, spread) {
    const look = SPARKS[kind];
    this._kind = kind;
    this._t = 0;
    this._life = look.life;
    this._origin.x = origin.x;
    this._origin.y = origin.y;
    this._origin.z = origin.z;
    this.bursts += 1;
    const { position, aSeed } = this.object.geometry.attributes;
    const axis = Math.hypot(ax, ay, az) || 1;
    for (let i = 0; i < SPARK_COUNT; i += 1) {
      // Around the axis, spread by a random unit vector
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const ring = Math.sqrt(1 - u * u);
      let x = ax / axis + spread * ring * Math.cos(theta);
      let y = ay / axis + spread * u;
      let z = az / axis + spread * ring * Math.sin(theta);
      const length = Math.hypot(x, y, z) || 1;
      x /= length;
      y /= length;
      z /= length;
      position.array[i * 3] = x;
      position.array[i * 3 + 1] = y;
      position.array[i * 3 + 2] = z;
      aSeed.array[i * 2] = between(SPEED_SHARE);
      aSeed.array[i * 2 + 1] = between(LIFE_SHARE);
    }
    position.needsUpdate = true;
    aSeed.needsUpdate = true;
  }

  /** Advance the burst. @param {number} deltaTime - seconds */
  update(deltaTime) {
    if (this._t < this._life) this._t += Math.max(0, deltaTime);
  }

  /** None in the air (a new world, a crossing). */
  clear() {
    this._t = Infinity;
    this.object.visible = false;
  }

  /**
   * Ready the cloud to draw this frame for an eye at `camera` (PoleLook,
   * before it renders): a hand burst rides with the camera.
   * @param {THREE.Camera} camera
   * @param {THREE.WebGLRenderer} renderer
   */
  place(camera, renderer) {
    this.object.visible = this.live;
    if (!this.object.visible) return;
    const look = SPARKS[this._kind];
    if (this._kind === 'hand') {
      camera.matrixWorld.decompose(this.object.position, this.object.quaternion, this.object.scale);
    } else {
      this.object.position.set(0, 0, 0);
      this.object.quaternion.set(0, 0, 0, 1);
      this.object.scale.set(1, 1, 1);
    }
    uniforms.uTime.value = this._t;
    uniforms.uLife.value = look.life;
    uniforms.uSpeed.value = look.speed;
    uniforms.uDrag.value = look.drag;
    uniforms.uGravity.value.set(0, -look.gravity, 0);
    uniforms.uOrigin.value.set(this._origin.x, this._origin.y, this._origin.z);
    uniforms.uSize.value = look.size;
    // Pixels per unit at unit depth (gl_PointSize is in pixels)
    const height = renderer.getDrawingBufferSize
      ? renderer.getDrawingBufferSize(this._size).y
      : 600;
    const fov = ((camera.fov || 75) * Math.PI) / 180;
    uniforms.uPixelScale.value = height / (2 * Math.tan(fov / 2));
  }
}

export default PoleSparks;
