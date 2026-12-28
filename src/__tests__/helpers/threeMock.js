/**
 * Mock THREE.js module for testing
 */

// three's side constants (three/src/constants.js): FrontSide=0, BackSide=1, DoubleSide=2
const FrontSide = 0;
const BackSide = 1;
const DoubleSide = 2;
// three's blending constants (three/src/constants.js)
const NormalBlending = 1;
const AdditiveBlending = 2;
// Colour-space names (three's values): the pass context tags scene targets
const SRGBColorSpace = 'srgb';
// Texture constants (three's values) the environment's noise texture uses
const RepeatWrapping = 1000;
const LinearFilter = 1006;
const RedFormat = 1028;

/** An object's local transform, as one comparable string. */
const transformOf = (object) => {
  const { position: p, rotation: r, scale: s } = object;
  return `${p.x},${p.y},${p.z}|${r.x},${r.y},${r.z}|${s.x},${s.y},${s.z}`;
};

/**
 * Like three's Object3D.updateMatrixWorld: this object and its whole subtree.
 * The mock has no matrices; it records the local transform each world
 * matrix was derived from (`matrixWorldFrom`), so a test can tell whether an
 * object moved after its last update.
 */
function updateMatrixWorld() {
  if (this.position) this.matrixWorldFrom = transformOf(this);
  for (const child of this.children) child.updateMatrixWorld();
}

/** Like three's Object3D.add: an object has one parent at a time. */
function addChild(parent, child) {
  if (child.parent) child.parent.remove(child);
  child.parent = parent; // eslint-disable-line no-param-reassign
  parent.children.push(child);
}

/** Like three's Object3D.remove. */
function removeChild(parent, child) {
  const idx = parent.children.indexOf(child);
  if (idx === -1) return;
  parent.children.splice(idx, 1);
  child.parent = null; // eslint-disable-line no-param-reassign
}

class Vector3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(v) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }

  add(v) {
    this.x += v.x;
    this.y += v.y;
    this.z += v.z;
    return this;
  }

  addScaledVector(v, s) {
    this.x += v.x * s;
    this.y += v.y * s;
    this.z += v.z * s;
    return this;
  }

  sub(v) {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }

  multiplyScalar(s) {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }

  dot(v) {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }

  length() {
    return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z);
  }

  lengthSq() {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }

  applyQuaternion() {
    return this;
  }

  normalize() {
    const len = Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z);
    if (len > 0) {
      this.x /= len;
      this.y /= len;
      this.z /= len;
    }
    return this;
  }

  // Like three: the matrix's rotation applied to this direction, normalized
  transformDirection(m) {
    const { x, y, z } = this;
    const e = m.elements;
    this.x = e[0] * x + e[4] * y + e[8] * z;
    this.y = e[1] * x + e[5] * y + e[9] * z;
    this.z = e[2] * x + e[6] * y + e[10] * z;
    return this.normalize();
  }

  setFromMatrixPosition(m) {
    const e = m.elements;
    return this.set(e[12], e[13], e[14]);
  }

  crossVectors(a, b) {
    this.x = a.y * b.z - a.z * b.y;
    this.y = a.z * b.x - a.x * b.z;
    this.z = a.x * b.y - a.y * b.x;
    return this;
  }

  clone() {
    return new Vector3(this.x, this.y, this.z);
  }
}

class Quaternion {
  constructor() {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.w = 1;
  }

  set(x, y, z, w) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  setFromAxisAngle() {
    return this;
  }

  setFromUnitVectors() {
    return this;
  }

  multiply() {
    return this;
  }
}

// Only translations are tracked (like three, in elements 12-14): enough to
// read back where an instanced batch draws its instances
class Matrix4 {
  constructor() {
    this.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }

  set() {
    return this;
  }

  copy(m) {
    if (m && m.elements) this.elements = [...m.elements];
    return this;
  }

  invert() {
    return this;
  }

  makeTranslation(x, y, z) {
    this.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
    return this;
  }
}

class Plane {
  // Like three: normal·p + constant is the signed distance (default normal +x)
  constructor(normal = new Vector3(1, 0, 0), constant = 0) {
    this.normal = normal;
    this.constant = constant;
  }

  setFromNormalAndCoplanarPoint(normal, point) {
    this.normal.copy(normal);
    this.constant = -(normal.x * point.x + normal.y * point.y + normal.z * point.z);
    return this;
  }
}

class WebGLRenderTarget {
  constructor(width = 1, height = 1) {
    this.width = width;
    this.height = height;
    this.texture = { dispose() {} };
    this.scissorTest = false;
    this.scissor = {
      set(x, y, z, w) {
        Object.assign(this, { x, y, z, w });
      },
    };
  }

  setSize(width, height) {
    this.width = width;
    this.height = height;
  }

  dispose() {}
}

class Color {
  constructor(color = 0xffffff) {
    this.setHex(color);
  }

  set(color) {
    this.setHex(color);
  }

  copy(color) {
    this.value = color.value;
    this.r = color.r;
    this.g = color.g;
    this.b = color.b;
    return this;
  }

  getHex() {
    return this.value;
  }

  setHex(hex) {
    this.value = hex;
    if (typeof hex === 'number') {
      this.r = ((hex >> 16) & 255) / 255; // eslint-disable-line no-bitwise
      this.g = ((hex >> 8) & 255) / 255; // eslint-disable-line no-bitwise
      this.b = (hex & 255) / 255; // eslint-disable-line no-bitwise
    }
    return this;
  }

  setRGB(r, g, b) {
    this.r = r;
    this.g = g;
    this.b = b;
    return this;
  }

  // As three's (hue wrapped into 0..1)
  setHSL(h, s, l) {
    const hue = ((h % 1) + 1) % 1;
    const q = l <= 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const channel = (t0) => {
      let t = t0;
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * 6 * (2 / 3 - t);
      return p;
    };
    this.r = channel(hue + 1 / 3);
    this.g = channel(hue);
    this.b = channel(hue - 1 / 3);
    this.value =
      (Math.round(this.r * 255) << 16) | (Math.round(this.g * 255) << 8) | Math.round(this.b * 255); // eslint-disable-line no-bitwise
    return this;
  }
}

class Material {
  constructor(opts = {}) {
    this.type = 'Material'; // like three: a built-in's type picks its shader
    this.opacity = opts.opacity !== undefined ? opts.opacity : 1;
    this.transparent = opts.transparent || false;
    this.depthWrite = opts.depthWrite !== undefined ? opts.depthWrite : true;
    // three's default render side is FrontSide (0). Preserve an explicit
    // side so tests can assert single- vs double-sided rendering.
    this.side = opts.side !== undefined ? opts.side : FrontSide;
    // three draws a transparent double-sided material in two passes unless set
    this.forceSinglePass = opts.forceSinglePass || false;
    this.color = opts.color !== undefined ? new Color(opts.color) : new Color();
    this.map = opts.map || null;
    this.blending = opts.blending !== undefined ? opts.blending : NormalBlending;
    this.emissive = new Color(0x000000);
    this.emissiveIntensity = 0;
    this.roughness = 0.5;
    this.metalness = 0.5;
    this.userData = {}; // like three: Entity.dispose reads userData.shared
    this.visible = true; // like three: a hidden material is left out of the draw
    this.version = 0;
  }

  // Like three: flagging an update bumps the version, which makes the
  // renderer re-derive the material's shader program at its next draw
  set needsUpdate(value) {
    if (value === true) this.version += 1;
  }

  // three's default hook: none (passContext.showStoredTexels sets one)
  // eslint-disable-next-line class-methods-use-this
  onBeforeCompile() {}

  // three calls this once per program re-derivation (FrameProfiler counts
  // it); like three, it is the onBeforeCompile hook's source
  customProgramCacheKey() {
    return this.onBeforeCompile.toString();
  }

  // Like three: the same parameters in a separate material
  clone() {
    const copy = Object.assign(new this.constructor(), this);
    copy.color = new Color().copy(this.color);
    copy.emissive = new Color().copy(this.emissive);
    copy.userData = { ...this.userData };
    return copy;
  }

  dispose() {}
}

// The built-in materials three picks a shader program for by `type`
class MeshStandardMaterial extends Material {
  constructor(opts) {
    super(opts);
    this.type = 'MeshStandardMaterial';
  }
}

class MeshBasicMaterial extends Material {
  constructor(opts) {
    super(opts);
    this.type = 'MeshBasicMaterial';
  }
}

class SpriteMaterial extends Material {
  constructor(opts = {}) {
    super({ transparent: true, ...opts }); // three's sprite default
    this.type = 'SpriteMaterial';
    this.sizeAttenuation = true;
  }
}

// Custom-shader material: keeps its uniforms (per-material, like three) so
// shader-driven looks can run their per-frame uniform writes under test
class ShaderMaterial extends Material {
  constructor(opts = {}) {
    super(opts);
    this.type = 'ShaderMaterial';
    this.uniforms = opts.uniforms || {};
    this.vertexShader = opts.vertexShader || '';
    this.fragmentShader = opts.fragmentShader || '';
    this.clipping = opts.clipping || false;
  }
}

class Geometry {
  constructor() {
    this.userData = {}; // like three: Entity.dispose reads userData.shared
    this.attributes = {};
  }

  setAttribute(name, attribute) {
    this.attributes[name] = attribute;
    return this;
  }

  // Like three: a new geometry (its own attributes; userData copied)
  clone() {
    const copy = new this.constructor();
    copy.attributes = { ...this.attributes };
    copy.userData = { ...this.userData };
    return copy;
  }

  // three calls this once per program re-derivation (FrameProfiler counts it)
  // eslint-disable-next-line class-methods-use-this
  customProgramCacheKey() {
    return '';
  }

  dispose() {}
}

class RingGeometry extends Geometry {
  constructor(innerRadius = 0.5, outerRadius = 1, thetaSegments = 32) {
    super();
    this.parameters = { innerRadius, outerRadius, thetaSegments };
  }
}

class BufferGeometry {
  constructor() {
    this.attributes = {};
    this.index = null;
    this.userData = {};
  }

  setAttribute(name, attribute) {
    this.attributes[name] = attribute;
    return this;
  }

  setIndex(index) {
    this.index = index;
    return this;
  }

  computeVertexNormals() {}
  dispose() {}
}

class InstancedBufferAttribute {
  constructor(array, itemSize) {
    this.array = array;
    this.itemSize = itemSize;
    this.isInstancedBufferAttribute = true;
  }
}

class BufferAttribute {
  constructor(array, itemSize) {
    this.array = array;
    this.itemSize = itemSize;
  }

  getW(index) {
    return this.array[index * this.itemSize + 3];
  }

  setW(index, w) {
    this.array[index * this.itemSize + 3] = w;
    return this;
  }
}

class Float32BufferAttribute {
  constructor(array, itemSize) {
    this.array = array;
    this.itemSize = itemSize;
  }
}

class Mesh {
  constructor(geometry, material) {
    this.position = new Vector3();
    this.rotation = { x: 0, y: 0, z: 0 };
    // Like three: a Vector3 (notation planes fit their staff's aspect by it)
    this.scale = new Vector3(1, 1, 1);
    this.visible = true;
    this.material = material || new Material();
    this.geometry = geometry || new Geometry();
    this.up = new Vector3(0, 1, 0);
    this.children = [];
    this.userData = {};
  }

  add(child) {
    addChild(this, child);
  }

  remove(child) {
    removeChild(this, child);
  }

  updateMatrixWorld() {
    updateMatrixWorld.call(this);
  }

  getWorldDirection(target) {
    target.set(0, 0, -1);
    return target;
  }

  setRotationFromQuaternion() {}

  // Like three: the clone SHARES geometry and material with the original
  clone() {
    const copy = new Mesh(this.geometry, this.material);
    copy.position.copy(this.position);
    copy.rotation = { ...this.rotation };
    copy.visible = this.visible;
    return copy;
  }
}

// A point cloud (three draws each vertex as a screen-facing square)
class Points extends Mesh {
  constructor(geometry, material) {
    super(geometry, material);
    this.isPoints = true;
    this.frustumCulled = true;
  }
}

// A camera-facing quad (three draws every sprite with one shared quad)
class Sprite {
  constructor(material = new SpriteMaterial()) {
    this.isSprite = true;
    this.material = material;
    this.position = new Vector3();
    this.scale = new Vector3(1, 1, 1);
    this.visible = true;
    this.renderOrder = 0;
    this.children = [];
    this.userData = {};
  }
}

class InstancedMesh extends Mesh {
  constructor(geometry, material, count) {
    super(geometry, material);
    this.isInstancedMesh = true;
    this.count = count;
    this.instanceMatrix = { needsUpdate: false };
    this.boundingSphere = null;
    this._matrices = [];
  }

  // Like three: each instance's matrix, by index
  setMatrixAt(index, matrix) {
    this._matrices[index] = new Matrix4().copy(matrix);
  }

  getMatrixAt(index, matrix) {
    return matrix.copy(this._matrices[index] || new Matrix4());
  }

  computeBoundingSphere() {}

  dispose() {}
}

class Group {
  constructor() {
    this.children = [];
    this.position = new Vector3();
    this.rotation = { x: 0, y: 0, z: 0 };
    this.scale = { x: 1, y: 1, z: 1, set: () => {} };
    this.visible = true;
  }

  add(obj) {
    addChild(this, obj);
  }

  remove(obj) {
    removeChild(this, obj);
  }

  updateMatrixWorld() {
    updateMatrixWorld.call(this);
  }
}

// The editor's grid and axes (EditorScene): lines it never reads back
class GridHelper extends Group {}
class AxesHelper extends Group {}

// Lights draw nothing, but three keys programs by the scene's light counts
// (ShaderPrewarm mirrors the world's lights into its stand-in scene)
class Light extends Group {
  constructor(color = 0xffffff, intensity = 1) {
    super();
    this.isLight = true;
    this.color = new Color(color);
    this.intensity = intensity;
  }

  clone() {
    const copy = new this.constructor(this.color.getHex(), this.intensity);
    copy.position.copy(this.position);
    return copy;
  }
}

class AmbientLight extends Light {}

class DirectionalLight extends Light {}

class Scene {
  constructor() {
    this.isScene = true;
    this.children = [];
    this.matrixWorldAutoUpdate = true; // like three: renderer.render updates it
  }

  // Like three: called around each render of the scene (no-ops by default)
  onBeforeRender() {} // eslint-disable-line class-methods-use-this

  onAfterRender() {} // eslint-disable-line class-methods-use-this

  add(obj) {
    addChild(this, obj);
  }

  remove(obj) {
    removeChild(this, obj);
  }

  updateMatrixWorld() {
    updateMatrixWorld.call(this);
  }
}

class PerspectiveCamera extends Mesh {
  constructor(fov = 75, aspect = 1, near = 0.1, far = 2000) {
    super();
    this.position = new Vector3(0, 1.8, 0);
    this.fov = fov;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.quaternion = new Quaternion();
    this.projectionMatrix = new Matrix4();
    this.projectionMatrixInverse = new Matrix4();
  }

  updateProjectionMatrix() {}

  // Like three: the sub-window of a larger view this camera draws
  setViewOffset(fullWidth, fullHeight, offsetX, offsetY, width, height) {
    this.view = { enabled: true, fullWidth, fullHeight, offsetX, offsetY, width, height };
  }

  clearViewOffset() {
    if (this.view) this.view.enabled = false;
  }
}

class OrthographicCamera extends Mesh {
  constructor(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 2000) {
    super();
    Object.assign(this, { left, right, top, bottom, near, far });
    this.isOrthographicCamera = true;
  }

  updateProjectionMatrix() {}
}

class WebGLRenderer {
  constructor() {
    this.domElement = {
      style: {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    this.width = 0;
    this.height = 0;
  }

  setSize(width, height) {
    this.width = width;
    this.height = height;
  }

  getSize(target) {
    return target.set(this.width, this.height);
  }

  render() {}
  dispose() {}
}

class Texture {
  constructor(image) {
    this.image = image;
    this.needsUpdate = false;
  }

  dispose() {}
}

class CanvasTexture extends Texture {}

// A texture from an array (the environment's cloud noise)
class DataTexture extends Texture {
  constructor(data, width, height) {
    super({ data, width, height });
  }
}

// A bounding sphere (the sky declares one that reaches everywhere)
class Sphere {
  constructor(center = new Vector3(), radius = -1) {
    this.center = center;
    this.radius = radius;
  }
}

class Vector2 {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  set(x, y) {
    this.x = x;
    this.y = y;
    return this;
  }
}

class Raycaster {
  constructor() {
    this.ray = { origin: new Vector3(), direction: new Vector3() };
  }

  setFromCamera() {}
  intersectObjects() {
    return [];
  }
  intersectObject() {
    return [];
  }
}

const MathUtils = {
  RAD2DEG: 180 / Math.PI,
  DEG2RAD: Math.PI / 180,
  // three's own (three/src/math/MathUtils.js)
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
};

module.exports = {
  Vector3,
  Quaternion,
  Matrix4,
  Plane,
  Color,
  Group,
  GridHelper,
  AxesHelper,
  Scene,
  Mesh,
  InstancedMesh,
  Points,
  PerspectiveCamera,
  OrthographicCamera,
  WebGLRenderer,
  WebGLRenderTarget,
  MathUtils,
  SphereGeometry: Geometry,
  BoxGeometry: Geometry,
  PlaneGeometry: Geometry,
  CylinderGeometry: Geometry,
  ConeGeometry: Geometry,
  RingGeometry,
  BufferGeometry,
  BufferAttribute,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  Material,
  MeshStandardMaterial,
  MeshBasicMaterial,
  SpriteMaterial,
  ShaderMaterial,
  Sprite,
  NormalBlending,
  AdditiveBlending,
  SRGBColorSpace,
  Texture,
  CanvasTexture,
  DataTexture,
  Sphere,
  RepeatWrapping,
  LinearFilter,
  RedFormat,
  FrontSide,
  BackSide,
  DoubleSide,
  Vector2,
  Raycaster,
  AmbientLight,
  DirectionalLight,
};
