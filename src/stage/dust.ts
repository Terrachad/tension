import * as THREE from 'three';

/**
 * One pool of glowing motes for everything that sheds light: fingertips,
 * the spray when a strand of liquid snaps, models burning in and out. A fixed ring buffer,
 * integrated on the CPU (a few thousand points is far below any budget).
 */
const MAX = 5000;

export interface EmitOptions {
  vel?: THREE.Vector3;
  spread?: number;
  life?: number;
  size?: number;
  color?: THREE.Color;
  /** pulled toward this point (used when a specimen re-forms) */
  attract?: THREE.Vector3;
}

export class Dust {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private col = new Float32Array(MAX * 3);
  private data = new Float32Array(MAX * 2); // age/life, size
  private life = new Float32Array(MAX);
  private attract: Array<THREE.Vector3 | null> = new Array(MAX).fill(null);
  private head = 0;
  private geo = new THREE.BufferGeometry();

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('data', new THREE.BufferAttribute(this.data, 2).setUsage(THREE.DynamicDrawUsage));
    this.life.fill(0);
    for (let i = 0; i < MAX; i++) this.data[i * 2] = 1;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uPx: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec2 data;
        attribute vec3 color;
        uniform float uPx;
        varying float vA;
        varying vec3 vC;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float k = data.x;
          vA = k >= 1.0 ? 0.0 : smoothstep(0.0, 0.08, k) * (1.0 - k) * (1.0 - k);
          vC = color;
          gl_PointSize = data.y * uPx * (6.0 / -mv.z) * (1.0 - 0.5 * k);
        }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        varying vec3 vC;
        void main(){
          vec2 c = gl_PointCoord - 0.5;
          float d = dot(c, c) * 4.0;
          float a = exp(-d * 4.5) * vA;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vC * a, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  setPixelRatio(px: number): void {
    (this.points.material as THREE.ShaderMaterial).uniforms.uPx.value = px;
  }

  emit(at: THREE.Vector3, count: number, o: EmitOptions = {}): void {
    const spread = o.spread ?? 0.4;
    const color = o.color ?? FROST;
    for (let n = 0; n < count; n++) {
      const i = this.head;
      this.head = (this.head + 1) % MAX;
      this.pos[i * 3] = at.x;
      this.pos[i * 3 + 1] = at.y;
      this.pos[i * 3 + 2] = at.z;
      const rx = (Math.random() - 0.5) * 2, ry = (Math.random() - 0.5) * 2, rz = (Math.random() - 0.5) * 2;
      this.vel[i * 3] = (o.vel?.x ?? 0) + rx * spread;
      this.vel[i * 3 + 1] = (o.vel?.y ?? 0) + ry * spread;
      this.vel[i * 3 + 2] = (o.vel?.z ?? 0) + rz * spread;
      const tint = 0.75 + Math.random() * 0.5;
      this.col[i * 3] = color.r * tint;
      this.col[i * 3 + 1] = color.g * tint;
      this.col[i * 3 + 2] = color.b * tint;
      this.life[i] = (o.life ?? 1.4) * (0.6 + Math.random() * 0.8);
      this.data[i * 2] = 0;
      this.data[i * 2 + 1] = (o.size ?? 1) * (0.5 + Math.random());
      this.attract[i] = o.attract ?? null;
    }
    this.colorDirty = true;
    this.alive = true;
  }

  /** nothing to upload while every mote has faded; colour only after emits */
  private alive = false;
  private colorDirty = false;

  update(dt: number, t: number): void {
    if (!this.alive) return;
    const drag = Math.exp(-dt * 1.6);
    let any = false;
    for (let i = 0; i < MAX; i++) {
      const k = this.data[i * 2];
      if (k >= 1) continue;
      any = true;
      const nk = k + dt / this.life[i];
      this.data[i * 2] = nk >= 1 ? 1 : nk;
      const j = i * 3;
      const a = this.attract[i];
      if (a) {
        this.vel[j] += (a.x - this.pos[j]) * dt * 5;
        this.vel[j + 1] += (a.y - this.pos[j + 1]) * dt * 5;
        this.vel[j + 2] += (a.z - this.pos[j + 2]) * dt * 5;
      } else {
        // a faint curl, no rise: there is no air in the void
        this.vel[j] += Math.sin(t * 1.3 + i) * dt * 0.05;
        this.vel[j + 1] += Math.cos(t * 1.1 + i) * dt * 0.05;
      }
      this.vel[j] *= drag;
      this.vel[j + 1] *= drag;
      this.vel[j + 2] *= drag;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
    }
    // the last pass still uploads, so the faded motes are drawn as gone
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.data as THREE.BufferAttribute).needsUpdate = true;
    if (this.colorDirty) {
      (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
      this.colorDirty = false;
    }
    this.alive = any;
  }
}

export const FROST = new THREE.Color('#e8eeff');
