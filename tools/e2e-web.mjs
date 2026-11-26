// End-to-end: a scripted camera hand plays the sample site through the real
// gesture engine, hand controller and page driver, in headless Chromium.
//
//   npm run dev                      (in another terminal)
//   node tools/e2e-web.mjs [base]    base defaults to http://localhost:5196
//
// Exits non-zero if any check fails.
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:5196';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

/** installs a scripted hand in the page: window.__hand.{aimAt, pinch, open, drag, hold, wait} */
const HARNESS = async ({ inFrame }) => {
  const { GestureEngine } = await import('/src/gesture/engine.ts');
  const { synthHand, OPEN } = await import('/src/input/synthHand.ts');
  const { REACH, fitReach, configureReach } = await import('/src/gesture/space.ts');
  const aspect = 640 / 480;
  let E, page;
  if (inFrame) {
    // Tension's own Web act: its engine, its controller, the bridge in the frame
    E = window.__tension.engine;
  } else {
    const { HandPage } = await import('/src/web/handPage.ts');
    const { PageDriver } = await import('/src/web/pageDriver.ts');
    configureReach(false);
    fitReach(aspect, innerWidth / innerHeight);
    E = new GestureEngine();
    const driver = new PageDriver(document, { scroll: 'auto' });
    window.__blocked = [];
    driver.opts.onBlocked = (el, why) => window.__blocked.push(why);
    // a trace of what the page heard, for failures
    window.__trace = [];
    const T = () => Math.round(performance.now());
    E.on((e) => (e.type.startsWith('pinch') || e.type === 'hold') && window.__trace.push(`${T()} ${e.type} stale=${Math.round(e.hand?.stale ?? 0)}`));
    for (const k of ['press', 'release', 'cancel']) {
      const f = driver[k].bind(driver);
      driver[k] = (...a) => (window.__trace.push(`${T()} driver.${k}(${a.map((v) => Math.round(v)).join(',')})`), f(...a));
    }
    page = new HandPage(E, driver, {
      map: (cx, cy) => ({ x: cx * innerWidth, y: cy * innerHeight }),
      size: () => ({ w: innerWidth, h: innerHeight }),
    });
    let last = performance.now();
    const loop = (now) => {
      E.screenAspect = innerWidth / innerHeight;
      E.tick(now);
      page.update(E.frame, Math.min(0.05, (now - last) / 1000));
      last = now;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  const pose = { x: 0.5, y: 0.5, size: 0.17, roll: 0, curl: OPEN, pinch: 0, side: 'Right' };
  let sending = true;
  const send = () => E.ingest({ t: performance.now(), arrival: performance.now(), aspect, source: 'camera', hands: [synthHand({ ...pose }, aspect)] });
  (async () => {
    while (sending) {
      send();
      await new Promise((r) => setTimeout(r, 33));
    }
  })();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const hand = () => E.frame.hands[0];
  // screen point (0..1 of the top window) → aim the cursor there
  // steer the scripted hand onto a screen point. Each correction waits for a
  // detection made after the previous one, so a stalled machine (timers
  // bunching up) cannot stack corrections and overshoot to the screen's edge.
  const aim = async (sx, sy) => {
    let seenT = -1;
    for (let k = 0, tries = 0; k < 7 && tries < 40; tries++) {
      await wait(160);
      const h = hand();
      if (!h || E.frame.t === seenT) continue;
      seenT = E.frame.t;
      pose.x += (sx - h.cursor.x) * REACH.sx;
      pose.y += (sy - h.cursor.y) * REACH.sy;
      k++;
    }
    await wait(250);
  };
  window.__hand = {
    pose,
    under: () => {
      const h = hand();
      if (!h) return 'no hand';
      const el = document.elementFromPoint(h.cursor.x * innerWidth, h.cursor.y * innerHeight);
      return `${el?.tagName}#${el?.id}.${el?.className} pinching=${h.pinching} cursor=${(h.cursor.x * innerWidth).toFixed(0)},${(h.cursor.y * innerHeight).toFixed(0)}`;
    },
    wait,
    stop: () => (sending = false),
    aimAt: async (el, fx = 0.5, fy = 0.5) => {
      const vr = el.getBoundingClientRect();
      if (el.ownerDocument === document && (vr.top < 0 || vr.bottom > innerHeight - 20)) {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        await wait(120);
      } else if (el.ownerDocument !== document) {
        const fh = el.ownerDocument.defaultView.innerHeight;
        if (vr.top < 0 || vr.bottom > fh - 10) {
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
          await wait(120);
        }
      }
      const r = el.getBoundingClientRect();
      const off = el.ownerDocument !== document ? el.ownerDocument.defaultView.frameElement.getBoundingClientRect() : { left: 0, top: 0 };
      await aim((off.left + r.left + r.width * fx) / innerWidth, (off.top + r.top + r.height * fy) / innerHeight);
    },
    pinch: async () => {
      for (let i = 0; i < 6; i++) {
        pose.pinch = Math.min(1, pose.pinch + 0.2);
        await wait(33);
      }
      await wait(200);
    },
    open: async () => {
      for (let i = 0; i < 6; i++) {
        pose.pinch = Math.max(0, pose.pinch - 0.2);
        await wait(33);
      }
      await wait(250);
    },
    // move the hand by (dx, dy) of the camera frame over ms
    drag: async (dx, dy, ms = 500) => {
      const steps = Math.max(2, Math.round(ms / 33));
      for (let i = 0; i < steps; i++) {
        pose.x += dx / steps;
        pose.y += dy / steps;
        await wait(33);
      }
    },
    hold: async () => {
      await wait(1900);
    },
  };
};

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && !/XNNPACK|TensorFlow|favicon/.test(m.text()) && errors.push(m.text()));
await page.route('https://example.com/**', (r) => r.fulfill({ body: '<title>example</title>outside', contentType: 'text/html' }));

await page.goto(`${base}/site.html?nohands`);
await page.waitForTimeout(800);
await page.evaluate(HARNESS, { inFrame: false });
const run = (fn, arg) => page.evaluate(fn, arg);

// hover: the menu opens for the hand, its ancestors carry the hover class
await run(async () => __hand.aimAt(document.querySelector('.menu__head')));
const menu = await run(() => ({ cls: document.querySelector('.menu').classList.contains('hand-hover'), op: getComputedStyle(document.querySelector('.menu__list')).opacity }));
check('hover opens a hover menu', menu.cls && Number(menu.op) > 0.5, JSON.stringify(menu));

// click
await run(async () => {
  await __hand.aimAt(document.getElementById('count'));
  await __hand.pinch();
  await __hand.open();
});
check('pinch clicks a button', (await run(() => document.getElementById('count').textContent)) === 'Pressed 1 time', await run(() => window.__trace.slice(-6).join(' | ')));

// checkbox and radio
await run(async () => {
  await __hand.aimAt(document.getElementById('sw'));
  await __hand.pinch();
  await __hand.open();
  await __hand.aimAt(document.querySelector('input[value=chrome]'));
  await __hand.pinch();
  await __hand.open();
});
check('checkbox toggles', await run(() => document.getElementById('sw').checked));
check('radio selects', await run(() => document.querySelector('input[value=chrome]').checked));

// slider
await run(async () => {
  await __hand.aimAt(document.getElementById('vol'), 0.3);
  await __hand.pinch();
  await __hand.drag(0.08, 0, 500);
  await __hand.open();
});
const vol = await run(() => Number(document.getElementById('vol').value));
check('slider follows a pinch-drag', vol > 45, `value ${vol}`);

// select: a list of its own, then a row of it
await run(async () => {
  await __hand.aimAt(document.getElementById('pick'));
  await __hand.pinch();
  await __hand.open();
});
const picker = await run(() => !!document.querySelector('.th-picker'));
check('select opens a hand-sized list', picker);
if (picker) {
  await run(async () => {
    const row = [...document.querySelectorAll('.th-picker button')].find((b) => b.textContent === 'Knot');
    await __hand.aimAt(row);
    window.__rowUnder = __hand.under();
    const rr = row.getBoundingClientRect();
    window.__rowRect = [rr.left, rr.top, rr.right, rr.bottom].map(Math.round);
    window.__rowsAt = [...document.querySelectorAll('.th-picker button')].map((b) => { const r = b.getBoundingClientRect(); return `${b.textContent}:${Math.round(r.top)}-${Math.round(r.bottom)}`; });
    await __hand.pinch();
    await __hand.open();
  });
}
const chose = await run(() => ({ out: document.getElementById('pick-out').textContent, open: !!document.querySelector('.th-picker'), under: __hand.under() }));
check('a row of it chooses', chose.out === 'Knot', JSON.stringify({ ...chose, before: await run(() => window.__rowUnder), row: await run(() => window.__rowRect), rows: await run(() => window.__rowsAt), trace: await run(() => window.__trace.slice(-7)) }));

// text field takes focus
await run(async () => {
  await __hand.aimAt(document.getElementById('name'));
  await __hand.pinch();
  await __hand.open();
});
check('a field takes focus', (await run(() => document.activeElement?.id)) === 'name');

// a file input says it needs a real click
await run(async () => {
  await __hand.aimAt(document.getElementById('file'));
  await __hand.pinch();
  await __hand.open();
});
check('a file input is refused plainly', (await run(() => window.__blocked.length)) > 0);

// a widget that drags itself (pointer capture)
await run(async () => {
  await __hand.aimAt(document.getElementById('pad'));
  await __hand.pinch();
  await __hand.drag(0.08, 0.05, 500);
  await __hand.open();
});
const pad = await run(() => ({ x: Number(document.getElementById('pad').dataset.x), y: Number(document.getElementById('pad').dataset.y) }));
check('a pointer-capture widget drags', pad.x > 0.6, JSON.stringify(pad));

// sideways strip
await run(() => document.getElementById('strip').scrollIntoView({ block: 'center' }));
await run(async () => {
  await __hand.aimAt(document.getElementById('strip'), 0.6);
  await __hand.pinch();
  await __hand.drag(-0.12, 0, 500);
  await __hand.open();
});
const strip = await run(() => document.getElementById('strip').scrollLeft);
check('a sideways strip scrolls', strip > 40, `scrollLeft ${strip}`);

// a box that scrolls before the page does
await run(() => document.getElementById('box').scrollIntoView({ block: 'center' }));
const before = await run(() => scrollY);
await run(async () => {
  await __hand.aimAt(document.getElementById('box'));
  await __hand.pinch();
  await __hand.drag(0, -0.06, 400);
  await __hand.open();
});
const box = await run(() => ({ box: document.getElementById('box').scrollTop, page: scrollY }));
check('an inner box scrolls first', box.box > 20 && Math.abs(box.page - before) < 4, JSON.stringify({ ...box, before }));

// the page scrolls, and a throw runs on after release
await run(async () => {
  await __hand.aimAt(document.querySelector('.long p'));
  await __hand.pinch();
  await __hand.drag(0, -0.08, 200);
  // a throw: the fingers open while the hand is still moving
  await Promise.all([__hand.drag(0, -0.05, 200), __hand.open()]);
});
const atRelease = await run(() => scrollY);
await page.waitForTimeout(500);
const after = await run(() => scrollY);
check('the page scrolls with the hand', atRelease > box.page + 30, `${box.page} → ${atRelease}`);
check('a throw carries on', after > atRelease + 5, `${atRelease} → ${after}`);

// a dialog, closed by an open palm held still
await run(() => scrollTo(0, 0));
await run(async () => {
  await __hand.aimAt(document.getElementById('open-dialog'));
  await __hand.pinch();
  await __hand.open();
});
check('a button opens a dialog', await run(() => document.getElementById('dialog').open));
await run(async () => {
  await __hand.aimAt(document.querySelector('#dialog p'));
  await __hand.hold();
});
check('a still palm closes it (Escape)', !(await run(() => document.getElementById('dialog').open)));

// a new-tab link opens in this tab
await run(() => document.querySelector('a[target=_blank]').scrollIntoView({ block: 'center' }));
// the click navigates away mid-evaluate: that is the point
const linkUnder = await run(async () => {
  window.__ev = [];
  for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'click']) addEventListener(t, (e) => __ev.push(`${t}:${e.target.tagName}`), true);
  await __hand.aimAt(document.querySelector('a[target=_blank]'));
  const u = __hand.under();
  await __hand.pinch();
  const v = __hand.under();
  await __hand.open();
  return `${u} | ${v} | ${__ev.join(',')}`;
}).catch((e) => (/destroyed|navigation/.test(String(e)) ? 'navigated' : String(e)));
await page.waitForTimeout(800);
check('a new-tab link opens in this tab', page.url().startsWith('https://example.com'), `${page.url()} under: ${linkUnder}`);

// Tension's Web act: the same driver, through the bridge in the frame
await page.goto(`${base}/?debug`);
await page.waitForTimeout(1500);
await run(() => window.__tension.setAct('page'));
await page.waitForFunction(() => document.getElementById('page-status')?.textContent?.startsWith('Connected'), null, { timeout: 15000 }).catch(() => {});
const connected = await run(() => document.getElementById('page-status').textContent);
check('the framed page connects', connected.startsWith('Connected'), connected);
await page.evaluate(HARNESS, { inFrame: true });
const frame = page.frames().find((f) => f.url().includes('site.html'));
await run(async () => {
  const doc = document.getElementById('page-frame').contentDocument;
  await __hand.aimAt(doc.getElementById('count'));
  await __hand.pinch();
  await __hand.open();
});
const inFrame = await frame.evaluate(() => ({ text: document.getElementById('count').textContent, cursor: !!document.querySelector('.th-cursor'), hovered: document.querySelector('.hand-hover')?.tagName }));
const outer = await run(() => ({ act: window.__tension.pageAct.activity, hands: window.__tension.engine.frame.hands.length, under: __hand.under() }));
check('a pinch clicks inside the framed page', inFrame.text === 'Pressed 1 time', JSON.stringify({ inFrame, outer }));

check('no errors in the page', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
