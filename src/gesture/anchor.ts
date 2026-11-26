import type { Point3 } from '../input/types';

/**
 * Where a hand "aims". Fingertips tremble and drift as a pinch closes, the
 * index knuckle barely moves, so aim from a blend of the knuckle and the
 * thumb–index midpoint: steady, yet still visibly under the fingers.
 */
export function anchorOf(lm: Point3[]): { x: number; y: number } {
  const k = lm[5], a = lm[4], b = lm[8];
  return {
    x: k.x * 0.55 + (a.x + b.x) * 0.225,
    y: k.y * 0.55 + (a.y + b.y) * 0.225,
  };
}
