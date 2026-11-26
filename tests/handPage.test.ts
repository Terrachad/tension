import { describe, expect, it } from 'vitest';
import { GestureEngine } from '../src/gesture/engine';
import { HandPage, type PageTarget } from '../src/web/handPage';
import { synthHand, OPEN, type HandPose } from '../src/input/synthHand';

/**
 * The hand controller for web pages, against a recording target: what a page
 * hears for each gesture, including the ways a gesture can go wrong.
 */
type Call = [string, ...number[]] | [string, string];

function makeRig(opts: { hold?: boolean; ms?: number } = {}) {
  const frameMs = opts.ms ?? 33;
  const engine = new GestureEngine();
  const calls: Call[] = [];
  const target: PageTarget = {
    hover: (x, y) => void calls.push(['hover', x, y]),
    press: (x, y) => void calls.push(['press', x, y]),
    move: (x, y) => void calls.push(['move', x, y]),
    release: (x, y, vx, vy) => void calls.push(['release', x, y, vx, vy]),
    cancel: () => void calls.push(['cancel']),
    leave: () => void calls.push(['leave']),
    key: (k) => void calls.push(['key', k]),
    tick: () => {},
  };
  const sweeps: number[] = [];
  const page = new HandPage(engine, target, {
    map: (cx, cy) => ({ x: cx * 1000, y: cy * 800 }),
    size: () => ({ w: 1000, h: 800 }),
    onSweep: (d) => void sweeps.push(d),
    onHold: opts.hold ? undefined : undefined,
  });
  let t = 1000;
  const step = (hands: HandPose[], ms = frameMs) => {
    t += ms;
    engine.ingest({ t, arrival: t, aspect: 4 / 3, source: 'camera', hands: hands.map((p) => synthHand(p, 4 / 3)) });
    engine.tick(t);
    page.update(engine.frame, ms / 1000);
  };
  const quiet = (ms: number) => {
    // no detections: the hand has gone
    const end = t + ms;
    while (t < end) {
      t += frameMs;
      engine.tick(t);
      page.update(engine.frame, frameMs / 1000);
    }
  };
  // a display frame with no new camera frame
  const render = (ms: number) => {
    t += ms;
    engine.tick(t);
    page.update(engine.frame, ms / 1000);
  };
  return { engine, page, calls, sweeps, step, quiet, render, frameMs, kinds: () => calls.map((c) => c[0]) };
}

const hand = (over: Partial<HandPose> = {}): HandPose => ({ x: 0.5, y: 0.5, size: 0.17, roll: 0, curl: OPEN, pinch: 0, side: 'Right', ...over });

// gestures take the same time at any camera rate, so each helper takes
// as many frames as that time holds
const frames = (r: ReturnType<typeof makeRig>, ms: number) => Math.max(1, Math.round(ms / r.frameMs));
function settle(r: ReturnType<typeof makeRig>, p: HandPose, n = 20) {
  for (let i = 0, k = frames(r, n * 33); i < k; i++) r.step([p]);
}
function pinch(r: ReturnType<typeof makeRig>, p: HandPose, to = 1) {
  const k = frames(r, 200);
  for (let i = 0; i <= k; i++) r.step([{ ...p, pinch: (to * i) / k }]);
}
function open(r: ReturnType<typeof makeRig>, p: HandPose) {
  const k = frames(r, 200);
  for (let i = k; i >= 0; i--) r.step([{ ...p, pinch: i / k }]);
}

describe.each([33, 16, 8])('hands on a web page, a camera frame every %i ms', (ms) => {
  const rig = (opts: { hold?: boolean } = {}) => makeRig({ ...opts, ms });
  it('an open hand hovers, and a pinch clicks at the aim', () => {
    const r = rig();
    const p = hand();
    settle(r, p);
    expect(r.kinds()).toContain('hover');
    pinch(r, p);
    open(r, p);
    const k = r.kinds();
    expect(k.indexOf('press')).toBeGreaterThan(-1);
    expect(k.indexOf('release')).toBeGreaterThan(k.indexOf('press'));
    expect(k).not.toContain('cancel');
  });

  it('the hover point moves on every display frame, not only on camera frames', () => {
    const r = rig();
    const p = hand();
    settle(r, p);
    const n0 = r.calls.length;
    // the hand moves; the display draws four frames for each camera frame
    for (let i = 1; i <= 12; i++) {
      r.step([{ ...p, x: 0.5 + i * 0.01 }], 1);
      for (let k = 0; k < 3; k++) r.render(r.frameMs / 4);
    }
    const xs = (r.calls.slice(n0).filter((c) => c[0] === 'hover') as Array<[string, number, number]>).map((c) => c[1]);
    const moved = xs.slice(1).filter((x, i) => Math.abs(x - xs[i]) > 0.01).length;
    expect(moved / (xs.length - 1)).toBeGreaterThan(0.6);
  });

  it('a pinch that travels moves what it pressed, following the knuckles', () => {
    const r = rig();
    const p = hand();
    settle(r, p);
    pinch(r, p);
    const n = frames(r, 330);
    for (let i = 1; i <= n; i++) r.step([{ ...p, pinch: 1, y: 0.5 - (i / n) * 0.1 }]);
    open(r, { ...p, y: 0.4 });
    const moves = r.calls.filter((c) => c[0] === 'move') as Array<[string, number, number]>;
    expect(moves.length).toBeGreaterThan(5);
    // the hand rose, so the point it drags rose with it
    expect(moves[moves.length - 1][2]).toBeLessThan(moves[0][2] - 30);
  });

  it('a hand that leaves mid-press cancels, and is never clicked', () => {
    const r = rig();
    const p = hand();
    settle(r, p);
    pinch(r, p);
    r.quiet(1200);
    const k = r.kinds();
    expect(k).toContain('cancel');
    expect(k.lastIndexOf('release')).toBeLessThan(k.indexOf('press'));
    expect(k[k.length - 1]).toBe('leave');
  });

  it('a second hand arriving never steals the first one’s press', () => {
    const r = rig();
    const a = hand({ x: 0.62 });
    const b = hand({ x: 0.3, side: 'Left' });
    settle(r, a);
    pinch(r, a);
    // the other hand comes in and pinches too
    const n = frames(r, 330);
    for (let i = 0; i < n; i++) r.step([{ ...a, pinch: 1 }, { ...b, pinch: Math.min(1, (i / n) * 1.7) }]);
    open(r, a);
    const presses = r.calls.filter((c) => c[0] === 'press').length;
    expect(presses).toBe(1);
    expect(r.kinds()).not.toContain('cancel');
  });

  it('a pinch outside the page (on the chrome around it) presses nothing', () => {
    const r = rig();
    const engine = new GestureEngine();
    const calls: string[] = [];
    const page = new HandPage(
      engine,
      { hover: () => {}, press: () => void calls.push('press'), move: () => {}, release: () => void calls.push('release'), cancel: () => {}, leave: () => {}, key: () => {}, tick: () => {} },
      { map: () => null, size: () => ({ w: 1000, h: 800 }) },
    );
    let t = 0;
    const p = hand();
    for (let i = 0, n = frames(r, 1000); i < n; i++) {
      t += ms;
      engine.ingest({ t, arrival: t, aspect: 4 / 3, source: 'camera', hands: [synthHand({ ...p, pinch: i > n / 2 ? 1 : 0 }, 4 / 3)] });
      engine.tick(t);
      page.update(engine.frame, ms / 1000);
    }
    expect(calls).toEqual([]);
    expect(r.calls).toEqual([]);
  });

  it('an open palm held still means Escape', () => {
    const r = rig();
    const p = hand();
    settle(r, p, 70);
    expect(r.calls.some((c) => c[0] === 'key' && c[1] === 'Escape')).toBe(true);
  });

  it('switched off, it lets go and stays quiet', () => {
    const r = rig();
    const p = hand();
    settle(r, p);
    pinch(r, p);
    r.page.reset();
    r.page.enabled = false;
    const n = r.calls.length;
    open(r, p);
    settle(r, p);
    expect(r.kinds()).toContain('cancel');
    expect(r.calls.slice(n).filter((c) => c[0] === 'press' || c[0] === 'release')).toEqual([]);
  });
});
