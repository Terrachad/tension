import './styles.css';
import { REPO_URL } from './siteConfig';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { Stage } from './stage/stage';
import { FORMS, MATERIALS } from './stage/liquid';
import { wrapImported, type Specimen } from './stage/specimens';
import { GestureEngine } from './gesture/engine';
import { Conductor } from './gesture/conductor';
import { DemoSource } from './input/demoSource';
import type { HandSource, HandsSample } from './input/types';
import type { CameraSource } from './input/cameraSource';
import { MatterAct } from './acts/matterAct';
import { ObjectAct } from './acts/objectAct';
import { PageAct } from './acts/pageAct';
import { DeskAct } from './acts/deskAct';
import { AirPointer } from './ui/airPointer';
import { Coach } from './ui/coach';
import { prewarm } from './input/detector';
import { sound } from './ui/sound';
import { configureReach, fitReach, isHandheld } from './gesture/space';

type ActName = 'object' | 'page' | 'desk';
const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/* ------------------------------------------------------------- the house */

// before anything maps a hand: phones play in more of the camera frame
configureReach(isHandheld());
fitReach(undefined, innerWidth / innerHeight);
addEventListener('resize', () => fitReach(undefined, innerWidth / innerHeight));

const stage = new Stage($('stage'));
const canvas = stage.renderer.domElement;
const engine = new GestureEngine();
const conductor = new Conductor(engine);
const air = new AirPointer();
conductor.claim = air.claim;
const matterAct = new MatterAct(stage, canvas);
const objectAct = new ObjectAct(stage, canvas);
objectAct.enabled = false;
air.holdMeans = () =>
  act === 'desk' || (act === 'object' && (stage.showingModel ? objectAct.displaced : matterAct.displaced));
const pageAct = new PageAct(engine, air);
const deskAct = new DeskAct(engine);
const coach = new Coach();
engine.on((e) => {
  if (e.type === 'leave') matterAct.forget(e.hand.id);
});

let imported: (() => Specimen) | null = null;
let index = Math.max(0, Math.min(FORMS.length - 1, Number(params.get('f') ?? 0) || 0));
let material = Math.max(0, Math.min(MATERIALS.length - 1, Number(params.get('m') ?? 0) || 0));
let act: ActName = 'object';

/* ---------------------------------------------------------------- sources */

let source: HandSource | null = null;
let camera: CameraSource | null = null;
let cameraStarting = false;
const demo = new DemoSource();
let lastHuman = performance.now();

let lastHiddenFeed = 0;
function feed(s: HandsSample): void {
  engine.ingest(s);
  // a covered or minimised browser draws no frames, yet an armed desktop
  // must keep following the hand: the samples themselves drive the pointer
  if (document.hidden && deskAct.armed) {
    const now = performance.now();
    const dt = lastHiddenFeed ? Math.min(0.1, (now - lastHiddenFeed) / 1000) : 1 / 30;
    lastHiddenFeed = now;
    engine.tick(now);
    deskAct.update(engine.frame, dt);
  } else lastHiddenFeed = 0;
}

async function use(next: HandSource | null): Promise<void> {
  if (source === next) return;
  source?.stop();
  conductor.release();
  engine.reset();
  matterAct.releaseAll();
  source = next;
  if (next) {
    next.onSample = feed;
    await next.start();
  }
}

// the ghost performer takes the stage whenever the room is quiet
const ATTRACT_AFTER = params.has('demo') ? 0 : 9000;
const diagnosing = params.has('diag');
function maybeAttract(now: number): void {
  if (diagnosing || camera || cameraStarting || act !== 'object' || source === demo || document.hidden) return;
  if (now - lastHuman > ATTRACT_AFTER) void use(demo);
}
const human = () => {
  lastHuman = performance.now();
  if (source === demo && !params.has('demo')) void use(null);
};
for (const ev of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart'] as const) {
  addEventListener(ev, human, { passive: true });
}

const camBtn = $<HTMLButtonElement>('camera-btn');
const camLabel = $('camera-label');
const statusAlt = $('status-alt');
const CAM_IDLE = 'Use your hands';
function setCamLabel(text: string, busy: boolean): void {
  camLabel.textContent = text;
  camBtn.disabled = busy;
}

async function startCamera(): Promise<void> {
  if (camera || cameraStarting) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    toast('The camera needs a secure (https) address.');
    return;
  }
  setCamLabel('Waking the camera…', true);
  cameraStarting = true;
  try {
    const { CameraSource } = await import('./input/cameraSource');
    // ?fps=120 asks the camera for more (a preference: most webcams give 30)
    const cam = new CameraSource({ frameRate: Number(params.get('fps')) || 60 });
    cam.onStage = (s) => setCamLabel(s === 'model' ? 'Loading the hand model…' : 'Waking the camera…', true);
    cam.onLost = () => cameraLost();
    cam.onTuning = (on) => {
      tuning = on;
      statusShown = '';
    };
    await use(null);
    source = cam;
    cam.onSample = feed;
    await cam.start();
    camera = cam;
    stage.trackingStarted();
    stage.liquid.attachVideo(cam.video);
    deskAct.cameraChanged(true);
    document.body.classList.add('has-camera');
    statusShown = '';
    renderStatus();
    if (act === 'object') coach.begin();
  } catch (err) {
    console.warn(err);
    (source as CameraSource | null)?.stop(); // drops its video element too
    source = null;
    const name = (err as DOMException)?.name;
    toast(
      name === 'NotAllowedError'
        ? 'Camera declined. Your mouse or finger still works the matter.'
        : name === 'NotFoundError'
          ? 'No camera found. Your mouse or finger still works the matter.'
          : name === 'NotReadableError'
            ? 'The camera is busy in another app. Close it and try again.'
            : 'The camera could not start. Try again in a moment.',
    );
    setCamLabel(CAM_IDLE, false);
  } finally {
    cameraStarting = false;
    lastHuman = performance.now();
  }
}

function cameraLost(): void {
  camera?.stop();
  camera = null;
  source = null;
  tuning = false;
  conductor.release();
  engine.reset();
  matterAct.releaseAll();
  deskAct.cameraChanged(false);
  stage.liquid.detachVideo();
  stage.trackingStopped();
  coach.end();
  document.body.classList.remove('has-camera');
  $('status').replaceChildren(camBtn, statusAlt);
  lastHuman = performance.now();
  statusShown = '';
  setCamLabel('Camera disconnected — reconnect', false);
  toast('The camera stopped. Reconnect it whenever you like.');
}

/* ------------------------------------------------------------- materials */

function total(): number {
  return FORMS.length + (imported ? 1 : 0);
}

function present(i: number, force = false): void {
  // a change waits for the morph in progress, but a fresh import never does
  if (stage.liquid.busy && !force) return;
  index = (i + total()) % total();
  const model = index >= FORMS.length;
  sound.appear();
  if (model && imported) {
    const s = imported();
    stage.showModel(s);
    objectAct.placeHome();
    objectAct.reset();
    writePlate(String(index + 1), s.title, s.note);
  } else {
    if (stage.showingModel) stage.showModel(null);
    stage.liquid.setForm(index);
    stage.liquid.setMaterial(material);
    if (act === 'object') matterAct.place('center');
    const f = FORMS[index];
    writePlate(String(index + 1), f.name, f.note);
  }
  matterAct.enabled = act === 'object' && !model;
  objectAct.enabled = act === 'object' && model;
  // materials are the liquid's; a model wears its own
  mats.hidden = model;
}

let plateTimer = 0;
function writePlate(n: string, title: string, note: string): void {
  $('plate-index').textContent = n.padStart(2, '0');
  $('plate-total').textContent = String(total()).padStart(2, '0');
  const el = $('plate-title');
  const noteEl = $('plate-note');
  const first = !el.textContent;
  el.classList.remove('is-in');
  noteEl.classList.remove('is-in');
  clearTimeout(plateTimer);
  plateTimer = window.setTimeout(() => {
    el.innerHTML = [...title]
      .map((ch, i) => `<span class="ch" style="transition-delay:${i * 28}ms">${ch === ' ' ? '&nbsp;' : escapeHtml(ch)}</span>`)
      .join('');
    el.setAttribute('aria-label', title);
    fitTitle();
    noteEl.textContent = note;
    requestAnimationFrame(() => {
      el.classList.add('is-in');
      noteEl.classList.add('is-in');
    });
  }, first ? 0 : 380);
}

/** a long name (an imported model's) shrinks to fit rather than being cut */
function fitTitle(): void {
  const el = $('plate-title');
  el.style.fontSize = '';
  if (el.scrollWidth <= el.clientWidth + 1) return;
  const size = parseFloat(getComputedStyle(el).fontSize);
  el.style.fontSize = `${Math.max(16, Math.floor(size * (el.clientWidth / el.scrollWidth) * 0.97))}px`;
}
document.fonts?.ready.then(fitTitle);
// the giant word is drawn into a canvas, which never waits for a web font
document.fonts?.load('800 100px "Mona Sans Variable"').then(() => stage.liquid.redrawWord(), () => {});
addEventListener('resize', fitTitle);

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/* materials: four chips, playable by hand like every other control */
const mats = $('mats');
function paintMaterials(): void {
  mats.querySelectorAll<HTMLElement>('.mat').forEach((b) => {
    const on = Number(b.dataset.mat) === material;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}
mats.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('.mat');
  if (!b) return;
  material = Number(b.dataset.mat);
  stage.liquid.setMaterial(material);
  paintMaterials();
});
paintMaterials();

// a sweep to the left brings the next form, like turning a page
const onSweep = (dir: -1 | 1) => present(index + (dir > 0 ? -1 : 1));
matterAct.onSwipe = onSweep;
objectAct.onSwipe = onSweep;
matterAct.onTouched = (kind) => coach.did(kind);
objectAct.onTouched = (kind) => coach.did(kind);
$('prev').addEventListener('click', () => present(index - 1));
$('next').addEventListener('click', () => present(index + 1));

/* --------------------------------------------------------------- import */

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const MAX_MB = 80;
async function importFile(file: File): Promise<void> {
  if (!/\.(glb|gltf)$/i.test(file.name)) {
    toast('Tension reads .glb and .gltf files.');
    return;
  }
  if (file.size > MAX_MB * 1024 * 1024) {
    toast(`That file is over ${MAX_MB} MB. Try a compressed .glb.`);
    return;
  }
  const url = URL.createObjectURL(file);
  toast(`Opening ${file.name}…`);
  try {
    const gltf = await loader.loadAsync(url);
    const scene = gltf.scene;
    let meshes = 0;
    scene.traverse((o) => ((o as THREE.Mesh).isMesh ? meshes++ : 0));
    if (!meshes) throw new Error('no meshes');
    imported = () => wrapImported(scene.clone(true), file.name);
    setAct('object');
    present(FORMS.length, true);
    toast(`${file.name} is in the void.`);
  } catch (e) {
    console.warn(e);
    toast('That file would not open. A self-contained .glb works best.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
$<HTMLInputElement>('file').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) void importFile(f);
  input.value = '';
});
const drop = $('drop');
let dragDepth = 0;
const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  drop.classList.add('is-on');
});
addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
addEventListener('dragleave', () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    drop.classList.remove('is-on');
  }
});
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  drop.classList.remove('is-on');
  const f = e.dataTransfer?.files?.[0];
  if (f) void importFile(f);
});

/* ------------------------------------------------------------------ acts */

function setAct(next: ActName): void {
  if (act === next) return;
  act = next;
  document.body.dataset.act = next;
  document.querySelectorAll<HTMLElement>('.act').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.act === next);
    b.setAttribute('aria-current', b.dataset.act === next ? 'page' : 'false');
  });
  document.querySelectorAll<HTMLElement>('[data-for]').forEach((el) => (el.hidden = el.dataset.for !== next));
  conductor.release();
  conductor.enabled = next === 'object';
  const model = stage.showingModel;
  matterAct.enabled = next === 'object' && !model;
  objectAct.enabled = next === 'object' && model;
  pageAct.setActive(next === 'page');
  deskAct.setActive(next === 'desk', !!camera);
  if (next !== 'object') coach.pause();
  else coach.resume();
  if (source === demo && next !== 'object') void use(null);
  // the matter waits beside the desktop act and leaves the web act alone
  const narrow = matchMedia('(max-width: 760px)').matches;
  if (next === 'object') matterAct.place('center');
  else if (next === 'desk' && !narrow) matterAct.place('right');
  else matterAct.place('away');
  if (model && next === 'object') objectAct.placeHome();
  else if (model) objectAct.place(0, 0, 0.001);
  sound.quiet(next === 'page');
  // the mouse's own way in, for each act (the desktop act has none)
  statusAlt.textContent = next === 'page' ? 'or use the mouse inside the page' : 'or drag to turn, scroll to zoom';
  statusAlt.hidden = next === 'desk';
}
document.querySelectorAll<HTMLElement>('.act').forEach((b) =>
  b.addEventListener('click', () => setAct(b.dataset.act as ActName)),
);
addEventListener('resize', () => {
  if (act === 'object' && stage.showingModel) objectAct.placeHome();
  if (act === 'object') matterAct.place('center');
  else if (act === 'desk') matterAct.place(matchMedia('(max-width: 760px)').matches ? 'away' : 'right');
});

/* ------------------------------------------------------- legend & status */

const legendRows = new Map<string, HTMLElement>();
document.querySelectorAll<HTMLElement>('.legend li').forEach((li) => {
  legendRows.set(`${li.closest('[data-for]')?.getAttribute('data-for')}:${li.dataset.g}`, li);
});
function lightLegend(): void {
  const live =
    act === 'object' ? (stage.showingModel ? objectAct.activity : matterAct.activity) : act === 'page' ? pageAct.activity : 'idle';
  for (const [key, li] of legendRows) li.classList.toggle('is-live', key === `${act}:${live}`);
}

let statusShown = '';
let tuning = false;
function renderStatus(): void {
  if (!camera) return;
  const n = engine.frame.hands.filter((h) => !h.stale).length;
  const text = tuning
    ? 'Tuning tracking for this device…'
    : n === 0 ? 'Watching for hands' : n === 1 ? 'One hand in view' : 'Both hands in view';
  if (text === statusShown) return;
  statusShown = text;
  const live = document.createElement('span');
  live.className = 'live';
  live.innerHTML = '<span class="lampdot"></span>';
  live.append(text);
  const off = document.createElement('button');
  off.className = 'linkish';
  off.textContent = 'Camera off';
  off.dataset.dwell = '';
  off.addEventListener('click', () => {
    cameraLost();
    setCamLabel(CAM_IDLE, false);
    $('toast').classList.remove('is-on');
  });
  $('status').replaceChildren(live, off);
}

let toastTimer = 0;
function toast(msg: string): void {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('is-on'), 3800);
}

camBtn.addEventListener('click', () => void startCamera());

addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowRight' && act === 'object') present(index + 1);
  if (e.key === 'ArrowLeft' && act === 'object') present(index - 1);
  if (e.key === 'r' || e.key === 'R') {
    matterAct.reset();
    objectAct.reset();
  }
  if ((e.key === '+' || e.key === '=') && act === 'object') stage.liquid.zoom = Math.min(2.1, stage.liquid.zoom * 1.15);
  if ((e.key === '-' || e.key === '_') && act === 'object') stage.liquid.zoom = Math.max(0.5, stage.liquid.zoom / 1.15);
  if (e.key === 'c' || e.key === 'C') void startCamera();
  if (e.key === 'h' || e.key === 'H') $('ui').classList.toggle('is-clean');
  if (e.key === 'm' || e.key === 'M') {
    sound.toggle();
    paintSound();
  }
  if (e.key === '1') setAct('object');
  if (e.key === '2') setAct('page');
  if (e.key === '3') setAct('desk');
});

/* ----------------------------------------------------------------- sound */

const soundBtn = $('sound-btn');
// the source, once the project says where it lives (site.config.json)
if (REPO_URL) {
  const src = $<HTMLAnchorElement>('source-link');
  src.href = REPO_URL;
  src.hidden = false;
}
function paintSound(): void {
  soundBtn.classList.toggle('is-on', sound.on);
  soundBtn.setAttribute('aria-pressed', String(sound.on));
  $('sound-label').textContent = sound.on ? 'Sound on' : 'Sound off';
}
soundBtn.addEventListener('click', () => {
  sound.toggle();
  paintSound();
});
paintSound();
// audio may only start inside a gesture; any first touch or key will do
for (const ev of ['pointerdown', 'keydown'] as const) addEventListener(ev, () => sound.wake(), { passive: true });
// a press on any interface control, by hand or by mouse
document.addEventListener('click', (e) => {
  if ((e.target as Element).closest?.('[data-dwell], .pill')) sound.click();
});

/* -------------------------------------------------------- resilience */

document.addEventListener('visibilitychange', () => {
  // inference only matters in the background when the desktop is armed
  if (camera) camera.paused = document.hidden && !deskAct.armed;
});
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  $('lost').hidden = false;
});
canvas.addEventListener('webglcontextrestored', () => location.reload());
$('lost-reload').addEventListener('click', () => location.reload());

/* ------------------------------------------------------------- debug line */

const debugEl = params.has('debug') ? $('debug') : null;
if (debugEl) debugEl.hidden = false;
let debugAt = 0;
function renderDebug(now: number): void {
  if (!debugEl || now - debugAt < 400) return;
  debugAt = now;
  const st = camera?.stats();
  const tr = st
    ? `${st.path} · ${st.hands} hand${st.hands === 1 ? '' : 's'} · camera ${st.cameraFps.toFixed(0)} fps (set ${st.cameraSetFps ?? '?'}, max ${st.cameraMaxFps ?? '?'}) · tracking ${st.detectFps.toFixed(0)}/s · model ${st.modelMs.toFixed(0)} ms · delay ${st.delayMs.toFixed(0)} ms · limit ${st.limit ?? '?'}`
    : 'no camera';
  debugEl.textContent = `${tr} · render ${fps.toFixed(0)} fps · dpr ${stage.dpr.toFixed(2)}`;
}

/* ------------------------------------------------------------------ loop */

const clock = new THREE.Clock();
let last = performance.now();
let fps = 60;
let seenW = 0, seenH = 0;
addEventListener('resize', () => {
  seenW = innerWidth;
  seenH = innerHeight;
});
function frame(): void {
  requestAnimationFrame(frame);
  const now = performance.now();
  const frameMs = now - last;
  last = now;
  const dt = Math.min(clock.getDelta(), 1 / 20);
  const t = clock.elapsedTime;
  fps += (1000 / Math.max(1, frameMs) - fps) * 0.05;

  // some browsers skip the resize event (a rotation mid-transition, a
  // restored tab): a size that changed under us is caught here, once
  if (innerWidth !== seenW || innerHeight !== seenH) {
    const missed = seenW !== 0;
    seenW = innerWidth;
    seenH = innerHeight;
    if (missed) dispatchEvent(new Event('resize'));
  }
  engine.screenAspect = innerWidth / innerHeight;
  sound.muted = source === demo;
  engine.tick(now);
  const f = engine.frame;
  maybeAttract(now);
  air.update(f);
  const cmds = conductor.update(f, engine.screenAspect);
  if (stage.showingModel) {
    objectAct.apply(cmds, f, dt);
    objectAct.update(f, dt);
  } else {
    matterAct.apply(cmds, f, dt);
    matterAct.update(dt);
  }
  pageAct.update(f, dt);
  deskAct.update(f, dt);
  coach.update(f);

  if (camera) stage.trackingLoad(camera.msAvg, now);
  stage.hands.update(f, dt, true);
  stage.render(dt, t, frameMs);
  lightLegend();
  renderStatus();
  renderDebug(now);
}

/* ---------------------------------------------------------------- prewarm */

// load the hand model before it is asked for, so allowing the camera feels
// instant. On a computer: once the page has settled. On a phone: only after
// the visitor has touched the page, never on arrival over mobile data.
if (diagnosing) {
  // the check loads its own detectors; a shared one would skew it
} else if (matchMedia('(pointer: fine)').matches) {
  const idle = (cb: () => void) =>
    'requestIdleCallback' in window ? requestIdleCallback(cb, { timeout: 6000 }) : setTimeout(cb, 3000);
  setTimeout(() => idle(prewarm), 2500);
} else {
  addEventListener('pointerdown', prewarm, { once: true, passive: true });
}
if (!diagnosing) camBtn.addEventListener('pointerenter', prewarm, { once: true });

/* ---------------------------------------------------------------- opening */

document.body.dataset.act = 'object';
present(index);
if (params.has('demo')) void use(demo);
requestAnimationFrame(frame);
// the matter condenses out of nothing, then the interface arrives
window.setTimeout(() => document.body.classList.add('is-open'), params.has('nocurtain') ? 0 : 1400);

// ?diag: a guided measurement run on this device, reported back to the server
if (diagnosing) {
  document.body.classList.add('is-diag');
  void import('./diag').then(({ runDiagnostics }) => runDiagnostics(stage));
}

// a handle for testing and for recording clean takes: in development, or
// with ?debug, never otherwise
if (import.meta.env.DEV || params.has('debug')) Object.assign(window, {
  __tension: {
    stage, engine, conductor, matterAct, objectAct, pageAct, deskAct, coach, sound, present, setAct, startCamera,
    useDemo: () => use(demo),
    get fps() { return fps; },
    get camera() { return camera; },
    get tracking() { return camera ? { where: camera.where, rate: camera.rate, ms: camera.inferenceMs } : null; },
  },
});
