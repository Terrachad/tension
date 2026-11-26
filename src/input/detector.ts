import type { FromWorker, ToWorker } from './handWorker';

/**
 * Where the MediaPipe runtime and model live (a folder holding mediapipe/).
 * The app's own build serves them beside itself; an embedding page sets it.
 */
let BASE = new URL(import.meta.env.DEV ? import.meta.env.BASE_URL : '..', import.meta.env.DEV ? location.href : import.meta.url).href;
export function setAssetBase(url: string): void {
  BASE = new URL(url.endsWith('/') ? url : `${url}/`, location.href).href;
}
const REMEMBER = 'tension.detector.v1';

/**
 * How many hands the model watches for. Two is what two-hand gestures need,
 * but while only one hand is up a two-hand model searches the whole frame for
 * the other on every frame; one hand skips that search and is tracked from
 * its last position (measured on a Snapdragon 8 Gen 3 under load: 41 ms a
 * frame against 70). Pages driven by one hand should ask for one.
 */
let HANDS: 1 | 2 = 2;
export function setHandCount(n: 1 | 2): void {
  HANDS = n;
  // a model built for the other count is no use: the next ask builds afresh
  if (current && current.hands !== n) current.close();
}
/** frames sent to the model: plenty for 21 landmarks, far cheaper to move */
const MAX_FRAME_WIDTH = 480;

export interface Detection {
  landmarks: Array<Array<{ x: number; y: number; z: number }>>;
  handedness: Array<{ name: string; score: number }>;
  ms: number;
  /** time spent preparing the frame on the page (worker path), ms */
  prepMs?: number;
  /** how many hands the answering model was watching for */
  watching?: number;
  /** a look for a second hand that found none: count it, do not draw it */
  probeOnly?: boolean;
}

export type PathName = 'worker · GPU' | 'main · GPU' | 'worker · CPU' | 'main · CPU';

export interface Detector {
  readonly name: PathName;
  /** how many hands it watches for */
  readonly hands: number;
  /** frames it can usefully have in flight at once */
  readonly concurrency: number;
  /** false once the detector has died; ask getDetector() for a new one */
  readonly alive: boolean;
  detect(video: HTMLVideoElement, t: number): Promise<Detection>;
  close(): void;
}

type Delegate = 'GPU' | 'CPU';

/** Preferred: the model runs in a worker; frames travel as ImageBitmaps. */
class WorkerDetector implements Detector {
  // one frame at a time: on a phone two in flight raised the rate but
  // added ~50 ms of delay, and delay is what the hand feels; on a desktop
  // at 60 fps a second frame in flight bought nothing measurable
  readonly concurrency = 1;
  alive = true;
  private seq = 0;
  /** answers so far: the first may still be building GPU programs */
  private answered = 0;
  /**
   * a hand has been found: the landmark model runs only then, so its own
   * first run (and its GPU programs) waits for the first hand
   */
  private sawHand = false;
  private pending = new Map<number, { resolve: (d: Detection) => void; reject: (e: Error) => void; timer: number }>();

  private constructor(
    private worker: Worker,
    readonly name: PathName,
    readonly hands: number,
  ) {}

  /**
   * numHands 2 (default) is one model watching for both hands. 0 adapts (one
   * hand, a second model looking for a second): measured on a phone with a
   * 30 fps camera it bought no extra rate and threw away frames, so it is
   * kept only for the tracking check.
   */
  static create(delegate: Delegate, numHands = 2): Promise<WorkerDetector> {
    return new Promise((resolve, reject) => {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./handWorker.ts', import.meta.url), { type: 'module' });
      } catch (e) {
        reject(e);
        return;
      }
      // generous: on a slow link most of this is the 22 MB download
      const timeout = window.setTimeout(() => {
        worker.terminate();
        reject(new Error('hand worker timed out'));
      }, 120000);
      worker.onerror = (e) => {
        clearTimeout(timeout);
        worker.terminate();
        reject(new Error(e.message || 'hand worker failed to start'));
      };
      worker.onmessage = (ev: MessageEvent<FromWorker>) => {
        const m = ev.data;
        if (m.type === 'ready') {
          clearTimeout(timeout);
          const d = new WorkerDetector(worker, delegate === 'GPU' ? 'worker · GPU' : 'worker · CPU', numHands);
          worker.onmessage = (e2: MessageEvent<FromWorker>) => d.receive(e2.data);
          worker.onerror = () => d.die(new Error('hand worker crashed'));
          resolve(d);
        } else if (m.type === 'failed') {
          clearTimeout(timeout);
          worker.terminate();
          reject(new Error(m.message));
        }
      };
      worker.postMessage({ type: 'init', base: BASE, delegate, numHands } satisfies ToWorker);
    });
  }

  private receive(m: FromWorker): void {
    if (m.type !== 'result') return;
    const p = this.pending.get(m.seq);
    if (!p) return;
    this.answered++;
    if (m.landmarks.length) this.sawHand = true;
    this.pending.delete(m.seq);
    clearTimeout(p.timer);
    p.resolve({ landmarks: m.landmarks, handedness: m.handedness, ms: m.ms, watching: m.watching, probeOnly: m.probeOnly });
  }

  private die(e: Error): void {
    if (!this.alive) return;
    this.alive = false;
    this.worker.terminate();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
    forget(this);
  }

  async detect(video: HTMLVideoElement, t: number): Promise<Detection> {
    if (!this.alive) throw new Error('hand worker is gone');
    const w = Math.min(video.videoWidth, MAX_FRAME_WIDTH);
    const h = Math.round((w * video.videoHeight) / Math.max(1, video.videoWidth));
    const t0 = performance.now();
    const bitmap = await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' });
    const prepMs = performance.now() - t0;
    const seq = ++this.seq;
    return new Promise<Detection>((resolve, reject) => {
      // a frame that never comes back means a hung worker: replace it. The
      // first frames, and the first with a hand, get longer: a slow GPU may
      // still be building the programs for the model that frame runs.
      const timer = window.setTimeout(() => this.die(new Error('hand worker stopped answering')), this.answered < 3 || !this.sawHand ? 15000 : 2500);
      this.pending.set(seq, { resolve: (d) => resolve({ ...d, prepMs }), reject, timer });
      this.worker.postMessage({ type: 'frame', bitmap, t, seq } satisfies ToWorker, [bitmap]);
    });
  }

  close(): void {
    this.die(new Error('closed'));
  }
}

/** Fallback: the same model on the main thread (older Safari, no OffscreenCanvas). */
class MainDetector implements Detector {
  readonly concurrency = 1;
  alive = true;
  private constructor(
    private landmarker: import('@mediapipe/tasks-vision').HandLandmarker,
    readonly name: PathName,
    readonly hands: number,
  ) {}

  static async create(delegate: Delegate, numHands = 2): Promise<MainDetector> {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
    const landmarker = await HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${BASE}mediapipe/hand_landmarker.task`, delegate },
      runningMode: 'VIDEO',
      numHands,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });
    return new MainDetector(landmarker, delegate === 'GPU' ? 'main · GPU' : 'main · CPU', numHands);
  }

  async detect(video: HTMLVideoElement, t: number): Promise<Detection> {
    const start = performance.now();
    const res = this.landmarker.detectForVideo(video, t);
    return {
      landmarks: res.landmarks.map((l) => l.map((p) => ({ x: p.x, y: p.y, z: p.z }))),
      handedness: res.handedness.map((h) => ({ name: h[0]?.categoryName ?? '', score: h[0]?.score ?? 0 })),
      ms: performance.now() - start,
      watching: this.hands,
    };
  }

  close(): void {
    this.alive = false;
    this.landmarker.close();
    forget(this);
  }
}

const MAKERS: Record<PathName, () => Promise<Detector>> = {
  'worker · GPU': () => WorkerDetector.create('GPU', HANDS),
  'main · GPU': () => MainDetector.create('GPU', HANDS),
  'worker · CPU': () => WorkerDetector.create('CPU', HANDS),
  'main · CPU': () => MainDetector.create('CPU', HANDS),
};

/** build one specific path, outside the shared detector (diagnostics) */
export function createPath(name: PathName, numHands = 2): Promise<Detector> {
  const gpu = name.endsWith('GPU') ? 'GPU' : 'CPU';
  return name.startsWith('worker') ? WorkerDetector.create(gpu, numHands) : MainDetector.create(gpu, numHands || 2);
}

/** the order to try paths in: GPU before thread, with URL overrides */
export function pathOrder(): PathName[] {
  const q = new URLSearchParams(location.search);
  let order: PathName[] = ['worker · GPU', 'main · GPU', 'worker · CPU', 'main · CPU'];
  if (q.has('mainthread')) order = order.filter((n) => n.startsWith('main'));
  if (q.has('cpu')) order = order.filter((n) => n.endsWith('CPU'));
  return order;
}

/** URL overrides mean "test this path", so never calibrate them away */
export function pathForced(): boolean {
  const q = new URLSearchParams(location.search);
  return q.has('mainthread') || q.has('cpu');
}

export function remembered(): PathName | null {
  try {
    const v = localStorage.getItem(REMEMBER) as PathName | null;
    return v && v in MAKERS ? v : null;
  } catch {
    return null;
  }
}

export function remember(name: PathName): void {
  try {
    localStorage.setItem(REMEMBER, name);
  } catch {
    /* private mode */
  }
}

let shared: Promise<Detector> | null = null;
let current: Detector | null = null;

function forget(d: Detector): void {
  if (current === d) {
    current = null;
    shared = null;
  }
}

/**
 * The detector for this page: the path that proved fastest on this device
 * last time, else the default order (GPU worker first). Created on first ask
 * and kept warm.
 */
export function getDetector(): Promise<Detector> {
  if (shared) return shared;
  let order = pathOrder();
  const best = remembered();
  if (best && !pathForced() && order.includes(best)) order = [best, ...order.filter((n) => n !== best)];
  shared = (async () => {
    let last: unknown;
    for (const name of order) {
      try {
        let d = await MAKERS[name]();
        // the hand count changed while this one was loading
        if (d.hands !== HANDS) {
          d.close();
          d = await MAKERS[name]();
        }
        current = d;
        return d;
      } catch (e) {
        last = e;
        console.info(`Tension: hand detection via ${name} unavailable.`, e);
      }
    }
    throw last;
  })();
  shared.catch(() => {
    shared = null; // allow a retry on the next ask
  });
  return shared;
}

/** replace the current detector with a specific path (used by calibration) */
export async function useDetector(name: PathName): Promise<Detector> {
  const d = await MAKERS[name]();
  const old = current;
  current = d;
  shared = Promise.resolve(d);
  if (old && old !== d) old.close();
  return d;
}

/** start loading quietly when the visitor seems likely to use the camera */
export function prewarm(): void {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return;
  void getDetector().catch(() => {});
}
