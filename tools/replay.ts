/**
 * Replays a recorded ?diag motion trace (diag-reports/*.json, version 4)
 * through the real gesture engine, rendering at 60 Hz, and scores each
 * setting on what a person sees:
 *
 *   lag     how far the drawn hand trails the real hand, in ms (capture-time
 *           truth, so it includes the device's own pipeline delay)
 *   jerk    frame-to-frame unevenness of the drawn hand while it moves (px of
 *           a 640 px wide frame): steps, snaps and jitter all raise it
 *   still   how much a hand held still wanders on screen (px)
 *
 *   npx vite-node tools/replay.ts [report.json]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { GestureEngine } from '../src/gesture/engine';

type Sample = [string, number, number, number, number, Array<{ s: number; p: number[] }>];
const dir = resolve(__dirname, '../diag-reports');
const file =
  process.argv[2] ??
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => resolve(dir, f))
    .filter((f) => {
      const d = JSON.parse(readFileSync(f, 'utf8'));
      return d.version >= 4 && !d.kind && Array.isArray(d.samples);
    })
    .sort()
    .at(-1)!;
const report = JSON.parse(readFileSync(file, 'utf8'));
const samples: Sample[] = report.samples;
const cam = report.camera?.settings ?? { width: 480, height: 640 };
const aspect = cam.width / cam.height;
const W = 640;
// version 4 stored raw camera x; version 5 stores the mirrored (selfie) x
const mirrorX = (x: number) => (report.mirrored ? x : 1 - x);

type Pt = { t: number; x: number; y: number };
const LM = 9; // middle knuckle: the steadiest point of the hand

function at(s: Pt[], t: number): Pt {
  if (t <= s[0].t) return s[0];
  for (let i = 1; i < s.length; i++) {
    if (s[i].t >= t) {
      const k = (t - s[i - 1].t) / (s[i].t - s[i - 1].t || 1);
      return { t, x: s[i - 1].x + (s[i].x - s[i - 1].x) * k, y: s[i - 1].y + (s[i].y - s[i - 1].y) * k };
    }
  }
  return s[s.length - 1];
}

interface Setting {
  name: string;
  minCutoff: number;
  beta: number;
  mode: 'ease' | 'ahead' | 'raw' | 'glide';
  glide?: number;
  easeMs: number;
}

function run(phase: string, set: Setting) {
  const ph = samples.filter((s) => s[0] === phase && s[5].length);
  if (ph.length < 8) return null;
  GestureEngine.FILTER = { minCutoff: set.minCutoff, beta: set.beta, dCutoff: 1.2 };
  GestureEngine.EASE_MS = set.easeMs;
  GestureEngine.GLIDE = set.glide ?? 1;
  const engine = new GestureEngine();
  engine.drawMode = set.mode === 'raw' ? 'ease' : set.mode;
  // truth: the raw detections at the moment the camera captured them
  const truth: Pt[] = ph.map((s) => ({ t: s[1], x: mirrorX(s[5][0].p[LM * 3]), y: s[5][0].p[LM * 3 + 1] }));
  const drawn: Pt[] = [];
  let next = 0;
  const start = ph[0][3], end = ph[ph.length - 1][3];
  for (let T = start; T <= end; T += 1000 / 60) {
    while (next < ph.length && ph[next][3] <= T) {
      const s = ph[next++];
      engine.ingest({
        t: s[1],
        arrival: s[3],
        aspect,
        source: 'camera',
        hands: s[5].map((h) => ({
          side: 'Right' as const,
          score: h.s,
          landmarks: Array.from({ length: 21 }, (_, i) => ({ x: mirrorX(h.p[i * 3]), y: h.p[i * 3 + 1], z: h.p[i * 3 + 2] })),
        })),
      });
    }
    engine.tick(T);
    const h = engine.frame.hands[0];
    if (!h) continue;
    const src = set.mode === 'raw' ? h.lm : h.view;
    if (src.length === 21) drawn.push({ t: T, x: src[LM].x, y: src[LM].y });
  }
  if (drawn.length < 20) return null;
  // lag: shift that best aligns the drawn path with the true path
  let lag = 0, best = Infinity;
  for (let L = 0; L <= 300; L += 4) {
    let e = 0, n = 0;
    for (const d of drawn) {
      if (d.t - L < truth[0].t || d.t - L > truth[truth.length - 1].t) continue;
      const tr = at(truth, d.t - L);
      e += (d.x - tr.x) ** 2 + (d.y - tr.y) ** 2;
      n++;
    }
    if (n && e / n < best) {
      best = e / n;
      lag = L;
    }
  }
  // jerk: RMS of the second difference of the drawn path, per rendered frame
  let j = 0, jn = 0;
  for (let i = 2; i < drawn.length; i++) {
    const ax = drawn[i].x - 2 * drawn[i - 1].x + drawn[i - 2].x;
    const ay = drawn[i].y - 2 * drawn[i - 1].y + drawn[i - 2].y;
    j += (ax * W) ** 2 + (ay * W) ** 2;
    jn++;
  }
  // wander of a still hand
  const mx = drawn.reduce((a, d) => a + d.x, 0) / drawn.length, my = drawn.reduce((a, d) => a + d.y, 0) / drawn.length;
  const spread = Math.sqrt(drawn.reduce((a, d) => a + ((d.x - mx) * W) ** 2 + ((d.y - my) * W) ** 2, 0) / drawn.length);
  return { lag, jerk: Math.sqrt(j / jn), spread };
}

const settings: Setting[] = [];
settings.push({ name: 'raw (no smoothing, no easing)', minCutoff: 1e6, beta: 0, mode: 'raw', easeMs: 1 });
for (const [mc, b] of [[1.0, 6], [1.6, 9], [2.2, 14], [3.0, 20], [1.0, 20]] as const) {
  for (const ease of [1, 16, 26, 40, 60]) {
    settings.push({ name: `oneEuro ${mc}/${b} · ease ${ease}ms`, minCutoff: mc, beta: b, mode: 'ease', easeMs: ease });
  }
  settings.push({ name: `oneEuro ${mc}/${b} · ahead`, minCutoff: mc, beta: b, mode: 'ahead', easeMs: 26 });
  for (const g of [0.6, 0.8, 1.0, 1.2]) {
    settings.push({ name: `oneEuro ${mc}/${b} · glide ${g}`, minCutoff: mc, beta: b, mode: 'glide', easeMs: 26, glide: g });
  }
}

console.log(`trace: ${file}`);
console.log(`camera ${cam.width}x${cam.height}, ${samples.length} detections`);
const pad = (s: string, n: number) => (s + ' '.repeat(n)).slice(0, n);
console.log(pad('setting', 34), pad('slow lag', 10), pad('slow jerk', 10), pad('fast lag', 10), pad('fast jerk', 10), pad('pinch jerk', 11), 'still px');
for (const set of settings) {
  const slow = run('slow', set), fast = run('fast', set), pinch = run('pinch', set), still = run('still', set);
  if (!slow || !fast) continue;
  console.log(
    pad(set.name, 34),
    pad(`${slow.lag} ms`, 10),
    pad(slow.jerk.toFixed(2), 10),
    pad(`${fast.lag} ms`, 10),
    pad(fast.jerk.toFixed(2), 10),
    pad(pinch ? pinch.jerk.toFixed(2) : '-', 11),
    still ? still.spread.toFixed(2) : '-',
  );
}
