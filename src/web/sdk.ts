import { PageDriver, type DriverOptions, type ScrollMode } from './pageDriver';
import type { HandPage, PageActivity } from './handPage';
import type { TrackingStats } from '../input/cameraSource';

export type { TrackingStats };

/**
 * Tension Hands: steer any page with bare hands through the webcam.
 *
 *   import { createHands } from './tension-hands.js';
 *   const hands = createHands({ assets: '/hands/' });   // a toggle appears
 *
 * Everything heavy (camera, hand model, gesture engine) loads only when the
 * visitor asks for hands. Nothing leaves the device.
 */

export type HandsState = 'off' | 'starting' | 'loading' | 'on' | 'error';

export interface HandsOptions {
  /** folder that holds mediapipe/ (the runtime and the hand model); default: beside this script */
  assets?: string;
  /** how a pinch-drag scrolls; 'auto' suits native pages and wheel-driven (Lenis) ones alike */
  scroll?: ScrollMode;
  /** a sweep of an open hand: 'history' goes back/forward within this site, or your own handler */
  sweep?: 'history' | 'none' | ((dir: 'back' | 'forward') => void);
  /** an open palm held still: 'escape' sends Escape (closes what is open), or your own handler */
  hold?: 'escape' | 'none' | (() => void);
  /** new-tab links cannot open without a real click; 'same-tab' follows them here */
  links?: DriverOptions['links'];
  /** draw the floating toggle (default), or false to drive it from your own UI */
  button?: boolean;
  /** come back on after a reload or a new page, if the camera was already allowed (default true) */
  resume?: boolean;
  hoverClass?: string;
  activeClass?: string;
  /**
   * Copy the page's own :hover and :active rules onto the hand's classes, so
   * hover styles work under a hand without touching the stylesheet (default
   * true; stylesheets from other origins cannot be read and are skipped)
   */
  mirrorHover?: boolean;
  /** draw the hand's cursor ring (default true; turn off if the page draws its own cursor from pointer events) */
  cursor?: boolean;
  /**
   * Hands the model watches for (default 1). A page is driven by one hand,
   * and one is far cheaper per frame: a model watching for two searches the
   * whole frame for the second on every frame while only one is up.
   */
  hands?: 1 | 2;
  /**
   * Camera frame rate to ask for (default 60): a preference, never a demand.
   * Tracking runs as fast as the camera delivers and the model keeps up;
   * `stats()` says which of the two is the limit on this device.
   */
  frameRate?: number;
  /** messages for the visitor (a refused action, an error), for pages that show them their own way */
  onNote?: (text: string) => void;
  zIndex?: number;
  /** words on the toggle; give your own for other languages */
  labels?: Partial<typeof LABELS>;
  onState?: (state: HandsState, detail?: string) => void;
  onActivity?: (activity: PageActivity) => void;
}

const LABELS = {
  start: 'Use your hands',
  waking: 'Waking the camera…',
  loading: 'Loading the hand model…',
  watching: 'Show a hand',
  one: 'Hand on',
  stop: 'Stop',
  denied: 'Camera declined. The mouse still works.',
  missing: 'No camera found.',
  busy: 'The camera is busy in another app.',
  failed: 'Hands could not start.',
  blocked: 'That needs a real click.',
  help: 'Point to aim · pinch to click · pinch and drag to scroll · sweep to go back · hold an open palm to close',
};

const RESUME_KEY = 'tension-hands.on';
const SCRIPT_URL = import.meta.url;

export interface Hands {
  readonly state: HandsState;
  start(): Promise<void>;
  stop(): void;
  toggle(): Promise<void>;
  destroy(): void;
  /** what tracking is doing right now, measured (null while off) */
  stats(): TrackingStats | null;
}

export function createHands(options: HandsOptions = {}): Hands {
  const labels = { ...LABELS, ...options.labels };
  const zIndex = options.zIndex ?? 2147483000;
  let state: HandsState = 'off';
  let runtime: Runtime | null = null;
  let starting: Promise<void> | null = null;
  const ui = options.button === false ? null : mountToggle(labels, zIndex);
  const note = (text: string) => {
    ui?.flash(text);
    options.onNote?.(text);
  };

  const setState = (s: HandsState, detail?: string) => {
    state = s;
    ui?.render(s, detail);
    options.onState?.(s, detail);
  };

  const start = async (): Promise<void> => {
    if (state === 'on' || starting) return starting ?? undefined;
    starting = (async () => {
      setState('starting', labels.waking);
      try {
        const { boot } = await import('./runtime');
        runtime = await boot(
          {
            assets: options.assets ?? new URL('./', SCRIPT_URL).href,
            driver: {
              scroll: options.scroll ?? 'auto',
              links: options.links ?? 'same-tab',
              hoverClass: options.hoverClass,
              activeClass: options.activeClass,
              cursor: options.cursor ?? true,
              zIndex: zIndex + 10,
              onBlocked: (_el, why) => note(why || labels.blocked),
            },
            mirrorHover: options.mirrorHover ?? true,
            hands: options.hands ?? 1,
            frameRate: options.frameRate ?? 60,
            sweep: options.sweep ?? 'history',
            hold: options.hold ?? 'escape',
            onActivity: options.onActivity,
            onHands: (n) => state === 'on' && ui?.render('on', n ? labels.one : labels.watching),
            onLost: () => {
              stop();
              note(labels.failed);
            },
          },
          () => setState('loading', labels.loading),
        );
        setState('on', labels.watching);
        try {
          sessionStorage.setItem(RESUME_KEY, '1');
        } catch {
          /* private mode */
        }
      } catch (e) {
        const name = (e as DOMException)?.name;
        const msg = name === 'NotAllowedError' ? labels.denied : name === 'NotFoundError' ? labels.missing : name === 'NotReadableError' ? labels.busy : labels.failed;
        console.warn('Tension Hands:', e);
        setState('error', msg);
        options.onNote?.(msg);
        window.setTimeout(() => state === 'error' && setState('off'), 4000);
      } finally {
        starting = null;
      }
    })();
    return starting;
  };

  const stop = (): void => {
    runtime?.stop();
    runtime = null;
    try {
      sessionStorage.removeItem(RESUME_KEY);
    } catch {
      /* private mode */
    }
    setState('off');
  };

  ui?.onToggle(() => (state === 'on' || state === 'starting' || state === 'loading' ? stop() : void start()));
  setState('off');

  // a visitor who turned hands on keeps them across pages of the site, as
  // long as the camera is already allowed (no prompt without a click)
  if (options.resume !== false && window.top === window) {
    let want = false;
    try {
      want = sessionStorage.getItem(RESUME_KEY) === '1';
    } catch {
      /* private mode */
    }
    if (want) {
      void navigator.permissions
        ?.query({ name: 'camera' as PermissionName })
        .then((p) => {
          if (p.state === 'granted') void start();
        })
        .catch(() => {});
    }
  }

  return {
    get state() {
      return state;
    },
    start,
    stop,
    toggle: () => (state === 'on' ? Promise.resolve(stop()) : start()),
    stats: () => runtime?.stats() ?? null,
    destroy() {
      stop();
      ui?.destroy();
    },
  };
}

/* ------------------------------------------------------------- runtime */

export interface Runtime {
  stop(): void;
  page: HandPage;
  stats(): TrackingStats;
}

export interface RuntimeOptions {
  assets: string;
  driver: DriverOptions;
  mirrorHover: boolean;
  hands: 1 | 2;
  frameRate: number;
  sweep: NonNullable<HandsOptions['sweep']>;
  hold: NonNullable<HandsOptions['hold']>;
  onActivity?: (a: PageActivity) => void;
  onHands?: (n: number) => void;
  onLost?: () => void;
}

export { PageDriver };

/* -------------------------------------------------------------- toggle */

function mountToggle(labels: typeof LABELS, z: number) {
  const host = document.createElement('div');
  host.setAttribute('data-tension-hands', '');
  host.style.cssText = `position:fixed;z-index:${z};left:max(16px, env(safe-area-inset-left));bottom:max(16px, env(safe-area-inset-bottom));`;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
<style>
  :host { all: initial; }
  .wrap { display: flex; align-items: center; gap: 8px; font: 500 13px/1 var(--th-font, ui-sans-serif, system-ui, sans-serif); letter-spacing: .01em; }
  button { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; gap: 9px; height: 38px; padding: 0 16px 0 13px;
    border-radius: 999px; color: var(--th-fg, #f4f4f5); background: var(--th-bg, rgba(12,12,14,.72)); border: 1px solid var(--th-line, rgba(255,255,255,.16));
    backdrop-filter: blur(14px) saturate(1.2); -webkit-backdrop-filter: blur(14px) saturate(1.2); transition: background .2s, border-color .2s; }
  button:hover, button.hand-hover { border-color: rgba(255,255,255,.4); }
  button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid currentColor; box-sizing: border-box; }
  .is-on .dot { background: currentColor; animation: pulse 2.4s ease-in-out infinite; }
  .is-busy .dot { border-style: dotted; animation: spin 1.2s linear infinite; }
  .is-error .dot { border-color: #ff8a80; }
  .stop { display: none; opacity: .6; padding-left: 10px; margin-left: 2px; border-left: 1px solid currentColor; }
  .is-on .stop { display: inline; }
  .note { max-width: min(360px, calc(100vw - 40px)); padding: 9px 13px; border-radius: 12px; color: var(--th-fg, #f4f4f5);
    background: var(--th-bg, rgba(12,12,14,.72)); border: 1px solid var(--th-line, rgba(255,255,255,.16)); backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px); line-height: 1.35; opacity: 0; transform: translateY(4px); transition: opacity .25s, transform .25s; pointer-events: none; }
  .note.is-shown { opacity: 1; transform: none; }
  @keyframes pulse { 50% { opacity: .35 } }
  @keyframes spin { to { transform: rotate(360deg) } }
  @media (prefers-reduced-motion: reduce) { .dot { animation: none !important } .note { transition: none } }
</style>
<div class="wrap"><button type="button" aria-live="polite"><span class="dot"></span><span class="label"></span><span class="stop"></span></button><div class="note" role="status"></div></div>`;
  document.body.appendChild(host);
  const btn = root.querySelector('button')!;
  const label = root.querySelector('.label')!;
  const stopEl = root.querySelector('.stop')!;
  const note = root.querySelector('.note') as HTMLElement;
  stopEl.textContent = labels.stop;
  btn.title = labels.help;
  let noteTimer = 0;
  const flash = (text: string, ms = 3200) => {
    note.textContent = text;
    note.classList.add('is-shown');
    clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => note.classList.remove('is-shown'), ms);
  };
  let helped = false;
  return {
    render(s: HandsState, detail?: string) {
      btn.className = s === 'on' ? 'is-on' : s === 'starting' || s === 'loading' ? 'is-busy' : s === 'error' ? 'is-error' : '';
      label.textContent = s === 'off' ? labels.start : detail ?? labels.start;
      btn.setAttribute('aria-pressed', String(s === 'on'));
      if (s === 'error' && detail) flash(detail);
      if (s === 'on' && !helped) {
        helped = true;
        flash(labels.help, 6500);
      }
    },
    flash,
    onToggle(fn: () => void) {
      btn.addEventListener('click', fn);
    },
    destroy() {
      host.remove();
    },
  };
}
