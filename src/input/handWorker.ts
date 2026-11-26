import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

/**
 * Hand detection, off the main thread. The page sends camera frames as small
 * ImageBitmaps; the worker answers each with landmarks. The render loop
 * never waits for the model, so a slow phone loses tracking rate, not frame
 * rate.
 *
 * Watching for a second hand is expensive: with room for two, the model keeps
 * searching the whole frame for the second one on every frame, even while
 * only one is up (measured on a Snapdragon 8 Gen 3: 29 ms per frame for one
 * hand, 46 ms for two). So, by default, one model follows one hand, and a
 * second model looks for a second hand a few times a second. When it finds
 * one, it takes over until that hand has been gone for a moment.
 */
export type ToWorker =
  /** numHands 1 or 2 fixes it; 0 (default) adapts */
  | { type: 'init'; base: string; delegate: 'GPU' | 'CPU'; numHands?: number }
  | { type: 'frame'; bitmap: ImageBitmap; t: number; seq: number };

export type FromWorker =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'failed'; message: string }
  | {
      type: 'result';
      seq: number;
      t: number;
      ms: number;
      /** how many hands the model that answered was watching for */
      watching: number;
      /**
       * a look for a second hand that found none: its landmarks come from a
       * different model than the frames around it, and drawing them makes the
       * hand jump, so the page should only count this frame, not use it
       */
      probeOnly?: boolean;
      landmarks: Array<Array<{ x: number; y: number; z: number }>>;
      handedness: Array<{ name: string; score: number }>;
      width: number;
      height: number;
    };

/** time between looks for a second hand, ms (in time, not frames: the camera may run at 30 or 120) */
const PROBE_MS = 250;
/** time with one hand before the two-hand model hands back, ms */
const RELEASE_MS = 600;

let one: HandLandmarker | null = null;
let two: HandLandmarker | null = null;
let fixed = 0;
let watchingTwo = false;
/** timestamp of the last frame given to a model (VIDEO mode needs them rising) */
let lastT = 0;
let lastProbe = -Infinity;
let singleSince = -1;

// typed locally: pulling in the webworker lib would retype the whole app
const scope = self as unknown as {
  postMessage(m: FromWorker): void;
  onmessage: ((ev: MessageEvent<ToWorker>) => void) | null;
};
const post = (m: FromWorker) => scope.postMessage(m);

async function init(base: string, delegate: 'GPU' | 'CPU', numHands = 0): Promise<void> {
  // the ES-module flavour of the wasm loader is the one a module worker can import
  const files = await FilesetResolver.forVisionTasks(`${base}mediapipe/wasm`, true);
  const make = async (n: number) => {
    // MediaPipe's loader sets a global ModuleFactory and clears it once a
    // model is built. On a page, building another re-runs the loader script;
    // in a module worker the loader is a cached ES module that never re-runs,
    // so the factory must be put back by hand before each model.
    const loader = (await import(/* @vite-ignore */ files.wasmLoaderPath)) as { default?: unknown };
    (self as unknown as { ModuleFactory?: unknown }).ModuleFactory = loader.default;
    return HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${base}mediapipe/hand_landmarker.task`, delegate },
      runningMode: 'VIDEO',
      numHands: n,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });
  };
  fixed = numHands;
  if (numHands === 2) two = await make(2);
  else one = await make(1);
  // the GPU builds its programs on the first frame, not when the model
  // loads: measured 1.4-2.5 s on a desktop, longer than the page waits for
  // a frame. One blank frame now keeps that inside "loading the model".
  await warm(one ?? two);
  // one delegate per worker: the page decides the fallback order
  post({ type: 'ready', delegate });
  // the second-hand watcher loads after the first is already tracking
  if (numHands === 0) {
    try {
      two = await make(2);
      await warm(two);
    } catch (e) {
      console.warn('second-hand model unavailable; tracking one hand', e);
    }
  }
}

async function warm(model: HandLandmarker | null): Promise<void> {
  if (!model) return;
  try {
    const blank = await createImageBitmap(new ImageData(256, 192));
    // VIDEO mode wants rising timestamps; real frames carry the page clock, far above this
    lastT = Math.max(lastT, 1) + 0.01;
    model.detectForVideo(blank, lastT);
    blank.close();
  } catch (e) {
    console.warn('hand model warm-up failed', e);
  }
}

function pick(t: number): { model: HandLandmarker; n: number } | null {
  if (fixed === 1) return one ? { model: one, n: 1 } : null;
  if (fixed === 2) return two ? { model: two, n: 2 } : null;
  if (!two) return one ? { model: one, n: 1 } : null;
  if (watchingTwo) return { model: two, n: 2 };
  if (t - lastProbe >= PROBE_MS) {
    lastProbe = t;
    return { model: two, n: 2 };
  }
  return { model: one!, n: 1 };
}

scope.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === 'init') {
    try {
      await init(m.base, m.delegate, m.numHands);
    } catch (e) {
      post({ type: 'failed', message: String(e) });
    }
    return;
  }
  if (m.type === 'frame') {
    const { bitmap } = m;
    // VIDEO mode needs strictly increasing timestamps
    const t = Math.max(m.t, lastT + 0.01);
    const use = pick(t);
    if (!use) {
      bitmap.close();
      return;
    }
    lastT = t;
    const start = performance.now();
    try {
      const res = use.model.detectForVideo(bitmap, t);
      const found = res.landmarks.length;
      const probing = fixed === 0 && use.n === 2 && !watchingTwo;
      if (fixed === 0 && use.n === 2) {
        if (found >= 2) {
          watchingTwo = true;
          singleSince = -1;
        } else if (watchingTwo) {
          if (singleSince < 0) singleSince = t;
          else if (t - singleSince >= RELEASE_MS) {
            watchingTwo = false;
            singleSince = -1;
          }
        }
      }
      post({
        type: 'result',
        seq: m.seq,
        t: m.t,
        ms: performance.now() - start,
        watching: use.n,
        probeOnly: probing && found < 2,
        landmarks: res.landmarks.map((l) => l.map((p) => ({ x: p.x, y: p.y, z: p.z }))),
        handedness: res.handedness.map((h) => ({ name: h[0]?.categoryName ?? '', score: h[0]?.score ?? 0 })),
        width: bitmap.width,
        height: bitmap.height,
      });
    } catch (e) {
      post({ type: 'result', seq: m.seq, t: m.t, ms: 0, watching: use.n, landmarks: [], handedness: [], width: bitmap.width, height: bitmap.height });
      console.warn('hand detection failed', e);
    } finally {
      bitmap.close();
    }
  }
};
