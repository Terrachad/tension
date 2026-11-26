// Renders the documentation images and the share image from a running build.
//
//   npm run build && npm run preview      (serves dist/ on :5197)
//   node tools/capture-media.mjs [base=http://127.0.0.1:5197]
//
// Writes docs/media/*.jpg and public/og.jpg. Everything is rendered by the
// app itself in headless Chromium on the local GPU; grids are laid out in a
// page of their own and captured the same way, so no image tooling is needed.
import { chromium } from 'playwright';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';

const base = process.argv[2] ?? 'http://127.0.0.1:5197';
const media = new URL('../docs/media/', import.meta.url);
const pub = new URL('../public/', import.meta.url);
await mkdir(media, { recursive: true });

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const desk = { viewport: { width: 1600, height: 900 } };
const phone = { viewport: { width: 412, height: 891 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** open the app, let it settle, run steps, return the page */
async function open(ctxOpts, query = '', settle = 4500) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  await page.goto(`${base}/${query}`);
  await page.evaluate(() => document.fonts.ready);
  await wait(settle);
  return { page, close: () => ctx.close() };
}
const shot = async (page, file, opts = {}) => {
  const buf = await page.screenshot({ type: 'jpeg', quality: 90, ...opts });
  await writeFile(new URL(file, media), buf);
  return buf;
};

/** a grid page of images, captured at its natural size */
async function grid(files, cols, tileW, tileH, out, gap = 6) {
  const imgs = await Promise.all(files.map(async (f) => `data:image/jpeg;base64,${(await readFile(new URL(f, media))).toString('base64')}`));
  const rows = Math.ceil(imgs.length / cols);
  const w = cols * tileW + (cols - 1) * gap;
  const h = rows * tileH + (rows - 1) * gap;
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  await page.setContent(
    `<body style="margin:0;background:#000"><div style="display:grid;grid-template-columns:repeat(${cols},${tileW}px);gap:${gap}px">${imgs
      .map((s) => `<img src="${s}" style="width:${tileW}px;height:${tileH}px;object-fit:cover;display:block">`)
      .join('')}</div></body>`,
  );
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  await shot(page, out);
  await ctx.close();
}

// 1. hero: the first thing a visitor sees, interface and all
{
  const { page, close } = await open(desk);
  await shot(page, 'hero.jpg');
  await close();
}

// 2. the six forms, in glass, interface hidden (H)
const forms = [];
for (let f = 0; f < 6; f++) {
  const { page, close } = await open({ viewport: { width: 800, height: 800 } }, `?f=${f}&m=0`, 3000);
  await page.keyboard.press('h');
  await wait(2500);
  const name = `_form-${f}.jpg`;
  await shot(page, name);
  forms.push(name);
  await close();
}
await grid(forms, 3, 520, 520, 'forms.jpg');

// 3. one form in each of the four materials
const mats = [];
for (let m = 0; m < 4; m++) {
  const { page, close } = await open({ viewport: { width: 800, height: 800 } }, `?f=0&m=${m}`, 3000);
  await page.keyboard.press('h');
  await wait(2500);
  const name = `_mat-${m}.jpg`;
  await shot(page, name);
  mats.push(name);
  await close();
}
await grid(mats, 4, 400, 400, 'materials.jpg');

// 4. the web and desktop acts
{
  const { page, close } = await open(desk);
  await page.keyboard.press('2');
  await wait(3500);
  await shot(page, 'web.jpg');
  await page.keyboard.press('3');
  await wait(3500);
  await shot(page, 'desktop.jpg');
  await close();
}

// 5. the built-in performer: with no camera, after nine quiet seconds (or ?demo),
// a scripted pair of hands plays the gestures through the real engine
{
  const { page, close } = await open(desk, '?demo', 7500);
  await shot(page, 'performer.jpg');
  await close();
}

// 6. a phone: the matter and the web act
{
  const { page, close } = await open(phone, '', 5000);
  await shot(page, '_phone-matter.jpg');
  await page.evaluate(() => document.querySelector('[data-act=page]').click());
  await wait(3500);
  await shot(page, '_phone-web.jpg');
  await close();
  await grid(['_phone-matter.jpg', '_phone-web.jpg'], 2, 412, 891, 'phone.jpg', 24);
}

// 7. the share image: the matter with the interface hidden, under the app's own type
{
  const { page, close } = await open({ viewport: { width: 1200, height: 630 } }, '?f=0&m=0', 3000);
  await page.keyboard.press('h');
  await page.evaluate(() => {
    // the page's own type, styles copied from the live elements (their rules
    // depend on where they sit in the interface, which is hidden)
    const copy = (from, text) => {
      const el = document.createElement('div');
      const cs = getComputedStyle(from);
      for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStretch', 'letterSpacing', 'textTransform', 'color', 'lineHeight', 'fontVariationSettings'])
        el.style[k] = cs[k];
      el.textContent = text ?? from.textContent;
      return el;
    };
    const ui = document.getElementById('ui');
    ui.classList.remove('is-clean');
    const mark = copy(document.querySelector('.mark'));
    const line = copy(document.querySelector('.line'));
    const tag = copy(document.querySelector('.line'), 'Liquid matter · bare hands · a webcam');
    ui.classList.add('is-clean');
    const card = document.createElement('div');
    card.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99;padding:44px 48px;display:flex;flex-direction:column;justify-content:space-between';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;flex-direction:column;gap:12px;align-items:flex-start';
    head.append(mark, line);
    tag.style.alignSelf = 'flex-end';
    card.append(head, tag);
    document.body.append(card);
  });
  await wait(2500);
  const buf = await page.screenshot({ type: 'jpeg', quality: 88 });
  await writeFile(new URL('og.jpg', pub), buf);
  await close();
}

await browser.close();
// the single frames the grids were made from
for (const f of await readdir(media)) if (f.startsWith('_')) await rm(new URL(f, media));
console.log('media written to docs/media/ and public/og.jpg');
