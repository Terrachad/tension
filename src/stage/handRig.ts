import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { BONES, TIPS } from '../input/types';
import type { GestureFrame, TrackedHand } from '../gesture/engine';
import type { SourceKind } from '../input/types';
import { Dust, FROST } from './dust';
import { toScreenX, toScreenY } from '../gesture/space';

/**
 * Hands drawn as hairlines of light: hairline bones, a bead at every joint, and dust
 * shed from moving fingertips. They live on a plane between the lens and the
 * specimen, so a reaching hand really is in front of what it touches.
 */

interface Rig {
  lines: LineSegments2;
  geo: LineSegmentsGeometry;
  joints: THREE.Points;
  jointPos: Float32Array;
  seg: Float32Array;
  world: THREE.Vector3[];
  prevTips: THREE.Vector3[];
  alpha: number;
  hand: TrackedHand | null;
  id: number;
}

export class HandRig {
  readonly group = new THREE.Group();
  private rigs: Rig[] = [];
  private lineMat: LineMaterial;
  private jointMat: THREE.PointsMaterial;
  private ndc = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private emitV = new THREE.Vector3();
  visible = 1;

  constructor(private camera: THREE.PerspectiveCamera, private dust: Dust, private planeDist = 2.85) {
    this.lineMat = new LineMaterial({
      color: 0xffffff,
      linewidth: 0.9,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    // keep the thread colour in HDR so bloom catches it
    this.lineMat.color = new THREE.Color('#dfe6ff').multiplyScalar(1.15);
    this.jointMat = new THREE.PointsMaterial({
      color: new THREE.Color('#ffffff').multiplyScalar(1.6),
      size: 2.2,
      sizeAttenuation: false,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    for (let i = 0; i < 2; i++) this.rigs.push(this.makeRig());
  }

  private makeRig(): Rig {
    const geo = new LineSegmentsGeometry();
    const seg = new Float32Array(BONES.length * 6);
    geo.setPositions(seg);
    const lines = new LineSegments2(geo, this.lineMat);
    lines.frustumCulled = false;
    lines.renderOrder = 11;
    const jointPos = new Float32Array(21 * 3);
    const jg = new THREE.BufferGeometry();
    jg.setAttribute('position', new THREE.BufferAttribute(jointPos, 3).setUsage(THREE.DynamicDrawUsage));
    const joints = new THREE.Points(jg, this.jointMat);
    joints.frustumCulled = false;
    joints.renderOrder = 12;
    this.group.add(lines, joints);
    return {
      lines, geo, joints, jointPos, seg,
      world: Array.from({ length: 21 }, () => new THREE.Vector3()),
      prevTips: Array.from({ length: 5 }, () => new THREE.Vector3()),
      alpha: 0, hand: null, id: -1,
    };
  }

  setResolution(w: number, h: number): void {
    this.lineMat.resolution.set(w, h);
  }

  /** image-space landmark → a point on the hand plane in world space */
  toWorld(x: number, y: number, z: number, source: SourceKind, out: THREE.Vector3): THREE.Vector3 {
    const sx = toScreenX(x, source), sy = toScreenY(y, source);
    this.ndc.set(sx * 2 - 1, -(sy * 2 - 1), 0.5).unproject(this.camera);
    const dir = this.ndc.sub(this.camera.position).normalize();
    const depth = this.planeDist + z * 4;
    return out.copy(this.camera.position).addScaledVector(dir, depth);
  }

  /** the world point under a hand's pinch, for grabbing and sparks */
  pinchPoint(h: TrackedHand, source: SourceKind, out: THREE.Vector3): THREE.Vector3 {
    const a = h.lm[4], b = h.lm[8];
    return this.toWorld((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, source, out);
  }

  /** index fingertip in world space */
  tip(h: TrackedHand, source: SourceKind, out: THREE.Vector3): THREE.Vector3 {
    const p = h.lm[8];
    return this.toWorld(p.x, p.y, p.z, source, out);
  }

  update(frame: GestureFrame, dt: number, showHands: boolean): void {
    // each hand keeps its own rig for life, so trails never jump between hands
    const hands = frame.hands.slice(0, this.rigs.length);
    for (const rig of this.rigs) if (!hands.some((h) => h.id === rig.id)) rig.id = -1;
    for (const h of hands) {
      if (this.rigs.some((r) => r.id === h.id)) continue;
      const free = this.rigs.find((r) => r.id === -1);
      if (free) {
        free.id = h.id;
        free.hand = null;
      }
    }
    for (const rig of this.rigs) {
      const h = hands.find((x) => x.id === rig.id) ?? null;
      const target = h && h.stale === 0 && showHands ? 1 : 0;
      rig.alpha += (target - rig.alpha) * Math.min(1, dt * (target ? 10 : 4));
      const fresh = !rig.hand && h;
      if (h) rig.hand = h;
      rig.lines.visible = rig.joints.visible = rig.alpha > 0.01;
      if (!h || h.lm.length < 21 || h.view.length < 21) continue;

      for (let i = 0; i < 21; i++) {
        const p = h.view[i] ?? h.lm[i];
        this.toWorld(p.x, p.y, p.z, frame.source, rig.world[i]);
        rig.jointPos[i * 3] = rig.world[i].x;
        rig.jointPos[i * 3 + 1] = rig.world[i].y;
        rig.jointPos[i * 3 + 2] = rig.world[i].z;
      }
      for (let k = 0; k < BONES.length; k++) {
        const pa = rig.world[BONES[k][0]], pb = rig.world[BONES[k][1]], o = k * 6;
        rig.seg[o] = pa.x;
        rig.seg[o + 1] = pa.y;
        rig.seg[o + 2] = pa.z;
        rig.seg[o + 3] = pb.x;
        rig.seg[o + 4] = pb.y;
        rig.seg[o + 5] = pb.z;
      }
      const attr = rig.geo.attributes.instanceStart as THREE.InterleavedBufferAttribute;
      attr.data.array.set(rig.seg);
      attr.data.needsUpdate = true;
      (rig.joints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      // fingertips shed dust in proportion to how fast they move
      TIPS.forEach((ti, k) => {
        const now = rig.world[ti];
        if (fresh) rig.prevTips[k].copy(now);
        const moved = this.tmp.copy(now).sub(rig.prevTips[k]);
        const speed = moved.length() / Math.max(dt, 1e-3);
        const n = Math.min(4, Math.floor(speed * 1.6 * Math.random() + (Math.random() < 0.06 ? 1 : 0)));
        if (n > 0 && showHands) {
          this.emitV.copy(moved).multiplyScalar(-0.15 / Math.max(dt, 1e-3) * 0.05);
          this.dust.emit(now, n, { vel: this.emitV, spread: 0.08, life: 0.8, size: 0.45, color: FROST });
        }
        rig.prevTips[k].copy(now);
      });
    }
    // per-hand opacity is shared material; take the strongest
    let strongest = 0;
    for (const r of this.rigs) strongest = Math.max(strongest, r.alpha);
    const a = strongest * this.visible;
    // a quiet trace: the hand is the instrument, not the picture
    this.lineMat.opacity = 0.5 * a;
    this.jointMat.opacity = 0.75 * a;
  }
}
