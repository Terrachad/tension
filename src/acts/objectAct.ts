import * as THREE from 'three';
import type { Command } from '../gesture/conductor';
import type { GestureFrame } from '../gesture/engine';
import { toScreenX, toScreenY } from '../gesture/space';
import type { Stage } from '../stage/stage';
import { CAM_Z, FOV, PORTRAIT_REST } from '../stage/liquid';
import type { SpecimenContext } from '../stage/specimens';
import { FROST } from '../stage/dust';
import { sound } from '../ui/sound';

export type ObjectActivity = 'idle' | 'turn' | 'two' | 'sweep' | 'hold';

const TURN_GAIN = 4.6;

/**
 * Act I. One pinch turns the specimen like a ball between the fingers and
 * lets it coast on release; two pinches scale, twist and carry it; a sweep
 * changes the specimen; a still palm sets it back. Mouse and touch drive the
 * very same motions, so the piece works before (and without) a camera.
 */
export class ObjectAct {
  activity: ObjectActivity = 'idle';
  private on = true;
  get enabled(): boolean {
    return this.on;
  }
  /** switching away mid-gesture lets go, so nothing stays held */
  set enabled(v: boolean) {
    if (this.on && !v) {
      this.two = null;
      this.holding = false;
      this.turned = 0;
    }
    this.on = v;
  }
  onSwipe: ((dir: -1 | 1) => void) | null = null;
  onTouched: ((kind: 'turn' | 'two' | 'sweep' | 'hold') => void) | null = null;

  private angVel = new THREE.Vector3();
  private holding = false;
  private two: { scale: number; pos: THREE.Vector3 } | null = null;
  private targetScale = 1;
  private targetPos = new THREE.Vector3();
  private home = new THREE.Vector3();
  private homeScale = 1;
  private resetting = 0;
  private lastActivityAt = -1e9;
  private q = new THREE.Quaternion();
  /** where the hands want it to face; the model eases there every frame */
  private target = new THREE.Quaternion();
  private axis = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private reach = new THREE.Vector3();
  private center2d = new THREE.Vector3();
  private turned = 0;
  ctx: SpecimenContext = { reach: null, reachK: 0, spin: 0 };

  constructor(private stage: Stage, surface: HTMLElement) {
    this.bindPointer(surface);
  }

  /** has the visitor moved it away from where it rests? */
  get displaced(): boolean {
    const angle = 2 * Math.acos(Math.min(1, Math.abs(this.target.w)));
    return (
      Math.abs(this.targetScale - this.homeScale) > 0.06 ||
      this.targetPos.distanceTo(this.home) > 0.12 ||
      angle > 0.5
    );
  }

  reset(): void {
    if (this.displaced) sound.reset();
    this.resetting = 1;
    this.targetScale = this.homeScale;
    this.targetPos.copy(this.home);
    this.angVel.set(0, 0, 0);
  }

  /**
   * The model's resting place on this screen: never wider than the screen
   * (models arrive fitted to 2.1 units), and on a portrait phone above the
   * text, where the matter rests too.
   */
  placeHome(): void {
    const aspect = innerWidth / innerHeight;
    const half = CAM_Z * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const y = aspect < 0.8 ? (0.5 - PORTRAIT_REST) * 2 * half : 0;
    this.place(0, y, Math.min(1, (2 * half * aspect * 0.86) / 2.1));
  }

  /** move the specimen aside (other acts) or home */
  place(x: number, y: number, scale: number): void {
    this.home.set(x, y, 0);
    this.homeScale = scale;
    this.targetPos.copy(this.home);
    this.targetScale = scale;
  }

  private mark(a: ObjectActivity): void {
    this.activity = a;
    this.lastActivityAt = performance.now();
  }

  /* --------------------------------------------------------------- motions */

  private turnBy(dx: number, dy: number, dt: number): void {
    const wy = dx * TURN_GAIN;
    const wx = dy * TURN_GAIN * (innerHeight / innerWidth) * 1.6;
    this.q.setFromAxisAngle(this.axis.set(0, 1, 0), wy);
    this.target.premultiply(this.q);
    this.q.setFromAxisAngle(this.axis.set(1, 0, 0), wx);
    this.target.premultiply(this.q);
    const inst = this.tmp.set(wx, wy, 0).divideScalar(Math.max(dt, 1 / 240));
    this.angVel.lerp(inst, Math.min(1, dt * 14));
    this.turned += Math.abs(wx) + Math.abs(wy);
    this.resetting = 0;
    this.mark('turn');
  }

  private grab(): void {
    sound.grab();
    this.holding = true;
    this.angVel.multiplyScalar(0.15); // catch whatever is spinning
  }

  private letGo(vx: number, vy: number): void {
    if (this.holding) sound.release();
    this.holding = false;
    this.angVel.set(vy * TURN_GAIN * (innerHeight / innerWidth) * 1.6, vx * TURN_GAIN, 0);
    const max = 6;
    if (this.angVel.length() > max) this.angVel.setLength(max);
    if (this.turned > 0.5) this.onTouched?.('turn');
    this.turned = 0;
  }

  private twoBegin(): void {
    sound.grab();
    this.two = { scale: this.targetScale, pos: this.targetPos.clone() };
    this.holding = true;
    this.angVel.set(0, 0, 0);
  }

  private twoMove(scale: number, twist: number, panX: number, panY: number): void {
    if (!this.two) return;
    // a softened curve: hands spread wide, the piece grows with restraint
    this.targetScale = THREE.MathUtils.clamp(this.two.scale * Math.pow(scale, 0.75), 0.45, 1.85);
    this.q.setFromAxisAngle(this.axis.set(0, 0, 1), -twist);
    this.target.premultiply(this.q);
    this.targetPos.set(
      THREE.MathUtils.clamp(this.two.pos.x + panX * 6.2, -3.2, 3.2),
      THREE.MathUtils.clamp(this.two.pos.y - panY * 3.6, -0.9, 1.6),
      0,
    );
    this.resetting = 0;
    this.mark('two');
  }

  private twoEnd(): void {
    if (this.two && Math.abs(this.targetScale / this.two.scale - 1) > 0.15) this.onTouched?.('two');
    this.two = null;
    this.holding = false;
  }

  /* ----------------------------------------------------------- hand input */

  apply(cmds: Command[], frame: GestureFrame, dt: number): void {
    if (!this.enabled) return;
    for (const c of cmds) {
      switch (c.type) {
        case 'turnstart': {
          this.grab();
          const h = frame.hands.find((x) => x.id === c.id);
          if (h) this.stage.dust.emit(this.stage.hands.pinchPoint(h, frame.source, this.tmp), 14, { spread: 0.55, life: 0.7, size: 1.2, color: FROST });
          break;
        }
        case 'turn':
          this.turnBy(c.dx, c.dy, dt);
          break;
        case 'turnend':
          this.letGo(c.vx, c.vy);
          break;
        case 'twostart':
          this.twoBegin();
          break;
        case 'two':
          this.twoMove(c.scale, c.twist, c.panX, c.panY);
          break;
        case 'twoend':
          this.twoEnd();
          break;
        case 'swipe':
          if (this.stage.liquid.busy) break;
          this.mark('sweep');
          this.angVel.y += c.dir * 3.2;
          this.onSwipe?.(c.dir);
          this.onTouched?.('sweep');
          break;
        case 'hold':
          // a resting open hand is not a request; only reset what was moved
          if (!this.displaced) break;
          this.mark('hold');
          this.reset();
          this.onTouched?.('hold');
          for (const h of frame.hands) {
            if (h.pose === 'open') this.stage.dust.emit(this.stage.hands.pinchPoint(h, frame.source, this.tmp), 40, { spread: 0.9, life: 1.2, size: 1, color: FROST });
          }
          break;
      }
    }
  }

  /* ------------------------------------------------------- mouse & touch */

  private bindPointer(surface: HTMLElement): void {
    const pts = new Map<number, { x: number; y: number }>();
    let last = 0;
    let twoRef: { dist: number; angle: number; cx: number; cy: number } | null = null;
    let lastAngle = 0;
    const trail: Array<{ t: number; x: number; y: number }> = [];

    const geometry = () => {
      const [a, b] = [...pts.values()];
      const dx = (b.x - a.x) * (innerWidth / innerHeight), dy = b.y - a.y;
      return { dist: Math.max(0.02, Math.hypot(dx, dy)), angle: Math.atan2(dy, dx), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };

    surface.addEventListener('pointerdown', (e) => {
      if (!this.enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
      // a third finger is ignored: lifting one of three never swaps the pair
      if (pts.size >= 2) return;
      surface.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX / innerWidth, y: e.clientY / innerHeight });
      last = performance.now();
      if (pts.size === 1) {
        trail.length = 0;
        this.grab();
      } else if (pts.size === 2) {
        twoRef = geometry();
        lastAngle = twoRef.angle;
        this.twoBegin();
      }
    });
    surface.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p || !this.enabled) return;
      const now = performance.now();
      const nx = e.clientX / innerWidth, ny = e.clientY / innerHeight;
      if (pts.size === 1) {
        const dt = Math.max(1, now - last) / 1000;
        this.turnBy(nx - p.x, ny - p.y, dt);
        trail.push({ t: now, x: nx, y: ny });
        while (trail.length && now - trail[0].t > 160) trail.shift();
      }
      p.x = nx;
      p.y = ny;
      last = now;
      if (pts.size === 2 && twoRef) {
        const g = geometry();
        let da = g.angle - lastAngle;
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        lastAngle = g.angle;
        this.twoMove(g.dist / twoRef.dist, da, g.cx - twoRef.cx, g.cy - twoRef.cy);
      }
    });
    const up = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size === 1 && twoRef) {
        // one finger lifted from a pinch: do not let the other start turning
        twoRef = null;
        this.twoEnd();
        pts.clear();
        return;
      }
      if (pts.size === 0) {
        const now = performance.now();
        const recent = trail.filter((s) => now - s.t < 120);
        let vx = 0, vy = 0;
        if (recent.length >= 2 && now - recent[recent.length - 1].t < 60) {
          const a = recent[0], b = recent[recent.length - 1];
          // a flick measured over less than 50 ms is mostly noise
          const dt = Math.max(50, b.t - a.t) / 1000;
          vx = (b.x - a.x) / dt;
          vy = (b.y - a.y) / dt;
        }
        this.letGo(vx, vy);
      }
    };
    surface.addEventListener('pointerup', up);
    surface.addEventListener('pointercancel', up);
    surface.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled) return;
        e.preventDefault();
        this.targetScale = THREE.MathUtils.clamp(this.targetScale * Math.exp(-e.deltaY * 0.0012), 0.45, 1.85);
        this.mark('two');
      },
      { passive: false },
    );
  }

  /* --------------------------------------------------------------- frame */

  update(frame: GestureFrame, dt: number): void {
    const holder = this.stage.holder;
    const now = performance.now();
    if (now - this.lastActivityAt > 900 && !this.holding) this.activity = 'idle';

    // coast: a long, expensive-feeling decay
    if (!this.holding) {
      const speed = this.angVel.length();
      if (speed > 1e-4) {
        this.axis.copy(this.angVel).normalize();
        this.q.setFromAxisAngle(this.axis, speed * dt);
        this.target.premultiply(this.q);
        this.angVel.multiplyScalar(Math.exp(-dt * 1.25));
      }
    }

    if (this.resetting > 0) {
      this.resetting = Math.max(0, this.resetting - dt * 0.9);
      this.target.slerp(this.q.identity(), Math.min(1, dt * 4));
    }

    holder.quaternion.slerp(this.target, 1 - Math.exp(-dt * 18));
    // springs for scale and position
    const s = THREE.MathUtils.damp(holder.scale.x, this.targetScale, 9, dt);
    holder.scale.setScalar(s);
    holder.visible = s > 0.01;
    holder.position.x = THREE.MathUtils.damp(holder.position.x, this.targetPos.x, 7, dt);
    holder.position.y = THREE.MathUtils.damp(holder.position.y, this.targetPos.y, 7, dt);
    // a slow breath and drift while nobody is touching it
    const idle = Math.min(1, Math.max(0, (now - this.lastActivityAt - 1500) / 1500));
    holder.position.y += Math.sin(now * 0.0011) * 0.0016 * idle;
    if (idle > 0 && !this.holding && this.angVel.length() < 0.06) {
      this.q.setFromAxisAngle(this.axis.set(0, 1, 0), dt * 0.09 * idle);
      this.target.premultiply(this.q);
    }

    // proximity: the fingertip nearest the specimen on screen
    this.ctx.spin = this.angVel.y;
    this.center2d.copy(holder.position).project(this.stage.camera);
    let best = Infinity;
    for (const h of frame.hands) {
      if (h.stale) continue;
      const nx = toScreenX(h.lm[8].x, frame.source) * 2 - 1;
      const ny = -(toScreenY(h.lm[8].y, frame.source) * 2 - 1);
      const d = Math.hypot((nx - this.center2d.x) * this.stage.camera.aspect, ny - this.center2d.y);
      if (d < best) {
        best = d;
        this.reach.set((nx - this.center2d.x) * this.stage.camera.aspect, ny - this.center2d.y, 0.45);
      }
    }
    if (best < Infinity) {
      this.reach.applyQuaternion(this.q.copy(holder.quaternion).invert());
      this.ctx.reach = this.reach;
      const r = 0.42 * s;
      this.ctx.reachK = THREE.MathUtils.smoothstep(r * 2.4 - best, 0, r * 1.6);
    } else {
      this.ctx.reach = null;
      this.ctx.reachK = 0;
    }
  }
}
