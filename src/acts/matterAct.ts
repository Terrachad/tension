import * as THREE from 'three';
import type { Command } from '../gesture/conductor';
import type { GestureFrame, TrackedHand } from '../gesture/engine';
import { toScreenX, toScreenY } from '../gesture/space';
import { screenToWorld, CAM_Z, FOV, PORTRAIT_REST } from '../stage/liquid';
import type { Stage } from '../stage/stage';
import { sound } from '../ui/sound';

export type MatterActivity = 'idle' | 'turn' | 'pull' | 'two' | 'sweep' | 'hold';

const HALF = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
/** depth of the plane where fingers meet the matter */
const TOUCH_Z = 0.28;
const TURN_GAIN = 4.6;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.1;
/** a pinch this far out from the centre (in radii) grabs the surface, not the body */
const EDGE = 0.78;

/**
 * Act I. The matter answers to hands:
 *   pinch the body, drag    turn it; let go and it keeps spinning
 *   pinch the drop's edge   pull a drop away on a strand that thins and snaps
 *   both hands              zoom, twist and carry it
 *   a fingertip near it     the surface leans out to meet it (the drop)
 *   sweep an open hand      the next form (drop, ring, knot, cube, gyroid)
 *   hold a palm still       everything back to rest
 * Mouse: drag to turn (from the drop's edge, to pull), scroll to zoom.
 * Touch: one finger turns, two fingers zoom, twist and carry.
 */
export class MatterAct {
  activity: MatterActivity = 'idle';
  private on = true;
  get enabled(): boolean {
    return this.on;
  }
  /** switching away mid-gesture lets go of everything, so nothing stays held */
  set enabled(v: boolean) {
    if (this.on && !v) this.releaseAll();
    this.on = v;
  }
  onSwipe: ((dir: -1 | 1) => void) | null = null;
  onTouched: ((kind: 'turn' | 'two' | 'sweep' | 'hold') => void) | null = null;

  /** what each pinching hand is doing */
  private mode = new Map<number, 'turn' | 'pull'>();
  private pullFrom = new Map<number, THREE.Vector3>();
  private angVel = new THREE.Vector3();
  /** a mouse or finger is turning it (hands are counted in `mode`) */
  private pointerTurning = false;
  private turned = 0;
  private two: { zoom: number; pan: THREE.Vector2 } | null = null;
  private homeBase = new THREE.Vector3(0, 0.02, 0);
  private pan = new THREE.Vector2();
  private panTarget = new THREE.Vector2();
  private resetting = 0;
  private lastActivityAt = -1e9;
  private q = new THREE.Quaternion();
  /**
   * Where the hands want the form to face. Detections arrive ~15 times a
   * second; written straight onto the form, each one is a visible step. The
   * form instead eases toward this every rendered frame.
   */
  private target = new THREE.Quaternion();
  /** easing rate toward the target, 1/s (higher: snappier, less smoothing) */
  static readonly FOLLOW = 18;
  private axis = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private vel = new THREE.Vector3();

  constructor(private stage: Stage, surface: HTMLElement) {
    this.bindPointer(surface);
  }

  private get liquid() {
    return this.stage.liquid;
  }

  private mark(a: MatterActivity): void {
    this.activity = a;
    this.lastActivityAt = performance.now();
  }

  private toWorld(sx: number, sy: number, out: THREE.Vector3): THREE.Vector3 {
    return screenToWorld(sx, sy, innerWidth / innerHeight, TOUCH_Z, out);
  }

  private pinchWorld(h: TrackedHand, source: GestureFrame['source'], out: THREE.Vector3): THREE.Vector3 {
    const lm = h.view.length === 21 ? h.view : h.lm;
    const a = lm[4], b = lm[8];
    return this.toWorld(toScreenX((a.x + b.x) / 2, source), toScreenY((a.y + b.y) / 2, source), out);
  }

  /** screen-units-per-second → world-units-per-second on the touch plane */
  private worldVel(vx: number, vy: number, out: THREE.Vector3): THREE.Vector3 {
    const half = (CAM_Z - TOUCH_Z) * HALF;
    return out.set(vx * 2 * half * (innerWidth / innerHeight), -vy * 2 * half, 0);
  }

  /** does a pinch at this world point take the surface (pull) or the body (turn)? */
  private grabsEdge(at: THREE.Vector3): boolean {
    if (this.liquid.form !== 0) return false; // only the drop gives up drops
    const c = this.liquid.center;
    const d = Math.hypot(at.x - c.x, at.y - c.y);
    return d > this.liquid.radius * EDGE;
  }

  /** place the matter for each act */
  place(where: 'center' | 'right' | 'away'): void {
    const aspect = innerWidth / innerHeight;
    const half = CAM_Z * HALF;
    // a portrait phone holds the matter between the coach card and the text
    const fit = Math.min(0.6, half * aspect * (aspect < 0.8 ? 0.72 : 0.78));
    const l = this.liquid;
    if (where === 'center') {
      // a portrait phone keeps its text in the lower half: rest above it
      this.homeBase.set(0, aspect < 0.8 ? (0.5 - PORTRAIT_REST) * 2 * half : 0.02, 0);
      l.homeR = fit;
      l.presenceTarget = this.stage.showingModel ? 0 : 1;
      l.wordTarget = 1;
    } else if (where === 'right') {
      this.homeBase.set(half * aspect * 0.5, 0.05, 0);
      l.homeR = fit * 0.72;
      l.presenceTarget = 1;
      // beside the desktop act's copy, the word behind it would only be noise
      l.wordTarget = 0;
      this.panTarget.set(0, 0);
      l.zoom = 1;
    } else {
      l.presenceTarget = 0;
    }
  }

  /** back to rest: upright, home, resting size, every drop returned */
  reset(): void {
    this.resetting = 1;
    this.angVel.set(0, 0, 0);
    this.panTarget.set(0, 0);
    this.liquid.zoom = 1;
    this.liquid.settle();
  }

  get displaced(): boolean {
    const angle = 2 * Math.acos(Math.min(1, Math.abs(this.target.w)));
    return this.liquid.disturbed || Math.abs(this.liquid.zoom - 1) > 0.06 || this.panTarget.length() > 0.08 || angle > 0.5;
  }

  /* ----------------------------------------------------------- motions */

  private turnBy(dx: number, dy: number, dt: number): void {
    const rot = this.target;
    const wy = dx * TURN_GAIN;
    const wx = dy * TURN_GAIN * (innerHeight / innerWidth) * 1.6;
    this.q.setFromAxisAngle(this.axis.set(0, 1, 0), wy);
    rot.premultiply(this.q);
    this.q.setFromAxisAngle(this.axis.set(1, 0, 0), wx);
    rot.premultiply(this.q);
    rot.normalize();
    const inst = this.tmp.set(wx, wy, 0).divideScalar(Math.max(dt, 1 / 240));
    this.angVel.lerp(inst, Math.min(1, dt * 14));
    this.turned += Math.abs(wx) + Math.abs(wy);
    this.resetting = 0;
    this.mark('turn');
  }

  private turnStart(): void {
    this.angVel.multiplyScalar(0.15); // catch whatever is spinning
    sound.grab();
  }

  private turnEnd(vx: number, vy: number): void {
    this.angVel.set(vy * TURN_GAIN * (innerHeight / innerWidth) * 1.6, vx * TURN_GAIN, 0);
    if (this.angVel.length() > 6) this.angVel.setLength(6);
    sound.release();
    if (this.turned > 0.5) this.onTouched?.('turn');
    this.turned = 0;
  }

  private twoBegin(): void {
    this.two = { zoom: this.liquid.zoom, pan: this.panTarget.clone() };
    this.angVel.set(0, 0, 0);
    sound.grab();
  }

  private twoMove(scale: number, twist: number, panX: number, panY: number): void {
    if (!this.two) return;
    this.liquid.zoom = THREE.MathUtils.clamp(this.two.zoom * Math.pow(scale, 0.8), ZOOM_MIN, ZOOM_MAX);
    const rot = this.target;
    this.q.setFromAxisAngle(this.axis.set(0, 0, 1), -twist);
    rot.premultiply(this.q).normalize();
    const half = CAM_Z * HALF;
    this.panTarget.set(
      THREE.MathUtils.clamp(this.two.pan.x + panX * 2 * half * (innerWidth / innerHeight), -2.2, 2.2),
      THREE.MathUtils.clamp(this.two.pan.y - panY * 2 * half, -1.0, 1.0),
    );
    this.resetting = 0;
    this.mark('two');
  }

  private twoEnd(): void {
    if (!this.two) return;
    if (this.two && Math.abs(this.liquid.zoom / this.two.zoom - 1) > 0.15) this.onTouched?.('two');
    this.two = null;
    sound.release();
  }

  /* ---------------------------------------------------------- hand input */

  apply(cmds: Command[], frame: GestureFrame, dt: number): void {
    if (!this.enabled) return;
    for (const c of cmds) {
      switch (c.type) {
        case 'turnstart': {
          const h = frame.hands.find((x) => x.id === c.id);
          const at = h ? this.pinchWorld(h, frame.source, this.tmp) : null;
          if (at && this.grabsEdge(at)) {
            this.mode.set(c.id, 'pull');
            this.liquid.grab(c.id, at);
            this.pullFrom.set(c.id, at.clone());
            sound.grab();
            this.mark('pull');
          } else {
            this.mode.set(c.id, 'turn');
            this.turnStart();
          }
          break;
        }
        case 'turn':
          if (this.mode.get(c.id) === 'turn') this.turnBy(c.dx, c.dy, dt);
          break;
        case 'turnend': {
          const m = this.mode.get(c.id);
          this.mode.delete(c.id);
          if (m === 'turn') this.turnEnd(c.vx, c.vy);
          if (m === 'pull') {
            this.liquid.release(c.id, this.worldVel(c.vx, c.vy, this.vel));
            sound.release();
            const from = this.pullFrom.get(c.id);
            const h = frame.hands.find((x) => x.id === c.id);
            if (from && h && from.distanceTo(this.pinchWorld(h, frame.source, this.tmp)) > 0.4) this.onTouched?.('turn');
            this.pullFrom.delete(c.id);
          }
          break;
        }
        case 'twostart':
          // a pulled drop is let go when the second hand joins
          for (const [id, m] of this.mode) if (m === 'pull') this.liquid.release(id);
          this.mode.clear();
          this.twoBegin();
          break;
        case 'two':
          this.twoMove(c.scale, c.twist, c.panX, c.panY);
          break;
        case 'twoend':
          this.twoEnd();
          break;
        case 'swipe':
          if (this.liquid.busy) break;
          this.mark('sweep');
          this.liquid.shake(3.4);
          this.onSwipe?.(c.dir);
          this.onTouched?.('sweep');
          break;
        case 'hold':
          if (!this.displaced) break;
          this.mark('hold');
          this.reset();
          sound.reset();
          this.onTouched?.('hold');
          break;
      }
    }

    // pulled drops follow their pinch; open hands draw the drop's surface out
    for (const h of frame.hands) {
      if (h.stale) {
        this.liquid.setReach(h.id, null);
        continue;
      }
      if (this.mode.get(h.id) === 'pull') {
        this.liquid.move(h.id, this.pinchWorld(h, frame.source, this.tmp));
        this.liquid.setReach(h.id, null);
      } else if (!h.pinching && this.liquid.form === 0) {
        const tip = (h.view.length === 21 ? h.view : h.lm)[8];
        this.liquid.setReach(h.id, this.toWorld(toScreenX(tip.x, frame.source), toScreenY(tip.y, frame.source), this.tmp));
      } else this.liquid.setReach(h.id, null);
    }
    // a pull whose hand vanished lets go
    for (const [id, m] of this.mode) {
      if (m === 'pull' && !frame.hands.some((h) => h.id === id)) {
        this.liquid.release(id);
        this.mode.delete(id);
      }
    }
  }

  /**
   * A hand that left the frame stops reaching and lets go of whatever it
   * held. A turn simply ends: the matter keeps the spin it had and coasts.
   */
  forget(id: number): void {
    this.liquid.setReach(id, null);
    const m = this.mode.get(id);
    if (m === 'pull') this.liquid.release(id);
    if (m === 'turn') {
      sound.release();
      this.turned = 0;
    }
    this.mode.delete(id);
  }

  /** every hand lets go at once (act switch, camera off, ghost interrupted) */
  releaseAll(): void {
    for (const [id, m] of this.mode) {
      if (m === 'pull') this.liquid.release(id);
      this.liquid.setReach(id, null);
    }
    this.mode.clear();
    this.pullFrom.clear();
    if (this.two) this.twoEnd();
    this.turned = 0;
  }

  private get handTurning(): boolean {
    for (const m of this.mode.values()) if (m === 'turn') return true;
    return false;
  }

  /* --------------------------------------------------------------- frame */

  update(dt: number): void {
    const now = performance.now();
    const holding = this.pointerTurning || this.handTurning || !!this.two;
    if (now - this.lastActivityAt > 900 && !holding && this.mode.size === 0) this.activity = 'idle';

    const rot = this.target;
    // coast after a throw: a long, expensive-feeling decay
    if (!holding) {
      const speed = this.angVel.length();
      if (speed > 1e-4) {
        this.axis.copy(this.angVel).normalize();
        this.q.setFromAxisAngle(this.axis, speed * dt);
        rot.premultiply(this.q).normalize();
        this.angVel.multiplyScalar(Math.exp(-dt * 1.25));
      }
    }
    if (this.resetting > 0) {
      this.resetting = Math.max(0, this.resetting - dt * 0.9);
      rot.slerp(this.q.identity(), Math.min(1, dt * 4));
    }
    // left alone, the solids turn slowly to show themselves
    const idle = Math.min(1, Math.max(0, (now - this.lastActivityAt - 2500) / 1500));
    if (idle > 0 && !holding && this.angVel.length() < 0.05 && this.liquid.form !== 0) {
      this.q.setFromAxisAngle(this.axis.set(0.15, 1, 0.05).normalize(), dt * 0.22 * idle);
      rot.premultiply(this.q).normalize();
    }
    // the form follows its target smoothly at render rate
    this.liquid.rotation.slerp(this.target, 1 - Math.exp(-dt * MatterAct.FOLLOW));
    // carry: home plus where the hands moved it
    this.pan.lerp(this.panTarget, Math.min(1, dt * 8));
    this.liquid.home.set(this.homeBase.x + this.pan.x, this.homeBase.y + this.pan.y, 0);
  }

  /* ------------------------------------------------------- mouse & touch */

  private bindPointer(surface: HTMLElement): void {
    const HOVER = -1;
    const p = new THREE.Vector3();
    type Ptr = { x: number; y: number; t: number; vx: number; vy: number; pull: boolean };
    const pts = new Map<number, Ptr>();
    let twoRef: { dist: number; angle: number; cx: number; cy: number } | null = null;
    let lastAngle = 0;
    const at = (e: PointerEvent) => this.toWorld(e.clientX / innerWidth, e.clientY / innerHeight, p);
    const geometry = () => {
      const [a, b] = [...pts.values()];
      const dx = (b.x - a.x) * (innerWidth / innerHeight), dy = b.y - a.y;
      return { dist: Math.max(0.02, Math.hypot(dx, dy)), angle: Math.atan2(dy, dx), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };
    const pid = (id: number) => -10 - id;

    surface.addEventListener('pointerdown', (e) => {
      if (!this.enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
      // two fingers are a gesture; a third is ignored, so lifting one of
      // three never swaps the pair the gesture is measured on
      if (pts.size >= 2) return;
      surface.setPointerCapture(e.pointerId);
      this.liquid.setReach(HOVER, null);
      const w = at(e);
      const pull = pts.size === 0 && this.grabsEdge(w);
      pts.set(e.pointerId, { x: e.clientX / innerWidth, y: e.clientY / innerHeight, t: performance.now(), vx: 0, vy: 0, pull });
      if (pts.size === 1) {
        if (pull) {
          this.liquid.grab(pid(e.pointerId), w);
          sound.grab();
          this.mark('pull');
        } else {
          this.pointerTurning = true;
          this.turnStart();
        }
      } else if (pts.size === 2) {
        // a second finger turns any single gesture into zoom/twist/carry
        for (const [id, q] of pts) {
          if (q.pull) {
            this.liquid.release(pid(id));
            q.pull = false;
          }
        }
        this.pointerTurning = false;
        twoRef = geometry();
        lastAngle = twoRef.angle;
        this.twoBegin();
      }
    });
    surface.addEventListener('pointermove', (e) => {
      if (!this.enabled) return;
      const d = pts.get(e.pointerId);
      if (!d) {
        if (e.pointerType === 'mouse' && this.liquid.form === 0) this.liquid.setReach(HOVER, at(e));
        return;
      }
      const now = performance.now();
      const dt = Math.max(1, now - d.t) / 1000;
      const nx = e.clientX / innerWidth, ny = e.clientY / innerHeight;
      const dx = nx - d.x, dy = ny - d.y;
      d.vx += (dx / dt - d.vx) * 0.35;
      d.vy += (dy / dt - d.vy) * 0.35;
      d.x = nx;
      d.y = ny;
      d.t = now;
      if (pts.size === 1) {
        if (d.pull) {
          this.liquid.move(pid(e.pointerId), at(e));
          this.mark('pull');
        } else this.turnBy(dx, dy, dt);
      } else if (pts.size === 2 && twoRef) {
        const g = geometry();
        let da = g.angle - lastAngle;
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        lastAngle = g.angle;
        this.twoMove(g.dist / twoRef.dist, da, g.cx - twoRef.cx, g.cy - twoRef.cy);
      }
    });
    surface.addEventListener('pointerleave', () => this.liquid.setReach(HOVER, null));
    const up = (e: PointerEvent) => {
      const d = pts.get(e.pointerId);
      if (!d) return;
      pts.delete(e.pointerId);
      const recent = performance.now() - d.t < 80;
      if (twoRef) {
        // one finger lifted from a pinch: the other does not start turning
        if (pts.size < 2) {
          twoRef = null;
          this.twoEnd();
          pts.clear();
        }
        return;
      }
      if (d.pull) {
        this.liquid.release(pid(e.pointerId), recent ? this.worldVel(d.vx, d.vy, this.vel) : undefined);
        sound.release();
        this.onTouched?.('turn');
      } else {
        this.pointerTurning = false;
        this.turnEnd(recent ? d.vx : 0, recent ? d.vy : 0);
      }
    };
    surface.addEventListener('pointerup', up);
    surface.addEventListener('pointercancel', up);
    surface.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled) return;
        e.preventDefault();
        this.liquid.zoom = THREE.MathUtils.clamp(this.liquid.zoom * Math.exp(-e.deltaY * 0.0012), ZOOM_MIN, ZOOM_MAX);
        this.mark('two');
      },
      { passive: false },
    );
  }
}
