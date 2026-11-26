import { CameraSource } from './input/cameraSource';
import { GestureEngine, TUNING } from './gesture/engine';
import { REACH } from './gesture/space';
import type { Stage } from './stage/stage';

/**
 * ?diag: records how hands actually move on the visitor's device, so motion
 * can be replayed and tuned offline. It runs exactly what ships (the same
 * detector, the same rendering) and records, for every detection, when the
 * camera captured the frame, when it was sent, when the answer came back,
 * how long the model took, and every landmark. Numbers only: no images.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r1 = (v: number) => Math.round(v * 10) / 10;

const PHASES = [
  { id: 'still', ms: 4000, title: 'Hold still', body: 'Hold one open hand up, facing the camera, completely still.' },
  { id: 'slow', ms: 5000, title: 'Slow sweep', body: 'Move that open hand slowly left and right, about once every two seconds.' },
  { id: 'fast', ms: 4000, title: 'Fast sweep', body: 'Now move it quickly left and right, as fast as feels natural.' },
  { id: 'pinch', ms: 5000, title: 'Pinch and drag', body: 'Pinch thumb and index together and drag slowly left and right, as if turning something.' },
  { id: 'two', ms: 5000, title: 'Both hands', body: 'Raise both open hands. Move them apart and back together.' },
] as const;

export async function runDiagnostics(stage: Stage): Promise<void> {
  const ui = panel();
  const report: Record<string, unknown> = { version: 5, at: new Date().toISOString(), url: location.href };
  const log = (k: string, v: unknown) => (report[k] = v);

  const gl = document.createElement('canvas').getContext('webgl2') as WebGL2RenderingContext | null;
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  const nav = navigator as Navigator & { deviceMemory?: number };
  log('device', {
    userAgent: navigator.userAgent,
    cores: navigator.hardwareConcurrency,
    memoryGB: nav.deviceMemory ?? null,
    dpr: devicePixelRatio,
    viewport: [innerWidth, innerHeight],
    gpu: dbg && gl ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : 'no webgl2',
  });
  log('config', {
    lite: stage.lite,
    liquidScale: stage.liquid.scale,
    stageDpr: stage.dpr,
    reach: { ...REACH },
    tuning: TUNING,
    oneEuro: GestureEngine.FILTER,
    draw: { mode: 'glide', glide: GestureEngine.GLIDE },
    detector: 'app camera pipeline: worker, two hands, immediate dispatch, tracking-aware quality',
  });

  await ui.step(
    'Motion recording',
    'About 30 seconds in five short steps. It records how your hands move as the tracker sees them, then sends the numbers (never images) to the machine serving this page.',
    'Start',
  );

  // the app's own camera pipeline: same detector, same dispatch, same timing
  ui.say('Allow the camera and wait for the hand model…');
  const cam = new CameraSource();
  const t0 = performance.now();
  // every detection: [phase, captured, sent(=captured), arrived, modelMs, hands[]]
  const samples: Array<[string, number, number, number, number, Array<{ s: number; p: number[] }>]> = [];
  let phase = 'none';
  cam.onSample = (smp) => {
    samples.push([
      phase,
      r1(smp.t - t0),
      r1(smp.t - t0),
      r1((smp.arrival ?? smp.t) - t0),
      r1(cam.inferenceMs),
      smp.hands.map((h) => ({ s: r4(h.score), p: h.landmarks.flatMap((q) => [r4(q.x), r4(q.y), r4(q.z)]) })),
    ]);
  };
  try {
    await cam.start();
  } catch (e) {
    log('camera', { error: String(e) });
    await send(report, ui);
    return;
  }
  const track = (cam.video.srcObject as MediaStream).getVideoTracks()[0];
  log('camera', { settings: track.getSettings(), label: track.label });
  log('detector', { name: cam.where });
  // the camera's window on screen, now that the frame's shape is known
  log('reach', { ...REACH, video: [cam.video.videoWidth, cam.video.videoHeight], screen: [innerWidth, innerHeight] });
  stage.trackingStarted();
  stage.liquid.attachVideo(cam.video);

  // every rendered frame time, and the quality level the page settles on
  const frames: number[] = [];
  const quality: Array<[number, number, number, number]> = [];
  let rendering = true;
  let lastQ = 0;
  const onRaf = (now: number) => {
    frames.push(r1(now - t0));
    stage.trackingLoad(cam.msAvg, now);
    if (now - lastQ > 1000) {
      lastQ = now;
      quality.push([r1(now - t0), stage.dpr, stage.liquid.scale, r1(cam.msAvg)]);
    }
    if (rendering) requestAnimationFrame(onRaf);
  };
  requestAnimationFrame(onRaf);

  for (const [i, ph] of PHASES.entries()) {
    phase = 'get-ready';
    ui.step(`${i + 1}/${PHASES.length} · ${ph.title}`, ph.body, null);
    for (let c = 3; c > 0; c--) {
      ui.progress(`Starting in ${c}…`);
      await sleep(700);
    }
    phase = ph.id;
    const end = performance.now() + ph.ms;
    while (performance.now() < end) {
      ui.progress(`Recording · ${Math.ceil((end - performance.now()) / 1000)} s · ${cam.rate.toFixed(0)}/s`);
      await sleep(200);
    }
  }
  phase = 'done';
  rendering = false;
  await sleep(300);
  cam.stop();
  stage.liquid.detachVideo();
  stage.trackingStopped();
  log('quality', quality);
  // landmarks here are already mirrored (selfie view), unlike version 4
  report.mirrored = true;

  log('phases', PHASES.map((p) => ({ id: p.id, ms: p.ms })));
  log('samples', samples);
  log('frames', frames);
  log('summary', {
    detections: samples.length,
    withHand: samples.filter((s) => s[5].length).length,
    modelMsAvg: r1(samples.reduce((a, s) => a + s[4], 0) / Math.max(1, samples.length)),
    captureToArrivalAvg: r1(samples.reduce((a, s) => a + (s[3] - s[1]), 0) / Math.max(1, samples.length)),
    renderFps: r1((frames.length * 1000) / Math.max(1, (frames.at(-1) ?? 1) - (frames[0] ?? 0))),
  });
  await send(report, ui);
}

/* ------------------------------------------------------------------ ui */

function panel() {
  const el = document.createElement('div');
  el.className = 'diag';
  el.innerHTML = '<p class="diag__k">Tension · motion recording</p><h2 class="diag__t"></h2><p class="diag__b"></p><p class="diag__p"></p><div class="diag__a"></div>';
  document.body.appendChild(el);
  const $ = (s: string) => el.querySelector(s) as HTMLElement;
  return {
    step(title: string, body: string, button: string | null): Promise<void> {
      $('.diag__t').textContent = title;
      $('.diag__b').textContent = body;
      $('.diag__p').textContent = '';
      const a = $('.diag__a');
      a.replaceChildren();
      if (!button) return Promise.resolve();
      return new Promise((done) => {
        const b = document.createElement('button');
        b.className = 'pill pill--solid';
        b.textContent = button;
        b.onclick = () => {
          a.replaceChildren();
          done();
        };
        a.appendChild(b);
      });
    },
    say(text: string) {
      $('.diag__b').textContent = text;
    },
    progress(text: string) {
      $('.diag__p').textContent = text;
    },
    done(title: string, body: string) {
      $('.diag__t').textContent = title;
      $('.diag__b').textContent = body;
      $('.diag__p').textContent = '';
      $('.diag__a').replaceChildren();
    },
  };
}

/**
 * The development server collects reports in diag-reports/. A page served
 * from anywhere else has nowhere to send them, so the report is saved on the
 * device as a file instead.
 */
async function send(report: Record<string, unknown>, ui: ReturnType<typeof panel>): Promise<void> {
  ui.progress('Sending…');
  const body = JSON.stringify(report, null, 2);
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}__diag`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    if (!res.ok) throw new Error(String(res.status));
    ui.done('Sent', 'The recording reached the server this page came from. You can close the page.');
  } catch {
    const name = `tension-diag-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    ui.done('Saved', `This page has nowhere to send the recording, so it was saved on this device as ${name}.`);
  }
}
