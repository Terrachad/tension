// How fast hand tracking runs on a page, on this machine.
//
//   node tools/bench-hands.mjs <page-url> [fps=60] [phone] [label] [--switch=<css selector>]
//
// Chrome's fake camera stands in for a webcam at the given frame rate. Its
// picture holds no hand, so the model searches the whole frame on every
// frame: the most work a frame can cost. The worker's own answers are
// counted from outside, so any build (old or new) can be measured the same
// way. Hands are turned on through the page's own switch (--switch=), or
// through Tension Hands' floating toggle when no switch is named.
// Add ?hands-stats-style readouts of your own by setting
// data-stats='<json of stats()>' on an element with id "hands-stats".
import { chromium } from 'playwright';

const url = process.argv[2];
const fps = Number(process.argv[3] || 60);
const phone = process.argv[4] === 'phone';
const label = process.argv[5] && !process.argv[5].startsWith('--') ? process.argv[5] : '';
const switchSel = process.argv.find((a) => a.startsWith('--switch='))?.slice(9) ?? null;

const browser = await chromium.launch({
  headless: true,
  args: [
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--use-angle=d3d11',
    `--use-fake-device-for-media-stream=fps=${fps}`,
    '--use-fake-ui-for-media-stream',
  ],
});
const ctx = await browser.newContext(
  phone
    ? { viewport: { width: 384, height: 726 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'] }
    : { viewport: { width: 1891, height: 884 }, permissions: ['camera'] },
);
await ctx.addInitScript(() => {
  // every answer the hand worker sends back, with its model time
  const log = (window.__answers = []);
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'result') log.push([performance.now(), e.data.ms, e.data.watching ?? 0]);
      });
    }
  };
  // render rate of the page itself
  window.__frames = [];
  const tick = (t) => {
    window.__frames.push(t);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(url);
await page.waitForTimeout(5000);
if (switchSel) await page.click(switchSel);
else await page.evaluate(() => document.querySelector('[data-tension-hands]')?.shadowRoot?.querySelector('button')?.click());
await page.waitForFunction(() => window.__answers.length > 20, null, { timeout: 90000 });
await page.waitForTimeout(2500); // warm-up
const t0 = await page.evaluate(() => performance.now());
await page.waitForTimeout(6000);
const r = await page.evaluate((t0) => {
  const a = window.__answers.filter((x) => x[0] >= t0);
  const f = window.__frames.filter((x) => x >= t0);
  const span = (performance.now() - t0) / 1000;
  const ms = a.map((x) => x[1]).sort((p, q) => p - q);
  const stats = document.getElementById('hands-stats')?.dataset.stats;
  // Tension's own ?debug line, when the page is Tension
  const debug = document.getElementById('debug')?.textContent || null;
  return {
    detectionsPerSec: +(a.length / span).toFixed(1),
    modelMsAvg: +(ms.reduce((s, v) => s + v, 0) / Math.max(1, ms.length)).toFixed(1),
    modelMsP95: +(ms[Math.floor(ms.length * 0.95)] ?? 0).toFixed(1),
    watching: a.at(-1)?.[2] ?? null,
    renderFps: +(f.length / span).toFixed(1),
    stats: stats ? JSON.parse(stats) : null,
    debug,
  };
}, t0);
console.log(JSON.stringify({ label, url: url.replace(/^https?:\/\/[^/]+/, ''), cameraFps: fps, phone, ...r, errors: errors.slice(0, 3) }));
await browser.close();
