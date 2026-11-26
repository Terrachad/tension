import { describe, expect, it } from 'vitest';
import { GestureEngine, type GestureEvent } from '../src/gesture/engine';
import { Conductor, type Command } from '../src/gesture/conductor';
import { synthHand, OPEN, POINT, type HandPose } from '../src/input/synthHand';
import type { RawHand } from '../src/input/types';

/**
 * Scripted performances through the real engine and conductor, sampled like
 * a 30 fps webcam with landmark jitter. Positions are camera space (0..1).
 */
const FPS = 30;
const ASPECT = 4 / 3;

type Script = (t: number) => Array<Partial<HandPose> | null>;

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function perform(
  script: Script,
  seconds: number,
  opts: {
    drop?: (t: number) => boolean;
    jitter?: number;
    at?: Array<[number, (c: Conductor) => void]>;
    fps?: number;
    /** ± ms of arrival-time wobble on each sample */
    clockJitter?: number;
  } = {},
) {
  const engine = new GestureEngine();
  engine.screenAspect = 16 / 9;
  const conductor = new Conductor(engine);
  const events: Array<GestureEvent & { t: number }> = [];
  const commands: Array<Command & { t: number }> = [];
  const frames: Array<{ t: number; ids: number[]; xs: number[] }> = [];
  let now = 0;
  engine.on((e) => events.push({ ...e, t: now }));
  const rand = rng(7);
  const jitter = opts.jitter ?? 0.0025;
  const fps = opts.fps ?? FPS;
  for (let i = 0; i <= seconds * fps; i++) {
    const t = i / fps;
    now = t * 1000 + (opts.clockJitter ? (rand() - 0.5) * 2 * opts.clockJitter : 0);
    const hands: RawHand[] = [];
    if (!opts.drop?.(t)) {
      for (const p of script(t)) {
        if (!p) continue;
        const h = synthHand({ x: 0.5, y: 0.5, size: 0.22, roll: 0, curl: OPEN, pinch: 0, side: 'Right', ...p }, ASPECT);
        for (const l of h.landmarks) {
          l.x += (rand() - 0.5) * jitter;
          l.y += (rand() - 0.5) * jitter;
        }
        hands.push(h);
      }
    }
    for (const [when, fn] of opts.at ?? []) if (Math.abs(t - when) < 0.5 / fps) fn(conductor);
    const f = engine.ingest({ t: now, aspect: ASPECT, hands, source: 'camera' });
    for (const c of conductor.update(f, 16 / 9)) commands.push({ ...c, t: now });
    frames.push({ t: now, ids: f.hands.map((h) => h.id), xs: f.hands.map((h) => h.grip.x) });
  }
  return { events, commands, frames };
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * Math.min(1, Math.max(0, k));
const count = (cs: Array<{ type: string }>, type: string) => cs.filter((c) => c.type === type).length;

describe('a second hand arriving', () => {
  it('does not sweep while the first hand turns the object', () => {
    const r = perform((t) => [
      { x: lerp(0.62, 0.5, t / 2), y: 0.5, curl: POINT, pinch: 1, side: 'Right' },
      t > 0.6 ? { x: lerp(0.02, 0.36, (t - 0.6) / 0.25), y: 0.55, curl: OPEN, side: 'Left' } : null,
    ], 2.2);
    expect(count(r.events, 'swipe')).toBe(0);
    expect(count(r.commands, 'swipe')).toBe(0);
    // the turning hand kept its identity the whole time
    const firstId = r.frames[1].ids[0];
    expect(r.frames.every((f) => f.ids.includes(firstId))).toBe(true);
  });

  it('does not sweep when it races in next to a resting open hand', () => {
    const r = perform((t) => [
      { x: 0.66, y: 0.5, curl: OPEN, side: 'Right' },
      t > 1 ? { x: lerp(-0.05, 0.38, (t - 1) / 0.2), y: 0.5, curl: OPEN, side: 'Left' } : null,
    ], 2.5);
    expect(count(r.commands, 'swipe')).toBe(0);
  });

  it('does not sweep when two hands come in together', () => {
    const r = perform((t) => [
      { x: lerp(1.05, 0.65, t / 0.25), y: 0.5, curl: OPEN, side: 'Right' },
      { x: lerp(-0.05, 0.35, t / 0.25), y: 0.5, curl: OPEN, side: 'Left' },
    ], 1.5);
    expect(count(r.commands, 'swipe')).toBe(0);
  });
});

describe('sweeping', () => {
  it('fires exactly once for a real sweep of a settled open hand', () => {
    const r = perform((t) => [{ x: t < 0.8 ? 0.7 : lerp(0.7, 0.3, (t - 0.8) / 0.22), y: 0.5, curl: OPEN }], 1.8);
    const sweeps = r.commands.filter((c) => c.type === 'swipe');
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0]).toMatchObject({ dir: -1 });
  });

  it('is ignored while the other hand is holding a pinch', () => {
    const r = perform((t) => [
      { x: 0.35, y: 0.5, curl: POINT, pinch: 1, side: 'Left' },
      { x: t < 0.9 ? 0.75 : lerp(0.75, 0.45, (t - 0.9) / 0.2), y: 0.45, curl: OPEN, side: 'Right' },
    ], 1.8);
    expect(count(r.commands, 'swipe')).toBe(0);
  });

  it('is ignored right after a turn is released', () => {
    const r = perform((t) => {
      const pinch = t < 1.0 ? 1 : 0;
      const x = t < 1.0 ? lerp(0.6, 0.55, t) : lerp(0.55, 0.25, (t - 1.05) / 0.2);
      return [{ x, y: 0.5, curl: t < 1.0 ? POINT : OPEN, pinch }];
    }, 1.8);
    expect(count(r.commands, 'swipe')).toBe(0);
  });

  it('is ignored for a slow drift', () => {
    const r = perform((t) => [{ x: lerp(0.75, 0.3, (t - 0.6) / 1.5), y: 0.5, curl: OPEN }], 2.5);
    expect(count(r.commands, 'swipe')).toBe(0);
  });
});

describe('two hands', () => {
  it('scales from the spread between the hands', () => {
    const r = perform((t) => {
      const spread = t < 0.5 ? 0.1 : lerp(0.1, 0.2, (t - 0.5) / 0.8);
      return [
        { x: 0.5 - spread, y: 0.5, curl: POINT, pinch: 1, side: 'Left', roll: 0.3 },
        { x: 0.5 + spread, y: 0.5, curl: POINT, pinch: 1, side: 'Right', roll: -0.3 },
      ];
    }, 1.6);
    const twos = r.commands.filter((c) => c.type === 'two') as Array<Extract<Command, { type: 'two' }>>;
    expect(count(r.commands, 'twostart')).toBe(1);
    // scale follows the knuckle-to-knuckle spread, which grows faster than
    // the palm spread here; what matters is that it grows and never reverses
    expect(twos.at(-1)!.scale).toBeGreaterThan(1.6);
    for (let i = 1; i < twos.length; i++) expect(twos[i].scale).toBeGreaterThan(twos[i - 1].scale - 0.03);
  });

  it('leaves the remaining hand spent when one lets go: no sudden turn', () => {
    const r = perform((t) => [
      { x: 0.35, y: 0.5, curl: POINT, pinch: t < 0.8 ? 1 : 0, side: 'Left' },
      { x: t < 0.8 ? 0.65 : lerp(0.65, 0.45, (t - 0.8) / 0.5), y: 0.5, curl: POINT, pinch: 1, side: 'Right' },
    ], 1.6);
    expect(count(r.commands, 'twoend')).toBe(1);
    const afterEnd = r.commands.filter((c) => c.t > 800);
    expect(count(afterEnd, 'turn')).toBe(0);
    expect(count(afterEnd, 'turnstart')).toBe(0);
  });

  it('a spent hand turns again once it re-pinches', () => {
    const r = perform((t) => [
      t < 1.2 ? { x: 0.35, y: 0.5, curl: POINT, pinch: t < 0.6 ? 1 : 0, side: 'Left' } : null,
      {
        x: t < 1.4 ? 0.65 : lerp(0.65, 0.5, (t - 1.4) / 0.4),
        y: 0.5, curl: POINT, pinch: t < 1.0 || t > 1.25 ? 1 : 0, side: 'Right',
      },
    ], 2.0);
    const late = r.commands.filter((c) => c.t > 1250);
    expect(count(late, 'turnstart')).toBe(1);
    expect(count(late, 'turn')).toBeGreaterThan(3);
  });
});

describe('robustness', () => {
  it('keeps a pinch through a dropped tracking frame', () => {
    const r = perform(() => [{ x: 0.5, y: 0.5, curl: POINT, pinch: 1 }], 1.2, {
      drop: (t) => Math.abs(t - 0.6) < 0.02,
    });
    expect(count(r.events, 'pinchend')).toBe(0);
  });

  it('keeps identities when hands pass each other', () => {
    const r = perform((t) => [
      { x: lerp(0.3, 0.7, t / 1.5), y: 0.3, curl: OPEN, side: 'Left' },
      { x: lerp(0.7, 0.3, t / 1.5), y: 0.7, curl: OPEN, side: 'Right' },
    ], 1.6);
    const first = r.frames[1];
    const last = r.frames.at(-1)!;
    const idOfLeftStarter = first.ids[first.xs.indexOf(Math.min(...first.xs))];
    const idx = last.ids.indexOf(idOfLeftStarter);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(last.xs[idx]).toBeGreaterThan(0.6);
  });

  it('never flickers a pinch at the threshold', () => {
    // fingers hovering right around the pinch distance
    const r = perform((t) => [{ x: 0.5, y: 0.5, curl: POINT, pinch: 0.8 + Math.sin(t * 40) * 0.04 }], 1.5, { jitter: 0.004 });
    expect(count(r.events, 'pinchstart')).toBeLessThanOrEqual(1);
  });

  it('holds only after the hand has settled, and only once', () => {
    const r = perform(() => [{ x: 0.55, y: 0.5, curl: OPEN }], 3.2);
    const holds = r.commands.filter((c) => c.type === 'hold');
    expect(holds).toHaveLength(1);
    expect(holds[0].t).toBeGreaterThan(1500);
  });

  it('throws the object with the speed of the hand, not the release twitch', () => {
    const r = perform((t) => [{ x: lerp(0.3, 0.7, t / 1.0), y: 0.5, curl: POINT, pinch: t < 0.8 ? 1 : 0 }], 1.2);
    const end = r.commands.find((c) => c.type === 'turnend') as Extract<Command, { type: 'turnend' }>;
    expect(end).toBeTruthy();
    // grip speed ≈ 0.4 camera widths/s, stretched by the reach remap (÷0.62)
    expect(end.vx).toBeGreaterThan(0.45);
    expect(end.vx).toBeLessThan(0.85);
  });
});

describe('the ghost performer', () => {
  it('performs a turn, a two-hand scale and exactly one sweep per loop', async () => {
    const { DemoSource } = await import('../src/input/demoSource');
    const { poseAt } = await import('../src/input/demoSource');
    const r = perform((t) => {
      const l = poseAt(t, 'l'), rr = poseAt(t, 'r');
      // the script is written in screen space; express it in camera space
      const cam = (p: HandPose | null) =>
        p && { ...p, x: (p.x - 0.5) * 0.62 + 0.5, y: (p.y - 0.5) * 0.56 + 0.46, size: p.size * 0.6 };
      return [cam(l), cam(rr)];
    }, DemoSource.LENGTH);
    expect(count(r.commands, 'turnstart')).toBeGreaterThanOrEqual(1);
    expect(count(r.commands, 'twostart')).toBe(1);
    expect(count(r.commands, 'swipe')).toBe(1);
  });
});

describe('after two hands', () => {
  it('hands falling away sideways after a two-hand move do not sweep', () => {
    const r = perform((t) => {
      const held = t < 1.0;
      const k = (t - 1.0) / 0.5;
      return [
        { x: held ? 0.38 : lerp(0.38, 0.05, k), y: 0.5, curl: held ? POINT : OPEN, pinch: held ? 1 : 0, side: 'Left', roll: 0.3 },
        { x: held ? 0.62 : lerp(0.62, 0.95, k), y: 0.5, curl: held ? POINT : OPEN, pinch: held ? 1 : 0, side: 'Right', roll: -0.3 },
      ];
    }, 2.0);
    expect(count(r.commands, 'twostart')).toBe(1);
    expect(count(r.commands, 'swipe')).toBe(0);
  });

  it('a hand passing through without pausing does not sweep', () => {
    // enters already moving and never pauses: a hand passing through
    const r = perform((t) => [{ x: lerp(0.85, 0.15, t / 1.0), y: 0.5, curl: OPEN }], 1.6);
    expect(count(r.commands, 'swipe')).toBe(0);
  });
});

describe('freshness', () => {
  it('a hand between camera frames is not stale', () => {
    const engine = new GestureEngine();
    const h = synthHand({ x: 0.5, y: 0.5, size: 0.22, roll: 0, curl: OPEN, pinch: 0, side: 'Right' }, ASPECT);
    engine.ingest({ t: 1000, aspect: ASPECT, hands: [h], source: 'camera' });
    engine.tick(1020);
    expect(engine.frame.hands[0].stale).toBe(0);
    engine.tick(1120);
    expect(engine.frame.hands[0].stale).toBeGreaterThan(0);
    engine.tick(1400);
    expect(engine.frame.hands).toHaveLength(0);
  });
});

describe('switching acts', () => {
  it('release() does not turn idle hands into phantom partners', () => {
    // hand B pinched earlier and now idles open; the act changes (release);
    // then hand A pinches alone: that is a turn, not a two-hand hold
    const r = perform((t) => [
      { x: 0.35, y: 0.5, curl: POINT, pinch: t > 1.6 ? 1 : 0, side: 'Left' },
      { x: 0.7, y: 0.45, curl: t > 0.3 && t < 0.6 ? POINT : OPEN, pinch: t > 0.3 && t < 0.6 ? 1 : 0, side: 'Right' },
    ], 2.2, { at: [[1.2, (c) => c.release()]] });
    const late = r.commands.filter((c) => c.t > 1500);
    expect(count(late, 'turnstart')).toBe(1);
    expect(count(late, 'twostart')).toBe(0);
  });

  it('after release(), the idle hand can still sweep', () => {
    const r = perform((t) => [
      { x: 0.7, y: 0.5, curl: OPEN, side: 'Right', ...(t > 1.4 ? { x: lerp(0.7, 0.3, (t - 1.4) / 0.22) } : {}) },
    ], 2.2, { at: [[0.8, (c) => c.release()]] });
    expect(count(r.commands, 'swipe')).toBe(1);
  });
});

describe('real tracking is messy, and gestures still land', () => {
  const sweep = (t: number) => (t < 0.8 ? 0.7 : lerp(0.7, 0.3, (t - 0.8) / 0.22));

  it('a sweep survives a dropped frame in the middle', () => {
    const r = perform((t) => [{ x: sweep(t), y: 0.5, curl: OPEN }], 1.8, { drop: (t) => Math.abs(t - 0.9) < 0.02 });
    expect(count(r.commands, 'swipe')).toBe(1);
  });

  it('a sweep survives two dropped frames', () => {
    const r = perform((t) => [{ x: sweep(t), y: 0.5, curl: OPEN }], 1.8, {
      drop: (t) => Math.abs(t - 0.87) < 0.02 || Math.abs(t - 0.93) < 0.02,
    });
    expect(count(r.commands, 'swipe')).toBe(1);
  });

  it('a sweep survives a misread finger frame', () => {
    const r = perform((t) => [{ x: sweep(t), y: 0.5, curl: Math.abs(t - 0.85) < 0.02 ? POINT : OPEN }], 1.8);
    expect(count(r.commands, 'swipe')).toBe(1);
  });

  it('a sweep survives heavy jitter', () => {
    const r = perform((t) => [{ x: sweep(t), y: 0.5, curl: OPEN }], 1.8, { jitter: 0.008 });
    expect(count(r.commands, 'swipe')).toBe(1);
  });

  it('a pinch-turn survives dropouts and keeps turning as one gesture', () => {
    const r = perform((t) => [{ x: lerp(0.65, 0.4, t / 1.5), y: 0.5, curl: POINT, pinch: 1 }], 1.6, {
      drop: (t) => [0.4, 0.8, 1.1].some((d) => Math.abs(t - d) < 0.02),
      jitter: 0.005,
    });
    expect(count(r.commands, 'turnstart')).toBe(1);
    expect(count(r.commands, 'turnend')).toBe(0);
    expect(count(r.commands, 'turn')).toBeGreaterThan(30);
  });
});

describe.each([10, 15, 20, 30, 60, 120])('at %i detections per second with clock wobble', (fps) => {
  // capture times wobble a little; never enough to run backwards
  const o = { fps, clockJitter: Math.min(15, 400 / fps), jitter: 0.004 };
  const sweep = (t: number) => (t < 0.9 ? 0.7 : lerp(0.7, 0.3, (t - 0.9) / 0.25));

  it('a real sweep lands exactly once', () => {
    const r = perform((t) => [{ x: sweep(t), y: 0.5, curl: OPEN }], 2.0, o);
    expect(count(r.commands, 'swipe')).toBe(1);
  });

  it('a second hand arriving does not sweep', () => {
    const r = perform((t) => [
      { x: lerp(0.62, 0.5, t / 2), y: 0.5, curl: POINT, pinch: 1, side: 'Right' },
      t > 0.6 ? { x: lerp(0.02, 0.36, (t - 0.6) / 0.25), y: 0.55, curl: OPEN, side: 'Left' } : null,
    ], 2.2, o);
    expect(count(r.commands, 'swipe')).toBe(0);
  });

  it('a pinch-turn is one gesture and keeps turning', () => {
    const r = perform((t) => [{ x: lerp(0.65, 0.4, t / 1.5), y: 0.5, curl: POINT, pinch: 1 }], 1.6, o);
    expect(count(r.commands, 'turnstart')).toBe(1);
    expect(count(r.commands, 'turnend')).toBe(0);
    expect(count(r.commands, 'turn')).toBeGreaterThan(fps * 0.8);
  });

  it('a throw keeps the speed of the hand', () => {
    const r = perform((t) => [{ x: lerp(0.3, 0.7, t / 1.0), y: 0.5, curl: POINT, pinch: t < 0.8 ? 1 : 0 }], 1.3, o);
    const end = r.commands.find((c) => c.type === 'turnend') as Extract<Command, { type: 'turnend' }>;
    expect(end).toBeTruthy();
    expect(end.vx).toBeGreaterThan(0.4);
    expect(end.vx).toBeLessThan(0.9);
  });

  it('a resting hand neither sweeps nor flickers away', () => {
    const r = perform(() => [{ x: 0.55, y: 0.5, curl: OPEN }], 2.0, o);
    expect(count(r.commands, 'swipe')).toBe(0);
    expect(count(r.events, 'leave')).toBe(0);
  });

  it('a misread pinch lasting 20 ms is not a pinch, however many frames it spans', () => {
    const r = perform((t) => [{ x: 0.5, y: 0.5, curl: POINT, pinch: t >= 0.6 && t < 0.62 ? 1 : 0 }], 1.2, { ...o, clockJitter: 0 });
    expect(count(r.events, 'pinchstart')).toBe(0);
  });

  it('a real pinch lands within two camera frames, and no later than 70 ms', () => {
    const r = perform((t) => [{ x: 0.5, y: 0.5, curl: POINT, pinch: t >= 0.6 ? 1 : 0 }], 1.2, { ...o, clockJitter: 0 });
    const start = r.events.find((e) => e.type === 'pinchstart');
    expect(start).toBeTruthy();
    expect(start!.t - 600).toBeLessThanOrEqual(Math.max(70, 2000 / fps + 1));
  });
});

describe('drawing ahead of detections', () => {
  it('in ahead mode, a moving hand is drawn ahead along its motion, and never far ahead', () => {
    const engine = new GestureEngine();
    engine.drawMode = 'ahead';
    let t = 0;
    let x = 0.3;
    for (let i = 0; i < 20; i++) {
      t = i * 100; // a slow 10 Hz tracker
      x = 0.3 + i * 0.02; // moving right at 0.2 image widths per second
      const h = synthHand({ x, y: 0.5, size: 0.22, roll: 0, curl: OPEN, pinch: 0, side: 'Right' }, ASPECT);
      engine.ingest({ t, aspect: ASPECT, hands: [h], source: 'camera' });
    }
    const hand = engine.frame.hands[0];
    const measured = hand.lm[9].x;
    engine.tick(t + 60); // a rendered frame between detections
    const drawn = hand.view[9].x;
    expect(drawn).toBeGreaterThan(measured);
    // at most ~110 ms of travel at this speed
    expect(drawn - measured).toBeLessThan(0.2 * 0.12);
  });

  for (const mode of ['ease', 'glide'] as const)
  it(`in ${mode} mode, the drawn hand moves to each detection without stepping back or overshooting`, () => {
    const engine = new GestureEngine();
    engine.drawMode = mode;
    const drawn: number[] = [];
    let measured = 0;
    for (let i = 0; i < 12; i++) {
      const x = 0.3 + i * 0.02;
      const h = synthHand({ x, y: 0.5, size: 0.22, roll: 0, curl: OPEN, pinch: 0, side: 'Right' }, ASPECT);
      engine.ingest({ t: i * 66, aspect: ASPECT, hands: [h], source: 'camera' });
      measured = engine.frame.hands[0].lm[9].x;
      // four rendered frames per detection, as on a 60 Hz screen at 15 Hz tracking
      for (let f = 1; f <= 4; f++) {
        engine.tick(i * 66 + f * 16);
        drawn.push(engine.frame.hands[0].view[9].x);
      }
    }
    // monotonic: never steps backwards while the hand moves forwards
    for (let i = 1; i < drawn.length; i++) expect(drawn[i]).toBeGreaterThanOrEqual(drawn[i - 1] - 1e-9);
    // never past the latest detection
    expect(drawn.at(-1)!).toBeLessThanOrEqual(measured + 1e-9);
  });

  it('a still hand is drawn where it is', () => {
    const engine = new GestureEngine();
    for (let i = 0; i < 20; i++) {
      const h = synthHand({ x: 0.5, y: 0.5, size: 0.22, roll: 0, curl: OPEN, pinch: 0, side: 'Right' }, ASPECT);
      engine.ingest({ t: i * 100, aspect: ASPECT, hands: [h], source: 'camera' });
    }
    engine.tick(1960);
    const hand = engine.frame.hands[0];
    expect(Math.abs(hand.view[9].x - hand.lm[9].x)).toBeLessThan(0.002);
  });
});

describe('the drawn cursor and grip', () => {
  // a hand sweeping at constant speed, seen by a 30 fps camera, drawn at 120 Hz
  const run = () => {
    const engine = new GestureEngine();
    const cur: number[] = [];
    const grip: number[] = [];
    const seen: number[] = [];
    let t = 1000;
    for (let i = 0; i < 40; i++) {
      t += 1000 / 30;
      const x = 0.3 + i * 0.008;
      engine.ingest({ t, arrival: t, aspect: ASPECT, source: 'camera', hands: [synthHand({ x, y: 0.5, size: 0.22, roll: 0, curl: OPEN, pinch: 0, side: 'Right' }, ASPECT)] });
      for (let k = 0; k < 4; k++) {
        engine.tick(t + (k * 1000) / 120);
        const h = engine.frame.hands[0];
        cur.push(h.drawnCursor.x);
        grip.push(h.drawnGrip.x);
        seen.push(h.cursor.x);
      }
    }
    return { cur: cur.slice(40), grip: grip.slice(40), seen: seen.slice(40) };
  };

  it('move on display frames between camera frames, never stepping back', () => {
    const { cur, grip } = run();
    for (const xs of [cur, grip]) {
      const d = xs.slice(1).map((v, i) => v - xs[i]);
      const dir = Math.sign(xs.at(-1)! - xs[0]);
      expect(d.every((v) => v * dir >= -1e-9)).toBe(true);
      // four display frames per camera frame: at least three of them move
      expect(d.filter((v) => Math.abs(v) > 1e-6).length / d.length).toBeGreaterThan(0.7);
    }
  });

  it('never run past where the hand was last seen', () => {
    const { cur, seen } = run();
    const dir = Math.sign(cur.at(-1)! - cur[0]);
    expect(cur.every((v, i) => (seen[i] - v) * dir >= -1e-9)).toBe(true);
  });
});
