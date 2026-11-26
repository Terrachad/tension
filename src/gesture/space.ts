import type { Point3, SourceKind } from '../input/types';

/**
 * Camera space → screen space. The screen shows a window cut from the camera
 * frame, and both the visitor's ghost and their drawn hand are mapped through
 * that same window, so the hand always sits on the hand.
 *
 * The window always has the screen's own shape, so the image is scaled evenly:
 * a circle in front of the camera stays a circle on screen, whatever the
 * camera's or the screen's proportions. (Stretching each axis to its own
 * comfortable range made a phone's portrait camera look pulled 1.5 times
 * taller than life.) Nobody reaches the very edges of a camera frame, so the
 * window is a little smaller than the largest that fits: `zoom` of it.
 */
export const REACH = { cx: 0.5, sx: 0.68, cy: 0.46, sy: 0.43 };

const fit = {
  /** fraction of the largest screen-shaped window the hands play in */
  zoom: 0.68,
  /** where the window sits vertically in the frame (hands rise to play) */
  centerY: 0.46,
  camAspect: 4 / 3,
  screenAspect: 16 / 9,
};

/**
 * A phone is held close: the hand already fills much of its camera, and a
 * smaller window would magnify its jitter. So phones use more of the frame.
 */
export function configureReach(handheld: boolean): void {
  // the zoom sets the gain from hand to screen, and the jitter with it: on
  // a phone, 0.9 puts 1.26 screen px on each camera px in both axes (the old
  // stretched mapping had 1.42 vertically); a desktop gets ~4.3 both ways
  fit.zoom = handheld ? 0.9 : 0.68;
  fit.centerY = handheld ? 0.5 : 0.46;
  refit();
}

/**
 * Call when the camera's or the screen's proportions change (camera start,
 * phone rotation, window resize). Returns true if the window moved.
 */
export function fitReach(camAspect = fit.camAspect, screenAspect = fit.screenAspect): boolean {
  if (camAspect > 0 && Number.isFinite(camAspect)) fit.camAspect = camAspect;
  if (screenAspect > 0 && Number.isFinite(screenAspect)) fit.screenAspect = screenAspect;
  return refit();
}

function refit(): boolean {
  // the largest window with the screen's shape that fits inside the frame
  const ratio = fit.screenAspect / fit.camAspect;
  const w = ratio > 1 ? 1 : ratio;
  const h = ratio > 1 ? 1 / ratio : 1;
  const sx = w * fit.zoom, sy = h * fit.zoom;
  const cy = Math.min(1 - sy / 2, Math.max(sy / 2, fit.centerY));
  const moved = sx !== REACH.sx || sy !== REACH.sy || cy !== REACH.cy;
  Object.assign(REACH, { cx: 0.5, sx, cy, sy });
  return moved;
}

export function isHandheld(): boolean {
  return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
}

export function toScreenX(x: number, source: SourceKind): number {
  return source === 'camera' ? (x - REACH.cx) / REACH.sx + 0.5 : x;
}

export function toScreenY(y: number, source: SourceKind): number {
  return source === 'camera' ? (y - REACH.cy) / REACH.sy + 0.5 : y;
}

/** palm centre: steadier than any single landmark */
export function palmCenter(lm: Point3[]): { x: number; y: number } {
  const ids = [0, 5, 9, 13, 17];
  let x = 0, y = 0;
  for (const i of ids) {
    x += lm[i].x;
    y += lm[i].y;
  }
  return { x: x / ids.length, y: y / ids.length };
}

/**
 * The grip: index and middle knuckles. They do not move when the fingertips
 * close or open, so a pinch never nudges what it is holding at the moment it
 * grabs or lets go.
 */
export function gripOf(lm: Point3[]): { x: number; y: number } {
  return { x: (lm[5].x + lm[9].x) / 2, y: (lm[5].y + lm[9].y) / 2 };
}
