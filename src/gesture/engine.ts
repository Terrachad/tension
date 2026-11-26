import { anchorOf } from './anchor';
import { OneEuro } from './oneEuro';
import { gripOf, palmCenter, toScreenX, toScreenY } from './space';
import type { HandsSample, Point3, RawHand, Side, SourceKind } from '../input/types';

export type Pose = 'open' | 'point' | 'pinch' | 'fist' | 'other';

export interface TrackedHand {
  /** stable for as long as this hand stays in view */
  id: number;
  /** which hand it is, by majority vote of the detector (display only) */
  side: Side;
  /** ms since this hand appeared */
  age: number;
  pose: Pose;
  pinching: boolean;
  /** 0 open … 1 closed, continuous */
  pinch: number;
  /** smoothed landmarks, mirrored image space (what gestures are judged on) */
  lm: Point3[];
  /**
   * landmarks carried forward to the moment of drawing along their own
   * velocity: what the eye should see between detections
   */
  view: Point3[];
  /** palm size in image-height units: a proxy for distance to the camera */
  palm: number;
  /** aiming point for the interface, screen 0..1, click-stabilised */
  cursor: { x: number; y: number };
  /** knuckle point for manipulation, screen 0..1; immune to pinch motion */
  grip: { x: number; y: number };
  /**
   * cursor and grip as drawn: they move on every display frame, gliding to
   * each detection like the drawn hand, where cursor and grip step at the
   * camera's rate. Anything that moves a pointer or a page reads these.
   */
  drawnCursor: { x: number; y: number };
  drawnGrip: { x: number; y: number };
  /** grip velocity, screen units per second */
  vel: { x: number; y: number };
  /** per-finger extension 0..1: index, middle, ring, pinky */
  ext: [number, number, number, number];
  /** 0..1 progress of an open palm held still */
  hold: number;
  /** ms since this hand was last actually seen (0 when fresh) */
  stale: number;
}

export interface TwoHands {
  ids: [number, number];
  center: { x: number; y: number };
  /** separation in screen-height units */
  dist: number;
  /** angle of the line between the hands, radians */
  angle: number;
}

export interface GestureFrame {
  t: number;
  source: SourceKind;
  hands: TrackedHand[];
  two: TwoHands | null;
}

export type GestureEvent =
  | { type: 'enter' | 'leave' | 'pinchstart' | 'pinchend' | 'hold'; hand: TrackedHand }
  | { type: 'swipe'; hand: TrackedHand; dir: -1 | 1 }
  | { type: 'twostart' | 'twoend'; ids: [number, number] };

/** every threshold in one place, so tuning never means hunting */
export const TUNING = {
  pinchOn: 0.3,
  pinchOff: 0.46,
  /** consecutive camera frames needed to change pinch state */
  pinchConfirm: 2,
  /**
   * ...spanning at least this long, ms. A misread lasts a stretch of time, not
   * a number of frames: at 30 fps two frames are 33 ms apart, at 120 fps a
   * 30 ms blur is four frames, and frames alone would let it through.
   */
  pinchConfirmMs: 24,
  graceMs: 160,
  /** furthest a hand can jump between frames and still be the same hand */
  matchDist: 0.32,
  /** a fresh hand may not swipe or hold until it has settled */
  settleMs: 450,
  swipeWindowMs: 280,
  swipeDist: 0.2,
  swipeSpeed: 1.0,
  swipeCooldownMs: 850,
  /** after any pinch ends, or hands come and go, sweeps are ignored */
  quietAfterPinchMs: 550,
  quietAfterCountChangeMs: 400,
  /** hands falling away after a two-handed move are not sweeps */
  quietAfterTwoMs: 900,
  /** a sweep starts from a hand at rest, not from a hand already travelling */
  stillSpeed: 0.45,
  stillBeforeMs: 220,
  /** a misread pose shorter than this does not count */
  poseFlickerMs: 120,
  holdMs: 1200,
  holdMaxSpeed: 0.22,
} as const;

interface Track {
  hand: TrackedHand;
  filters: OneEuro[];
  born: number;
  lastSeen: number;
  lastT: number;
  center: { x: number; y: number };
  centerVel: { x: number; y: number };
  sideVote: number;
  onFrames: number;
  offFrames: number;
  /** capture time of the first frame in the current run of on/off frames */
  onSince: number;
  offSince: number;
  holdMs: number;
  holdFired: boolean;
  aimBeforeClick: { x: number; y: number } | null;
  clickOffset: { x: number; y: number };
  openSince: number;
  lastOpen: number;
  lastStill: number;
  trail: Array<{ t: number; x: number; y: number }>;
  /** per-landmark velocity, image units per second */
  lmVel: Point3[];
  /** glide drawing: from where (landmarks, cursor, grip), since when, for how long */
  glide: { from: Point3[]; cursor: { x: number; y: number }; grip: { x: number; y: number }; start: number; dur: number } | null;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);


/**
 * Raw landmarks in, intent-ready hands out. Responsibilities, in order:
 * identity (which detection is which hand), smoothing, measurement (pinch,
 * finger extension, pose), and discrete events (pinch, swipe, hold) with the
 * guards that keep them from firing by accident.
 */
export class GestureEngine {
  private tracks: Track[] = [];
  private nextId = 1;
  private listeners = new Set<(e: GestureEvent) => void>();
  private twoIds: [number, number] | null = null;
  private lastSwipe = -1e9;
  private lastPinchEnd = -1e9;
  private lastCountChange = -1e9;
  private lastTwoEnd = -1e9;
  /** typical gap between samples; slow trackers get proportionally more slack */
  private interval = 33;
  private lastSample = -1;
  private get staleAfter(): number {
    return Math.max(90, this.interval * 1.8);
  }
  private get grace(): number {
    return Math.max(TUNING.graceMs, this.interval * 3);
  }
  private staleness(sinceSeen: number): number {
    return sinceSeen > this.staleAfter ? sinceSeen : 0;
  }
  /** screen width / height, for isotropic distances in screen space */
  screenAspect = 16 / 9;
  frame: GestureFrame = { t: 0, source: 'demo', hands: [], two: null };

  on(fn: (e: GestureEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: GestureEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  /** forget everything, e.g. when the source changes */
  reset(): void {
    for (const tr of this.tracks) this.drop(tr);
    this.tracks = [];
    this.updateTwo(this.frame.t);
    this.frame = { ...this.frame, hands: [], two: null };
  }

  /**
   * Called every rendered frame: carry each hand forward to now (for the
   * eye only), and expire hands whose source has gone quiet.
   */
  tick(now: number): void {
    for (const tr of this.tracks) this.project(tr, now);
    this.lastTick = now;
    let changed = false;
    for (const tr of this.tracks) {
      tr.hand.stale = this.staleness(now - tr.lastSeen);
      if (tr.hand.stale > this.grace) changed = true;
    }
    if (!changed) return;
    this.tracks = this.tracks.filter((tr) => {
      if (tr.hand.stale <= this.grace) return true;
      this.drop(tr);
      return false;
    });
    this.lastCountChange = now;
    this.publish(now, this.frame.source);
  }

  /**
   * How far ahead of the last detection a hand may be drawn: up to the time
   * the next detection is due, never further, so a hand that stops cannot
   * be drawn running on.
   */
  static readonly LEAD_MS = 0;
  static readonly MAX_AHEAD_MS = 90;
  /**
   * How the drawn hand moves between detections:
   *  'ease'  glides toward the latest detection (time constant EASE_MS):
   *          smooth, never overshoots, a little behind
   *  'ahead' carries the last detection forward along its velocity: less
   *          behind, but corrected with a small snap at each detection
   */
  // glide, 0.75 of an interval: on a recorded phone trace it was smoother
  // than easing at equal lag, and both shrink as tracking gets faster
  drawMode: 'ease' | 'ahead' | 'glide' = 'glide';
  /** glide: fraction of the detection interval each glide takes */
  static GLIDE = 0.8;
  /** landmark smoothing (One Euro), tuned on recorded phone traces */
  // chosen by replaying a recorded phone trace (tools/replay.ts): at equal
  // smoothness this setting trailed the hand least
  static FILTER = { minCutoff: 3, beta: 20, dCutoff: 1.2 };
  static EASE_MS = 26;
  private lastTick = -1;
  private project(tr: Track, now: number): void {
    const h = tr.hand;
    if (h.lm.length !== 21 || h.view.length !== 21) return;
    if (this.drawMode === 'glide') {
      // move from where the hand is drawn to the latest detection over about
      // one detection interval: continuous motion, no steps, no overshoot
      const g = tr.glide;
      if (!g) return;
      const k = Math.min(1, Math.max(0, (now - g.start) / Math.max(1, g.dur)));
      const e = k; // linear: constant speed between detections reads as smooth
      for (let i = 0; i < 21; i++) {
        const a = g.from[i], b = h.lm[i], o = h.view[i];
        o.x = a.x + (b.x - a.x) * e;
        o.y = a.y + (b.y - a.y) * e;
        o.z = a.z + (b.z - a.z) * e;
      }
      h.drawnCursor = { x: g.cursor.x + (h.cursor.x - g.cursor.x) * e, y: g.cursor.y + (h.cursor.y - g.cursor.y) * e };
      h.drawnGrip = { x: g.grip.x + (h.grip.x - g.grip.x) * e, y: g.grip.y + (h.grip.y - g.grip.y) * e };
      return;
    }
    if (this.drawMode === 'ease') {
      const dt = this.lastTick < 0 ? 16 : Math.min(100, Math.max(0, now - this.lastTick));
      const k = 1 - Math.exp(-dt / GestureEngine.EASE_MS);
      for (let i = 0; i < 21; i++) {
        const p = h.lm[i], o = h.view[i];
        o.x += (p.x - o.x) * k;
        o.y += (p.y - o.y) * k;
        o.z += (p.z - o.z) * k;
      }
      const c = h.drawnCursor, gr = h.drawnGrip;
      h.drawnCursor = { x: c.x + (h.cursor.x - c.x) * k, y: c.y + (h.cursor.y - c.y) * k };
      h.drawnGrip = { x: gr.x + (h.grip.x - gr.x) * k, y: gr.y + (h.grip.y - gr.y) * k };
      return;
    }
    if (tr.lmVel.length !== 21) return;
    const limit = Math.min(GestureEngine.MAX_AHEAD_MS, this.interval * 1.1);
    const ahead = Math.min(limit, Math.max(0, now - tr.lastSeen + GestureEngine.LEAD_MS)) / 1000;
    const k = 0.9 * ahead;
    for (let i = 0; i < 21; i++) {
      const p = h.lm[i], v = tr.lmVel[i], o = h.view[i];
      o.x = p.x + v.x * k;
      o.y = p.y + v.y * k;
      o.z = p.z + v.z * k * 0.5;
    }
  }

  private drop(tr: Track): void {
    if (tr.hand.pinching) {
      tr.hand.pinching = false;
      this.lastPinchEnd = tr.lastSeen;
      this.emit({ type: 'pinchend', hand: tr.hand });
    }
    this.emit({ type: 'leave', hand: tr.hand });
  }

  ingest(sample: HandsSample): GestureFrame {
    const { t, aspect, source } = sample;
    // motion runs on capture time; freshness runs on arrival time
    const arrival = sample.arrival ?? t;
    if (this.lastSample >= 0 && arrival > this.lastSample) {
      this.interval += (Math.min(250, arrival - this.lastSample) - this.interval) * 0.1;
    }
    this.lastSample = arrival;
    const raw = this.dedupe(sample.hands, aspect);
    const assigned = this.match(raw, aspect, t);
    const seen = new Set<Track>();

    for (const [r, tr0] of assigned) {
      let tr = tr0;
      if (!tr) {
        tr = this.createTrack(r, t);
        this.tracks.push(tr);
        this.lastCountChange = t;
      }
      seen.add(tr);
      this.update(tr, r, t, aspect, source, arrival);
      if (tr.born === t) this.emit({ type: 'enter', hand: tr.hand });
    }

    // a short grace keeps a hand (and its pinch) alive through a dropped frame
    this.tracks = this.tracks.filter((tr) => {
      if (seen.has(tr)) return true;
      tr.hand.stale = this.staleness(arrival - tr.lastSeen);
      if (tr.hand.stale <= this.grace) return true;
      this.drop(tr);
      this.lastCountChange = t;
      return false;
    });

    return this.publish(t, source);
  }

  private publish(t: number, source: SourceKind): GestureFrame {
    this.updateTwo(t);
    const hands = this.tracks.map((tr) => tr.hand).sort((a, b) => a.id - b.id);
    let two: TwoHands | null = null;
    if (this.twoIds) {
      const a = hands.find((h) => h.id === this.twoIds![0])!;
      const b = hands.find((h) => h.id === this.twoIds![1])!;
      const [l, r] = a.grip.x <= b.grip.x ? [a, b] : [b, a];
      const dx = (r.grip.x - l.grip.x) * this.screenAspect;
      const dy = r.grip.y - l.grip.y;
      two = {
        ids: this.twoIds,
        center: { x: (l.grip.x + r.grip.x) / 2, y: (l.grip.y + r.grip.y) / 2 },
        dist: Math.hypot(dx, dy),
        angle: Math.atan2(dy, dx),
      };
    }
    this.frame = { t, source, hands, two };
    return this.frame;
  }

  private updateTwo(t: number): void {
    const p = this.tracks.filter((tr) => tr.hand.pinching && tr.hand.stale <= this.grace);
    const ids: [number, number] | null =
      p.length >= 2 ? ([p[0].hand.id, p[1].hand.id].sort((a, b) => a - b) as [number, number]) : null;
    const same = ids && this.twoIds && ids[0] === this.twoIds[0] && ids[1] === this.twoIds[1];
    if (same) return;
    if (this.twoIds) {
      this.emit({ type: 'twoend', ids: this.twoIds });
      this.lastPinchEnd = t;
      this.lastTwoEnd = t;
    }
    this.twoIds = ids;
    if (ids) this.emit({ type: 'twostart', ids });
  }

  /** the detector occasionally reports one hand twice */
  private dedupe(hands: RawHand[], aspect: number): RawHand[] {
    if (hands.length < 2) return hands;
    const out: RawHand[] = [];
    for (const h of [...hands].sort((a, b) => b.score - a.score)) {
      const c = palmCenter(h.landmarks);
      const dup = out.some((o) => {
        const d = palmCenter(o.landmarks);
        return Math.hypot((c.x - d.x) * aspect, c.y - d.y) < 0.04;
      });
      if (!dup) out.push(h);
    }
    return out;
  }

  /**
   * Identity by position, never by label. The detector's left/right label
   * flickers and screen order flips whenever hands cross or a second hand
   * arrives; matching each detection to the nearest predicted track keeps a
   * hand's history (and its velocity) its own.
   */
  private match(raw: RawHand[], aspect: number, t: number): Array<[RawHand, Track | null]> {
    const centers = raw.map((r) => palmCenter(r.landmarks));
    const tracks = this.tracks;
    const cost = (di: number, ti: number) => {
      const tr = tracks[ti];
      const dt = Math.min(0.1, (t - (tr.lastT || t)) / 1000);
      const px = tr.center.x + tr.centerVel.x * dt;
      const py = tr.center.y + tr.centerVel.y * dt;
      return Math.hypot((centers[di].x - px) * aspect, centers[di].y - py);
    };
    let best: Array<number> = raw.map(() => -1);
    let bestScore = Infinity;
    // brute force over assignments: at most two hands, so at most a handful
    const assign = (di: number, used: Set<number>, cur: number[], score: number) => {
      if (di === raw.length) {
        // prefer more matches, then lower cost
        const unmatched = cur.filter((x) => x < 0).length;
        const s = score + unmatched * 1000;
        if (s < bestScore) {
          bestScore = s;
          best = [...cur];
        }
        return;
      }
      cur.push(-1);
      assign(di + 1, used, cur, score);
      cur.pop();
      for (let ti = 0; ti < tracks.length; ti++) {
        if (used.has(ti)) continue;
        const c = cost(di, ti);
        if (c > TUNING.matchDist) continue;
        used.add(ti);
        cur.push(ti);
        assign(di + 1, used, cur, score + c);
        cur.pop();
        used.delete(ti);
      }
    };
    assign(0, new Set(), [], 0);
    return raw.map((r, i) => [r, best[i] >= 0 ? tracks[best[i]] : null]);
  }

  private createTrack(r: RawHand, t: number): Track {
    const filters: OneEuro[] = [];
    // lighter than a typical setting: at low tracking rates every bit of
    // smoothing is felt as lag, and the drawing-ahead covers the rest
    const f = GestureEngine.FILTER;
    for (let i = 0; i < 63; i++) filters.push(new OneEuro(f.minCutoff, f.beta, f.dCutoff));
    const c = palmCenter(r.landmarks);
    return {
      hand: {
        id: this.nextId++, side: r.side, age: 0, pose: 'other', pinching: false, pinch: 0, lm: [], view: [], palm: 0.1,
        cursor: { x: 0.5, y: 0.5 }, grip: { x: 0.5, y: 0.5 }, vel: { x: 0, y: 0 },
        drawnCursor: { x: 0.5, y: 0.5 }, drawnGrip: { x: 0.5, y: 0.5 },
        ext: [0, 0, 0, 0], hold: 0, stale: 0,
      },
      filters, born: t, lastSeen: t, lastT: 0,
      center: c, centerVel: { x: 0, y: 0 },
      sideVote: r.side === 'Right' ? 1 : -1,
      onFrames: 0, offFrames: 0, onSince: 0, offSince: 0, holdMs: 0, holdFired: false,
      aimBeforeClick: null, clickOffset: { x: 0, y: 0 },
      openSince: -1, lastOpen: -1e9, lastStill: -1e9, trail: [], lmVel: [], glide: null,
    };
  }

  private update(tr: Track, r: RawHand, t: number, aspect: number, source: SourceKind, arrival = t): void {
    const h = tr.hand;
    const fresh = tr.lastT === 0;
    const dt = fresh ? 16 : Math.max(1, t - tr.lastT);
    tr.lastT = t;
    tr.lastSeen = arrival;
    h.stale = 0;
    h.age = t - tr.born;

    // label: majority vote, so one wrong frame cannot flip it
    tr.sideVote = Math.max(-8, Math.min(8, tr.sideVote + (r.side === 'Right' ? 1 : -1)));
    h.side = tr.sideVote >= 0 ? 'Right' : 'Left';

    const c = palmCenter(r.landmarks);
    if (!fresh) {
      const k = 1 - Math.exp(-dt / 60);
      tr.centerVel.x += (((c.x - tr.center.x) / dt) * 1000 - tr.centerVel.x) * k;
      tr.centerVel.y += (((c.y - tr.center.y) / dt) * 1000 - tr.centerVel.y) * k;
    }
    tr.center = c;

    const smooth = source === 'camera';
    const prev = h.lm;
    h.lm = r.landmarks.map((p, i) =>
      smooth
        ? {
            x: tr.filters[i * 3].filter(p.x, t),
            y: tr.filters[i * 3 + 1].filter(p.y, t),
            z: tr.filters[i * 3 + 2].filter(p.z, t),
          }
        : { x: p.x, y: p.y, z: p.z },
    );
    const lm = h.lm;
    // velocities for drawing ahead: from the last two smoothed positions,
    // lightly averaged. (The filter's own derivative is smoothed so heavily
    // that drawing with it trailed the hand by 50 ms on a phone.)
    const k = smooth ? 0.6 : 1;
    tr.lmVel = lm.map((p, i) => {
      const old = tr.lmVel[i] ?? { x: 0, y: 0, z: 0 };
      if (prev.length !== 21 || fresh) return { x: 0, y: 0, z: 0 };
      const vx = ((p.x - prev[i].x) / dt) * 1000, vy = ((p.y - prev[i].y) / dt) * 1000, vz = ((p.z - prev[i].z) / dt) * 1000;
      return { x: old.x + (vx - old.x) * k, y: old.y + (vy - old.y) * k, z: old.z + (vz - old.z) * k };
    });
    // the drawn hand starts where the hand is; after that it is moved by
    // project() at render rate, not reset by each detection
    if (fresh || h.view.length !== 21 || this.drawMode === 'ahead') h.view = lm.map((p) => ({ ...p }));
    if (this.drawMode === 'glide') {
      // the drawn cursor and grip set off from where the last glide had got
      // to at this arrival: a pure function of time, so a page that drew no
      // frame in between (busy, or hidden) never leaves them behind.
      // (h.cursor and h.grip still hold the last detection here.)
      const prev = tr.glide;
      const k0 = prev ? Math.min(1, Math.max(0, (arrival - prev.start) / Math.max(1, prev.dur))) : 1;
      const at = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: a.x + (b.x - a.x) * k0, y: a.y + (b.y - a.y) * k0 });
      tr.glide = {
        from: h.view.map((p) => ({ ...p })),
        cursor: prev ? at(prev.cursor, h.cursor) : { ...h.drawnCursor },
        grip: prev ? at(prev.grip, h.grip) : { ...h.drawnGrip },
        start: arrival,
        dur: this.interval * GestureEngine.GLIDE,
      };
      h.drawnCursor = { ...tr.glide.cursor };
      h.drawnGrip = { ...tr.glide.grip };
    }
    const d2 = (a: Point3, b: Point3) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

    const palm = (d2(lm[0], lm[5]) + d2(lm[0], lm[17]) + d2(lm[5], lm[17]) * 1.45) / 3;
    h.palm = palm;

    for (let f = 0; f < 4; f++) {
      const ratio = d2(lm[8 + f * 4], lm[0]) / Math.max(1e-4, d2(lm[5 + f * 4], lm[0]));
      h.ext[f] = clamp01((ratio - 1.15) / 0.55);
    }

    // pinch: normalised by hand size, with hysteresis and frame confirmation
    const ratio = d2(lm[4], lm[8]) / Math.max(1e-4, palm);
    h.pinch = clamp01((0.8 - ratio) / 0.6);
    const camera = source === 'camera';
    const confirm = camera ? TUNING.pinchConfirm : 1;
    const span = camera ? TUNING.pinchConfirmMs : 0;
    const wasPinching = h.pinching;
    if (!h.pinching) {
      if (ratio < TUNING.pinchOn) {
        if (tr.onFrames++ === 0) tr.onSince = t;
      } else tr.onFrames = 0;
      if (tr.onFrames >= confirm && t - tr.onSince >= span) h.pinching = true;
    } else {
      if (ratio > TUNING.pinchOff) {
        if (tr.offFrames++ === 0) tr.offSince = t;
      } else tr.offFrames = 0;
      if (tr.offFrames >= confirm && t - tr.offSince >= span) h.pinching = false;
    }
    if (h.pinching !== wasPinching) tr.onFrames = tr.offFrames = 0;

    // grip (manipulation) and cursor (interface)
    const g = gripOf(lm);
    const gx = toScreenX(g.x, source), gy = toScreenY(g.y, source);
    if (!fresh) {
      const k = 1 - Math.exp(-dt / 50);
      h.vel.x += (((gx - h.grip.x) / dt) * 1000 - h.vel.x) * k;
      h.vel.y += (((gy - h.grip.y) / dt) * 1000 - h.vel.y) * k;
    }
    h.grip = { x: gx, y: gy };

    const a = anchorOf(lm);
    let cx = toScreenX(a.x, source), cy = toScreenY(a.y, source);
    // click stabiliser: a click lands where the hand aimed before the fingers closed
    if (!h.pinching && h.pinch > 0.25 && !tr.aimBeforeClick) tr.aimBeforeClick = { ...h.cursor };
    if (h.pinch < 0.15) tr.aimBeforeClick = null;
    if (h.pinching && !wasPinching && tr.aimBeforeClick && source === 'camera') {
      tr.clickOffset = { x: tr.aimBeforeClick.x - cx, y: tr.aimBeforeClick.y - cy };
    }
    const decay = Math.exp(-dt / 140);
    tr.clickOffset.x *= decay;
    tr.clickOffset.y *= decay;
    cx = clamp01(cx + tr.clickOffset.x);
    cy = clamp01(cy + tr.clickOffset.y);
    h.cursor = { x: cx, y: cy };
    // the drawn cursor and grip start where the hand is, then follow it like the drawn hand
    if (fresh || this.drawMode === 'ahead') {
      h.drawnCursor = { ...h.cursor };
      h.drawnGrip = { ...h.grip };
      if (tr.glide) {
        tr.glide.cursor = { ...h.cursor };
        tr.glide.grip = { ...h.grip };
      }
    }

    const [ei, em, er, ep] = h.ext;
    h.pose = h.pinching
      ? 'pinch'
      : ei > 0.6 && em > 0.6 && er > 0.55 && ep > 0.45
        ? 'open'
        : ei > 0.6 && em < 0.4 && er < 0.4
          ? 'point'
          : ei < 0.35 && em < 0.35 && er < 0.35 && ep < 0.4
            ? 'fist'
            : 'other';
    // a frame or two of misread fingers does not close an open hand
    if (h.pose === 'open') {
      if (tr.openSince < 0) tr.openSince = t;
      tr.lastOpen = t;
    } else if (t - tr.lastOpen > TUNING.poseFlickerMs) tr.openSince = -1;

    if (h.pinching && !wasPinching) {
      tr.holdMs = 0;
      this.emit({ type: 'pinchstart', hand: h });
    }
    if (!h.pinching && wasPinching) {
      this.lastPinchEnd = t;
      this.emit({ type: 'pinchend', hand: h });
    }

    // stillness only counts once the velocity estimate has settled
    if (h.age > 160 && Math.hypot(h.vel.x, h.vel.y) < TUNING.stillSpeed) tr.lastStill = t;
    tr.trail.push({ t, x: gx, y: gy });
    while (tr.trail.length && t - tr.trail[0].t > TUNING.swipeWindowMs) tr.trail.shift();

    this.detectSwipe(tr, t);
    this.detectHold(tr, t, dt);
  }

  /** true while any hand holds a pinch: no sweeps or holds while working */
  private anyPinch(): boolean {
    return this.tracks.some((x) => x.hand.pinching);
  }

  private detectSwipe(tr: Track, t: number): void {
    const h = tr.hand;
    if (tr.openSince < 0 || h.pinching || tr.trail.length < 3) return;
    if (h.age < TUNING.settleMs) return;
    if (this.anyPinch()) return;
    if (t - this.lastSwipe < TUNING.swipeCooldownMs) return;
    if (t - this.lastPinchEnd < TUNING.quietAfterPinchMs) return;
    if (t - this.lastCountChange < TUNING.quietAfterCountChangeMs) return;
    if (t - this.lastTwoEnd < TUNING.quietAfterTwoMs) return;
    // the hand must have been open before the sweep began, not opening mid-flight
    const start = tr.trail[0];
    if (tr.openSince < 0 || tr.openSince > start.t) return;
    if (start.x < 0.06 || start.x > 0.94) return;
    if (start.t - tr.lastStill > TUNING.stillBeforeMs) return;
    const dx = h.grip.x - start.x;
    const dy = h.grip.y - start.y;
    if (Math.abs(dx) < TUNING.swipeDist) return;
    if (Math.abs(dy) > Math.abs(dx) * 0.5) return;
    if (Math.abs(h.vel.x) < TUNING.swipeSpeed || Math.sign(h.vel.x) !== Math.sign(dx)) return;
    this.lastSwipe = t;
    tr.holdMs = 0;
    tr.trail.length = 0;
    this.emit({ type: 'swipe', hand: h, dir: dx > 0 ? 1 : -1 });
  }

  private detectHold(tr: Track, t: number, dt: number): void {
    const h = tr.hand;
    const speed = Math.hypot(h.vel.x, h.vel.y);
    const ok =
      h.pose === 'open' &&
      speed < TUNING.holdMaxSpeed &&
      h.age > TUNING.settleMs &&
      !this.anyPinch() &&
      t - this.lastSwipe > 600;
    if (ok) tr.holdMs += dt;
    else {
      tr.holdMs = Math.max(0, tr.holdMs - dt * 4);
      if (tr.holdMs === 0) tr.holdFired = false;
    }
    h.hold = tr.holdFired ? 0 : clamp01(tr.holdMs / TUNING.holdMs);
    if (tr.holdMs >= TUNING.holdMs && !tr.holdFired) {
      tr.holdFired = true;
      h.hold = 0;
      this.emit({ type: 'hold', hand: h });
    }
  }
}
