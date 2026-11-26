import { getDetector, pathForced, pathOrder, remember, remembered, useDetector, type Detector, type PathName } from './detector';
import type { HandSource, HandsSample, RawHand, Side } from './types';
import { fitReach } from '../gesture/space';

/** below this many detections a second (or 80% of what the camera delivers), try the other ways of running the model */
const GOOD_RATE = 18;
const TRIAL_MS = 2200;

/** what tracking is actually doing, measured on this device */
export interface TrackingStats {
  /** where the model runs */
  path: string;
  /** hands the model watches for */
  hands: number;
  /** new camera frames per second, as delivered (not as configured) */
  cameraFps: number;
  /** the frame rate the camera says it is set to, and the most it offers */
  cameraSetFps: number | null;
  cameraMaxFps: number | null;
  /** detections per second */
  detectFps: number;
  /** model time per frame, ms (smoothed) */
  modelMs: number;
  /** from the camera capturing a frame to its landmarks reaching the page, ms (smoothed) */
  delayMs: number;
  /**
   * What holds tracking back here: 'camera' when every delivered frame is
   * detected, 'model' when the model is busy back to back (1000 / model ms),
   * 'page' when frames wait on a busy page between detections. null while
   * there is too little to tell.
   */
  limit: 'camera' | 'model' | 'page' | null;
  width: number;
  height: number;
}

/**
 * Live tracking. Each decoded camera frame is offered to the detector; a
 * worker detector takes two at a time, so preparing the next frame overlaps
 * with detecting this one. If tracking starts slow, the camera tries the
 * other paths (worker or page, GPU or CPU), keeps the fastest, and remembers
 * it for this device.
 */
export class CameraSource implements HandSource {
  readonly kind = 'camera' as const;
  onSample: ((s: HandsSample) => void) | null = null;
  readonly video: HTMLVideoElement;
  private detector: Detector | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private inFlight = 0;
  private timer = 0;
  private gen = 0;
  /** model time for the last frame, ms */
  inferenceMs = 0;
  /** detections per second, measured */
  rate = 0;
  private rateCount = 0;
  private rateAt = 0;
  /** skip inference (tab hidden and nothing needs it) */
  paused = false;
  onStage: ((stage: 'camera' | 'model') => void) | null = null;
  onLost: (() => void) | null = null;
  /** calibration progress, for the status line */
  onTuning: ((tuning: boolean) => void) | null = null;

  /** frame rate to ask the camera for: a preference, never a demand */
  private readonly fps: number;

  constructor(opts: { frameRate?: number } = {}) {
    this.fps = Math.max(15, Math.min(240, opts.frameRate ?? 60));
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.setAttribute('playsinline', '');
    // frame callbacks only fire reliably for a video that is in the page, so
    // it lives there: two pixels, transparent, beneath the stage
    this.video.setAttribute('aria-hidden', 'true');
    this.video.style.cssText =
      'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1';
    document.body.appendChild(this.video);
  }

  get where(): string {
    return this.detector ? this.detector.name : '—';
  }

  async start(): Promise<void> {
    // preferences, never demands: a camera that cannot give 60 fps at 640x480
    // (low light, an older webcam) still starts, and one that refuses even
    // these gets a bare request. Most webcams deliver 30; a camera that can
    // do 60 at any size is scaled down to this one by the browser.
    const streamP = navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: this.fps }, facingMode: 'user' },
      })
      .catch((e: DOMException) => {
        if (e?.name !== 'OverconstrainedError' && e?.name !== 'NotReadableError') throw e;
        return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      });
    const detectorP = getDetector();
    detectorP.catch(() => {}); // reported below, once the stream is settled
    // permission prompt and model warm-up run in parallel
    const stream = await streamP;
    this.onStage?.('model');
    try {
      this.detector = await detectorP;
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (this.running) this.onLost?.();
    });
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();
    // the screen's window into the frame takes the frame's shape; a phone
    // turned on its side turns its camera too
    const fitFrame = () => {
      if (this.video.videoWidth) fitReach(this.video.videoWidth / this.video.videoHeight);
    };
    fitFrame();
    this.video.addEventListener('resize', fitFrame);
    const set = stream.getVideoTracks()[0]?.getSettings?.().frameRate;
    this.frameMs = 1000 / (set && set > 0 ? Math.min(set, 240) : 30);
    this.running = true;
    this.rateAt = this.camAt = performance.now();
    this.schedule();
    void this.calibrate();
  }

  /**
   * Measure the current path; if it is slow, audition the others. A trial is
   * only worth keeping if it ran in the open: stopped, paused or hidden
   * midway, it measured nothing, so calibration puts back what it started
   * with and remembers nothing.
   */
  private async calibrate(): Promise<void> {
    if (pathForced()) return;
    const gone = () => !this.running || !this.detector || this.paused || document.hidden;
    await this.sleep(TRIAL_MS + 600);
    if (gone()) return;
    const first = this.detector!.name;
    const firstRate = this.rate;
    if (this.keepsUp()) {
      remember(first);
      return;
    }
    if (remembered() === first) return; // already the best this device has
    const results: Array<[PathName, number]> = [[first, firstRate]];
    this.onTuning?.(true);
    try {
      // main-thread paths track fast but freeze the page (20 fps measured on
      // a flagship phone); calibration only ever chooses between workers
      for (const name of pathOrder().filter((n) => n.startsWith('worker'))) {
        if (name === first) continue;
        if (gone()) return this.restore(first);
        try {
          await this.swap(name);
          await this.sleep(TRIAL_MS);
          if (gone()) return this.restore(first);
          results.push([name, this.rate]);
          if (this.keepsUp()) break;
        } catch (e) {
          console.info(`Tension: ${name} could not run here.`, e);
        }
      }
      // the clearly fastest; a near tie goes to the one tried first (GPU before CPU)
      let best = results[0];
      for (const r of results) if (r[1] > best[1] * 1.1) best = r;
      const bestName = best[0];
      if (this.running && this.detector?.name !== bestName) {
        try {
          await this.swap(bestName);
        } catch {
          /* keep whatever is running */
        }
      }
      if (this.running && this.detector) remember(this.detector.name);
      console.info('Tension: tracking paths measured', Object.fromEntries(results.map(([n, r]) => [n, r.toFixed(1)])));
    } finally {
      this.onTuning?.(false);
    }
  }

  /**
   * The model keeps up: it detects (nearly) every frame the camera delivers,
   * or at least GOOD_RATE a second. Tracking cannot run faster than the
   * camera, so a 15 fps camera in dim light is not a slow path.
   */
  private keepsUp(): boolean {
    const bar = this.cameraFps > 0 ? Math.min(GOOD_RATE, this.cameraFps * 0.8) : GOOD_RATE;
    return this.rate >= bar;
  }

  /** an interrupted calibration goes back to the path it started from */
  private async restore(first: PathName): Promise<void> {
    if (this.detector?.name === first) return;
    if (!this.running) {
      // the camera is off: still hand the next start the path it began with
      void useDetector(first).catch(() => {});
      return;
    }
    try {
      await this.swap(first);
    } catch {
      /* keep whatever is running */
    }
  }

  private async swap(name: PathName): Promise<void> {
    const d = await useDetector(name);
    // the camera stopped while the new path was loading: leave it be
    if (!this.running) return;
    this.detector = d;
    this.inFlight = 0;
    this.rateCount = 0;
    this.rateAt = performance.now();
    this.rate = 0;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Frames the camera has delivered, and the last one the model was given.
   * A live video's currentTime runs on between frames, so it cannot tell a
   * new frame from the one already detected (measured: 250 distinct values a
   * second from a 30 fps camera, and the model re-ran each frame two or three
   * times, each copy stamped with a new time, so a moving hand read as stop
   * and jump). Frame callbacks fire once per new frame; they are the count.
   */
  private frameSeq = 0;
  private sentSeq = 0;
  /** when the newest frame was captured, page clock */
  private frameAt = 0;
  /** the camera's frame interval, ms, for when frames cannot be seen */
  private frameMs = 1000 / 30;

  /** a frame callback is waiting for the next frame */
  private vfcPending = false;
  /** waits in a row that ended with no frame callback */
  private quiet = 0;

  /**
   * Wake on every new camera frame. Frame callbacks say when one arrives
   * (one is kept waiting at a time). They stop in hidden tabs, and a
   * browser may lack them or let them go quiet: after three silent waits in
   * a row the camera is treated as unseen, and a timer assumes one frame per
   * camera interval until a callback is heard again. A camera that is merely
   * slow (dim light, 7 fps) keeps its callbacks, so it is never given
   * invented frames.
   */
  private schedule(): void {
    if (!this.running) return;
    const gen = ++this.gen;
    const v = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { captureTime?: number; presentedFrames?: number }) => void) => number;
    };
    const callbacks = !document.hidden && !!v.requestVideoFrameCallback;
    if (callbacks && !this.vfcPending) {
      this.vfcPending = true;
      v.requestVideoFrameCallback!((_now, meta) => {
        this.vfcPending = false;
        this.quiet = 0;
        if (!this.running) return;
        clearTimeout(this.timer);
        // capture time where the browser gives it, else when the frame arrived
        const now = performance.now();
        const c = meta?.captureTime;
        this.newFrame(c && c <= now && now - c < 400 ? c : now, meta?.presentedFrames);
        this.offer();
        this.schedule();
      });
    }
    const blindWait = this.paused ? 250 : Math.max(4, this.frameMs / 2);
    clearTimeout(this.timer);
    this.timer = window.setTimeout(
      () => {
        if (gen !== this.gen || !this.running) return;
        if (callbacks) this.quiet++;
        const now = performance.now();
        // frames cannot be seen: assume one per camera interval
        if ((!callbacks || this.quiet >= 3) && now - this.frameAt >= this.frameMs * 0.9) this.newFrame(now);
        this.offer();
        this.schedule();
      },
      callbacks && this.quiet < 3 ? 120 : blindWait,
    );
  }

  /** model time, smoothed: the page lowers its own load when this climbs */
  msAvg = 0;
  /** capture to landmarks on the page, smoothed, ms */
  delayAvg = 0;
  /** hands the answering model watched for */
  private watching = 0;

  /** new camera frames per second, as delivered */
  cameraFps = 0;
  private camCount = 0;
  private camAt = 0;
  private camPresented = -1;

  /**
   * A new frame is in the video. A frame callback can cover several (the
   * page draws at 60 while the camera runs at 120); the browser's own frame
   * counter says how many, for the delivered rate.
   */
  private newFrame(capturedAt: number, presented?: number): void {
    this.frameSeq++;
    this.frameAt = capturedAt;
    let n = 1;
    if (presented !== undefined) {
      if (this.camPresented >= 0 && presented > this.camPresented) n = Math.min(8, presented - this.camPresented);
      this.camPresented = presented;
    }
    this.camCount += n;
    const now = performance.now();
    if (now - this.camAt >= 1000) {
      this.cameraFps = (this.camCount * 1000) / (now - this.camAt);
      this.camCount = 0;
      this.camAt = now;
    }
  }

  private limit(): TrackingStats['limit'] {
    if (!(this.rate > 1) || !(this.cameraFps > 1) || !(this.msAvg > 0)) return null;
    if (this.rate >= this.cameraFps * 0.9) return 'camera';
    return this.rate >= (1000 / this.msAvg) * 0.85 ? 'model' : 'page';
  }

  /** what tracking is actually doing, measured */
  stats(): TrackingStats {
    const track = this.stream?.getVideoTracks()[0];
    const set = track?.getSettings?.();
    const caps = (track as (MediaStreamTrack & { getCapabilities?: () => MediaTrackCapabilities }) | undefined)?.getCapabilities?.();
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return {
      path: this.where,
      hands: this.watching || this.detector?.hands || 0,
      cameraFps: r1(this.cameraFps),
      cameraSetFps: set?.frameRate ? r1(set.frameRate) : null,
      cameraMaxFps: caps?.frameRate?.max ? r1(caps.frameRate.max) : null,
      detectFps: r1(this.rate),
      modelMs: r1(this.msAvg),
      delayMs: r1(this.delayAvg),
      limit: this.limit(),
      width: this.video.videoWidth,
      height: this.video.videoHeight,
    };
  }

  /**
   * Send the newest frame to the model if it is free and has not seen it.
   * Called on every new camera frame and, crucially, the moment a result
   * comes back: waiting for the next frame instead cost up to a frame (33 ms)
   * per detection, which on a 30 fps phone camera halved the tracking rate.
   */
  private offer(): void {
    if (!this.running) return;
    const d = this.detector;
    const v = this.video;
    if (!d || this.paused || this.inFlight >= d.concurrency || v.readyState < 2 || this.frameSeq === this.sentSeq) return;
    this.sentSeq = this.frameSeq;
    this.inFlight++;
    const aspect = v.videoWidth / Math.max(1, v.videoHeight);
    // motion is measured between capture times: arrival times wobble by
    // the model's own 10-45 ms of variation, which reads as jitter
    const captured = this.frameAt;
    d.detect(v, captured)
      .then((res) => {
        if (!this.running || d !== this.detector) return;
        const now = performance.now();
        this.inferenceMs = res.ms;
        this.msAvg = this.msAvg ? this.msAvg + (res.ms - this.msAvg) * 0.1 : res.ms;
        this.delayAvg = this.delayAvg ? this.delayAvg + (now - captured - this.delayAvg) * 0.1 : now - captured;
        if (res.watching) this.watching = res.watching;
        this.rateCount++;
        if (now - this.rateAt > 1000) {
          this.rate = (this.rateCount * 1000) / (now - this.rateAt);
          this.rateCount = 0;
          this.rateAt = now;
        }
        // a second-hand look that found none: the hand it saw came from a
        // different model; feeding it in would make the drawn hand jump
        if (res.probeOnly) return;
        const hands: RawHand[] = res.landmarks.map((lm, i) => {
          // MediaPipe labels handedness as seen in the raw (unmirrored)
          // image; mirroring the x axis flips it back to the user's own hand
          const side: Side = res.handedness[i]?.name === 'Left' ? 'Right' : 'Left';
          return { side, score: res.handedness[i]?.score ?? 0, landmarks: lm.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })) };
        });
        this.onSample?.({ t: captured, arrival: now, aspect, hands, source: 'camera' });
      })
      .catch((e) => {
        console.warn('hand detection failed', e);
        if (d === this.detector && !d.alive) this.reacquire();
      })
      .finally(() => {
        if (d !== this.detector) return;
        this.inFlight = Math.max(0, this.inFlight - 1);
        // a newer frame came while the model was busy: take it now
        this.offer();
      });
  }

  private reacquiring = false;
  private reacquire(): void {
    if (this.reacquiring) return;
    this.reacquiring = true;
    this.detector = null;
    this.inFlight = 0;
    getDetector()
      .then((d) => {
        if (this.running) this.detector = d;
      })
      .catch((e) => console.warn('hand detection could not restart', e))
      .finally(() => {
        this.reacquiring = false;
      });
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((tr) => tr.stop());
    this.stream = null;
    // the detector is shared and stays warm for the next start
    this.detector = null;
    this.video.srcObject = null;
    this.video.remove();
  }
}
