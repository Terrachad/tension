import { synthHand, OPEN, POINT, type HandPose } from './synthHand';
import type { HandSource, HandsSample, RawHand } from './types';

/**
 * The ghost performer. While nobody is playing, a pair of drawn hands walks
 * through the repertoire: reach in, pinch, turn and let it coast, then both
 * hands open the specimen up. It runs through the real gesture engine, so it
 * doubles as a repeatable test of every gesture.
 */
interface Key {
  t: number;
  r?: Partial<HandPose> | null;
  l?: Partial<HandPose> | null;
}

const ease = (k: number) => k * k * (3 - 2 * k);

// times in seconds; poses in screen space (0..1); null = hand absent
const SCRIPT: Key[] = [
  { t: 0, r: null, l: null },
  { t: 0.6, r: { x: 1.1, y: 0.62, pinch: 0, curl: OPEN, roll: -0.35 } },
  { t: 1.8, r: { x: 0.66, y: 0.5, pinch: 0, curl: OPEN, roll: -0.2 } },
  { t: 2.4, r: { x: 0.64, y: 0.5, pinch: 0, curl: POINT, roll: -0.15 } },
  { t: 2.8, r: { x: 0.64, y: 0.5, pinch: 1, curl: POINT, roll: -0.15 } },
  { t: 3.9, r: { x: 0.38, y: 0.54, pinch: 1, curl: POINT, roll: -0.05 } },
  { t: 4.05, r: { x: 0.35, y: 0.545, pinch: 0, curl: POINT, roll: -0.05 } },
  { t: 5.4, r: { x: 0.42, y: 0.56, pinch: 0, curl: OPEN, roll: -0.15 } },
  { t: 6.2, r: { x: 0.6, y: 0.52, pinch: 0, curl: POINT, roll: -0.25 }, l: { x: -0.1, y: 0.55, pinch: 0, curl: OPEN, roll: 0.3 } },
  { t: 7.2, r: { x: 0.56, y: 0.5, pinch: 0, curl: POINT, roll: -0.3 }, l: { x: 0.44, y: 0.5, pinch: 0, curl: POINT, roll: 0.3 } },
  { t: 7.6, r: { x: 0.56, y: 0.5, pinch: 1, curl: POINT, roll: -0.3 }, l: { x: 0.44, y: 0.5, pinch: 1, curl: POINT, roll: 0.3 } },
  { t: 9.0, r: { x: 0.7, y: 0.44, pinch: 1, curl: POINT, roll: -0.5 }, l: { x: 0.3, y: 0.56, pinch: 1, curl: POINT, roll: 0.5 } },
  { t: 10.2, r: { x: 0.58, y: 0.5, pinch: 1, curl: POINT, roll: -0.3 }, l: { x: 0.42, y: 0.5, pinch: 1, curl: POINT, roll: 0.3 } },
  { t: 10.6, r: { x: 0.6, y: 0.5, pinch: 0, curl: OPEN, roll: -0.3 }, l: { x: 0.4, y: 0.5, pinch: 0, curl: OPEN, roll: 0.3 } },
  // the left hand bows out; the right settles, open, then sweeps the piece away
  { t: 11.4, r: { x: 0.64, y: 0.5, pinch: 0, curl: OPEN, roll: -0.2 }, l: { x: 0.3, y: 1.15, pinch: 0, curl: OPEN, roll: 0.4 } },
  { t: 11.5, l: null },
  { t: 12.5, r: { x: 0.66, y: 0.5, pinch: 0, curl: OPEN, roll: -0.15 } },
  { t: 12.74, r: { x: 0.22, y: 0.52, pinch: 0, curl: OPEN, roll: 0.1 } },
  { t: 13.3, r: { x: 0.16, y: 0.56, pinch: 0, curl: OPEN, roll: 0.15 } },
  { t: 14.0, r: { x: -0.2, y: 0.62, pinch: 0, curl: OPEN, roll: 0.3 } },
  { t: 14.2, r: null },
  { t: 16.0, r: null, l: null },
];

const BASE: HandPose = { x: 0.5, y: 0.5, size: 0.2, roll: 0, curl: OPEN, pinch: 0, side: 'Right' };

function lerpPose(a: Partial<HandPose>, b: Partial<HandPose>, k: number, side: 'Left' | 'Right'): HandPose {
  const A = { ...BASE, ...a }, B = { ...BASE, ...b };
  const e = ease(k);
  return {
    x: A.x + (B.x - A.x) * e,
    y: A.y + (B.y - A.y) * e,
    size: A.size + (B.size - A.size) * e,
    roll: A.roll + (B.roll - A.roll) * e,
    pinch: A.pinch + (B.pinch - A.pinch) * e,
    curl: A.curl.map((c, i) => c + (B.curl[i] - c) * e) as HandPose['curl'],
    side,
  };
}

export function poseAt(t: number, which: 'r' | 'l'): HandPose | null {
  const side = which === 'r' ? 'Right' : 'Left';
  const keys = SCRIPT.filter((k) => k[which] !== undefined);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t < a.t || t >= b.t) continue;
    const pa = a[which], pb = b[which];
    if (!pa) return null;
    if (!pb) return lerpPose(pa, pa, 0, side);
    return lerpPose(pa, pb, (t - a.t) / (b.t - a.t), side);
  }
  return null;
}

export class DemoSource implements HandSource {
  readonly kind = 'demo' as const;
  onSample: ((s: HandsSample) => void) | null = null;
  private raf = 0;
  private t0 = 0;
  private active = false;
  /** loop the performance; false plays once */
  loop = true;
  onEnd: (() => void) | null = null;

  static readonly LENGTH = SCRIPT[SCRIPT.length - 1].t;

  async start(): Promise<void> {
    this.active = true;
    this.t0 = performance.now();
    const tick = () => {
      if (!this.active) return;
      const now = performance.now();
      let t = (now - this.t0) / 1000;
      if (t > DemoSource.LENGTH) {
        if (!this.loop) {
          this.onEnd?.();
          return;
        }
        this.t0 = now;
        t = 0;
      }
      const hands: RawHand[] = [];
      const r = poseAt(t, 'r');
      const l = poseAt(t, 'l');
      const aspect = innerWidth / innerHeight;
      if (l) hands.push(synthHand(l, aspect));
      if (r) hands.push(synthHand(r, aspect));
      this.onSample?.({ t: now, aspect, hands, source: 'demo' });
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  stop(): void {
    this.active = false;
    cancelAnimationFrame(this.raf);
  }
}
