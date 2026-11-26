import type { Point3, RawHand, Side } from './types';

/**
 * A parametric hand: enough anatomy that the gesture engine cannot tell it
 * from a tracked one. Used by the pointer source (no camera) and the demo
 * choreography that plays before anyone grants camera access.
 */
export interface HandPose {
  /** palm centre in image space 0..1 */
  x: number;
  y: number;
  /** wrist→middle-knuckle length in image-height units */
  size: number;
  /** in-plane rotation, radians, 0 = fingers up */
  roll: number;
  /** curl per finger 0 (straight) … 1 (fist): thumb, index, middle, ring, pinky */
  curl: [number, number, number, number, number];
  /** 0 open … 1 thumb and index tips touching */
  pinch: number;
  side: Side;
}

const KNUCKLES: Array<[number, number]> = [
  [-0.36, -0.94], // index
  [-0.11, -1.0], // middle
  [0.13, -0.95], // ring
  [0.34, -0.82], // pinky
];
const SEGMENTS: number[][] = [
  [0.43, 0.26, 0.22],
  [0.49, 0.31, 0.24],
  [0.45, 0.28, 0.22],
  [0.34, 0.22, 0.19],
];
const SPLAY = [-0.13, -0.03, 0.07, 0.17];
const BEND = [1.25, 1.55, 1.2];

function finger(base: [number, number], seg: number[], splay: number, curl: number): Point3[] {
  const out: Point3[] = [{ x: base[0], y: base[1], z: 0 }];
  let px = base[0], py = base[1], pz = 0, angle = 0;
  for (let i = 0; i < 3; i++) {
    angle += BEND[i] * curl;
    const len = seg[i];
    // bend folds the finger toward the camera-facing palm: y shortens, z grows
    const up = Math.cos(angle) * len;
    px += Math.sin(splay) * up;
    py -= Math.cos(splay) * up;
    pz -= Math.sin(angle) * len;
    out.push({ x: px, y: py, z: pz });
  }
  return out;
}

export function synthHand(p: HandPose, aspect = 1): RawHand {
  const local: Point3[] = new Array(21);
  local[0] = { x: 0, y: 0, z: 0 };

  for (let f = 0; f < 4; f++) {
    const pts = finger(KNUCKLES[f], SEGMENTS[f], SPLAY[f], p.curl[f + 1]);
    for (let j = 0; j < 4; j++) local[5 + f * 4 + j] = pts[j];
  }

  // thumb: a short chain swinging across the palm as it curls
  const tc = p.curl[0];
  const thumb: Array<[number, number]> = [
    [-0.26, -0.2],
    [-0.5, -0.42],
    [-0.66 + tc * 0.3, -0.62 - tc * 0.02],
    [-0.78 + tc * 0.52, -0.8 + tc * 0.12],
  ];
  for (let j = 0; j < 4; j++) local[1 + j] = { x: thumb[j][0], y: thumb[j][1], z: -0.05 * j };

  // pinch: index folds a little, thumb tip meets it
  if (p.pinch > 0) {
    const k = p.pinch;
    const idx = finger(KNUCKLES[0], SEGMENTS[0], SPLAY[0], Math.max(p.curl[1], 0.42 * k));
    for (let j = 0; j < 4; j++) local[5 + j] = idx[j];
    const tip = local[8];
    const meet = { x: tip.x - 0.035, y: tip.y + 0.03, z: tip.z };
    const t4 = local[4], t3 = local[3];
    local[4] = { x: t4.x + (meet.x - t4.x) * k, y: t4.y + (meet.y - t4.y) * k, z: t4.z + (meet.z - t4.z) * k };
    local[3] = {
      x: t3.x + (meet.x - 0.12 - t3.x) * k * 0.6,
      y: t3.y + (meet.y + 0.14 - t3.y) * k * 0.6,
      z: t3.z,
    };
  }

  const mirror = p.side === 'Left' ? -1 : 1;
  const c = Math.cos(p.roll), s = Math.sin(p.roll);
  // place the palm centre (≈ 0.45 up the palm) at (x, y)
  const landmarks = local.map((q) => {
    const lx = q.x * mirror, ly = q.y + 0.48;
    return {
      x: p.x + ((lx * c - ly * s) * p.size) / aspect,
      y: p.y + (lx * s + ly * c) * p.size,
      z: q.z * p.size,
    };
  });
  return { side: p.side, score: 1, landmarks };
}

export const OPEN: HandPose['curl'] = [0, 0, 0, 0, 0];
export const POINT: HandPose['curl'] = [0.7, 0, 0.95, 0.95, 0.95];
export const FIST: HandPose['curl'] = [0.8, 1, 1, 1, 1];
