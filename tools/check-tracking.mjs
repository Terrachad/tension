// The live camera pipeline on its own, against Chrome's fake camera.
//
//   node tools/check-tracking.mjs [fps=30] [silent] [slow=41] [busy=12]
//
// slow=N holds each frame N ms before the worker gets it, as a model that
// slow would (a phone's); busy=N keeps the page's main thread busy N ms on
// every animation frame, as heavy rendering would. Tracking should then run
// near 1000 / (N + model ms): anything well below is the frame path's fault.
//
// Reports what tracking measured (stats()) and any path calibration. With
// "silent", frame callbacks are stubbed to never fire, as in a browser where
// they go quiet: tracking must fall back to the camera's own rate.
// Needs the dev server (npm run dev) on :5196.
import { chromium } from 'playwright';
const fps = Number(process.argv[2] || 30);
const silent = process.argv.includes('silent');
const opt = (k) => Number(process.argv.find((a) => a.startsWith(`${k}=`))?.split('=')[1] ?? 0);
const slow = opt('slow');
const busy = opt('busy');
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', `--use-fake-device-for-media-stream=fps=${fps}`, '--use-fake-ui-for-media-stream'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['camera'] });
if (silent) await ctx.addInitScript(() => (HTMLVideoElement.prototype.requestVideoFrameCallback = () => 1));
await ctx.addInitScript(
  ({ slow, busy }) => {
    if (slow) {
      const Native = window.Worker;
      window.Worker = class extends Native {
        postMessage(m, tr) {
          if (m && m.type === 'frame') setTimeout(() => super.postMessage(m, tr), slow);
          else super.postMessage(m, tr);
        }
      };
    }
    if (busy) {
      const spin = () => {
        const end = performance.now() + busy;
        while (performance.now() < end);
        requestAnimationFrame(spin);
      };
      requestAnimationFrame(spin);
    }
  },
  { slow, busy },
);
const page = await ctx.newPage();
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e}`));
page.on('console', (m) => /Tension|stopped|failed/i.test(m.text()) && logs.push(`[${m.type()}] ${m.text().slice(0, 200)}`));
await page.goto('http://localhost:5196/site.html?nohands');
const out = await page.evaluate(async () => {
  // a returning visitor: the path is remembered, so calibration stays out of the numbers
  localStorage.setItem('tension.detector.v1', 'worker · GPU');
  const { CameraSource } = await import('/src/input/cameraSource.ts');
  const cam = new CameraSource();
  let samples = 0;
  cam.onSample = () => samples++;
  await cam.start();
  // past calibration (it decides at 2.8 s)
  await new Promise((r) => setTimeout(r, 4000));
  const s0 = samples;
  await new Promise((r) => setTimeout(r, 4000));
  const st = cam.stats();
  cam.stop();
  return { ...st, samplesPerSec: (samples - s0) / 4 };
});
const ideal = Math.min(out.cameraFps, 1000 / (slow + out.modelMs));
console.log(JSON.stringify({ fps, silent, slow, busy, ...out, ideal: Math.round(ideal * 10) / 10, ofIdeal: `${Math.round((out.detectFps / ideal) * 100)}%` }));
for (const l of logs) console.log(' ', l);
await browser.close();
