import type { GestureEngine, GestureEvent, GestureFrame } from './engine';

/**
 * The conductor decides what each hand is allowed to do right now. It turns
 * the engine's events into a few clean commands and owns the rules that keep
 * gestures from colliding:
 *
 *  · a pinch that lands on the interface belongs to the interface
 *  · a pinch made while the other hand already pinches joins it (two hands)
 *  · when one of two hands lets go, the other is "spent" until it opens:
 *    it never suddenly starts turning the object on its own
 *  · sweeps and holds only count while nothing is being held
 *  · the fling after a turn is measured before the fingers began to open
 *
 * Pure logic: no DOM, no three.js. It is driven directly by the tests.
 */
export type Command =
  | { type: 'turnstart'; id: number }
  | { type: 'turn'; id: number; dx: number; dy: number }
  | { type: 'turnend'; id: number; vx: number; vy: number }
  | { type: 'twostart' }
  | { type: 'two'; scale: number; twist: number; panX: number; panY: number }
  | { type: 'twoend' }
  | { type: 'swipe'; dir: -1 | 1 }
  | { type: 'hold' };

type Role = 'free' | 'turn' | 'two' | 'spent' | 'ui';

interface Sample {
  t: number;
  x: number;
  y: number;
}

export class Conductor {
  enabled = true;
  /** the interface claims a pinch before the conductor sees it */
  claim: ((id: number) => boolean) | null = null;
  private roles = new Map<number, Role>();
  private last = new Map<number, { x: number; y: number }>();
  private history = new Map<number, Sample[]>();
  private twoStart: { dist: number; angle: number; cx: number; cy: number } | null = null;
  private twoAngle = 0;
  private out: Command[] = [];

  constructor(engine: GestureEngine) {
    engine.on((e) => this.onEvent(e));
  }

  role(id: number): Role {
    return this.roles.get(id) ?? 'free';
  }

  /** anything held right now? */
  get busy(): boolean {
    for (const r of this.roles.values()) if (r === 'turn' || r === 'two') return true;
    return false;
  }

  private onEvent(e: GestureEvent): void {
    if (e.type === 'leave') {
      this.roles.delete(e.hand.id);
      this.last.delete(e.hand.id);
      this.history.delete(e.hand.id);
      return;
    }
    if (e.type === 'pinchstart') {
      const id = e.hand.id;
      if (this.claim?.(id)) {
        this.roles.set(id, 'ui');
        return;
      }
      if (!this.enabled) return;
      this.last.set(id, { ...e.hand.grip });
      this.history.set(id, []);
      // joining a hand that is already holding → two-handed
      const partner = [...this.roles].find(([o, r]) => o !== id && (r === 'turn' || r === 'spent'));
      if (partner) {
        if (partner[1] === 'turn') this.out.push({ type: 'turnend', id: partner[0], vx: 0, vy: 0 });
        this.roles.set(partner[0], 'two');
        this.roles.set(id, 'two');
        this.twoStart = null; // measured on the next frame from both grips
        this.out.push({ type: 'twostart' });
      } else {
        this.roles.set(id, 'turn');
        this.out.push({ type: 'turnstart', id });
      }
      return;
    }
    if (e.type === 'pinchend') {
      const id = e.hand.id;
      const r = this.role(id);
      if (r === 'turn') {
        const v = this.flingVelocity(id);
        this.out.push({ type: 'turnend', id, vx: v.x, vy: v.y });
      }
      if (r === 'two') {
        for (const [o, ro] of this.roles) if (o !== id && ro === 'two') this.roles.set(o, 'spent');
        this.twoStart = null;
        this.out.push({ type: 'twoend' });
      }
      this.roles.set(id, 'free');
      return;
    }
    if (!this.enabled) return;
    if ((e.type === 'swipe' || e.type === 'hold') && (this.busy || this.role(e.hand.id) !== 'free')) return;
    if (e.type === 'swipe') this.out.push({ type: 'swipe', dir: e.dir });
    if (e.type === 'hold') this.out.push({ type: 'hold' });
  }

  /**
   * Speed of the grip over a window that ends a little before release: the
   * last frames of a pinch are the fingers opening, not the throw.
   */
  private flingVelocity(id: number): { x: number; y: number } {
    const h = this.history.get(id);
    if (!h || h.length < 3) return { x: 0, y: 0 };
    // skip the last ~50 ms (the fingers opening), then take ~110 ms before it;
    // at low tracking rates that window may hold one sample, so fall back to
    // the last two samples before the release twitch
    const end = h[h.length - 1].t - 50;
    const before = h.filter((s) => s.t <= end);
    let win = before.filter((s) => s.t >= end - 110);
    if (win.length < 2) win = before.slice(-2);
    if (win.length < 2) return { x: 0, y: 0 };
    const a = win[0], b = win[win.length - 1];
    const dt = Math.max(16, b.t - a.t) / 1000;
    return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
  }

  /** call once per rendered frame; returns the commands since last call */
  update(frame: GestureFrame, screenAspect: number): Command[] {
    const now = frame.t;
    const byId = new Map(frame.hands.map((h) => [h.id, h]));

    for (const [id, role] of this.roles) {
      const h = byId.get(id);
      if (!h) continue;
      if (role === 'turn') {
        const prev = this.last.get(id)!;
        const dx = h.grip.x - prev.x, dy = h.grip.y - prev.y;
        this.last.set(id, { ...h.grip });
        const hist = this.history.get(id)!;
        hist.push({ t: now, ...h.grip });
        while (hist.length && now - hist[0].t > 400) hist.shift();
        if (dx || dy) this.out.push({ type: 'turn', id, dx, dy });
      }
    }

    const twoIds = [...this.roles].filter(([, r]) => r === 'two').map(([id]) => id);
    if (twoIds.length === 2) {
      const a = byId.get(twoIds[0]), b = byId.get(twoIds[1]);
      if (a && b) {
        const [l, r] = a.grip.x <= b.grip.x ? [a, b] : [b, a];
        const dx = (r.grip.x - l.grip.x) * screenAspect;
        const dy = r.grip.y - l.grip.y;
        const dist = Math.max(0.02, Math.hypot(dx, dy));
        const angle = Math.atan2(dy, dx);
        const cx = (l.grip.x + r.grip.x) / 2, cy = (l.grip.y + r.grip.y) / 2;
        if (!this.twoStart) {
          this.twoStart = { dist, angle, cx, cy };
          this.twoAngle = angle;
        }
        let da = angle - this.twoAngle;
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        this.twoAngle = angle;
        this.out.push({
          type: 'two',
          scale: dist / this.twoStart.dist,
          twist: da,
          panX: cx - this.twoStart.cx,
          panY: cy - this.twoStart.cy,
        });
      }
    }

    const out = this.out;
    this.out = [];
    return out;
  }

  /** drop every hold, e.g. on an act change */
  release(): void {
    for (const [id, r] of this.roles) {
      // only hands that are holding something are still pinching; idle and
      // spent hands keep their role, so they cannot pose as a partner later
      if (r !== 'turn' && r !== 'two') continue;
      if (r === 'turn') this.out.push({ type: 'turnend', id, vx: 0, vy: 0 });
      if (r === 'two') this.out.push({ type: 'twoend' });
      this.roles.set(id, 'spent');
    }
    this.out = this.out.filter((c, i, arr) => c.type !== 'twoend' || arr.findIndex((x) => x.type === 'twoend') === i);
    this.twoStart = null;
  }
}
