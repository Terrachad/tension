/**
 * The one contract every hand source honours. Landmarks follow the MediaPipe
 * 21-point topology, in mirrored image space: x 0..1 left→right as the viewer
 * sees themselves, y 0..1 top→bottom, z relative depth (same scale as x).
 */
export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export type Side = 'Left' | 'Right';

export interface RawHand {
  side: Side;
  score: number;
  landmarks: Point3[];
}

export type SourceKind = 'camera' | 'demo';

export interface HandsSample {
  /** ms, performance.now() timebase: when the camera captured the frame */
  t: number;
  /** ms, same timebase: when the landmarks reached the page (defaults to t) */
  arrival?: number;
  /** width / height of the frame the landmarks were measured in */
  aspect: number;
  hands: RawHand[];
  source: SourceKind;
}

export interface HandSource {
  readonly kind: SourceKind;
  start(): Promise<void>;
  stop(): void;
  onSample: ((s: HandsSample) => void) | null;
}

/** Landmark indices, named once so the gesture code reads like anatomy. */
export const L = {
  WRIST: 0,
  THUMB_CMC: 1, THUMB_MCP: 2, THUMB_IP: 3, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_DIP: 7, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_DIP: 11, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_DIP: 15, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_DIP: 19, PINKY_TIP: 20,
} as const;

export const BONES: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export const TIPS = [4, 8, 12, 16, 20] as const;
