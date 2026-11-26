import type { GestureEngine, GestureFrame } from '../gesture/engine';
import type { AirPointer } from '../ui/airPointer';
import { HandPage, type PageTarget } from '../web/handPage';

export type PageActivity = 'idle' | 'aim' | 'click' | 'scroll' | 'sweep';

/**
 * Act II: a real website, steered by hand. The page runs tension-bridge.js
 * (injected for same-origin pages; any other site includes it), which holds
 * the same page driver a site embeds directly: hover, click, drag, scroll,
 * sliders, selects, focus. This act only decides where the hand points and
 * passes the gestures on.
 */
export interface BridgeMessage {
  tension: 2;
  type: 'hover' | 'press' | 'move' | 'release' | 'cancel' | 'leave' | 'key' | 'back' | 'forward';
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  key?: string;
  why?: 'hold';
}

export class PageAct {
  activity: PageActivity = 'idle';
  private active = false;
  private frame: HTMLIFrameElement;
  private form: HTMLFormElement;
  private input: HTMLInputElement;
  private bridged = false;
  /** the framed page's origin, as its bridge announced it: messages go only there */
  private origin = '';
  private status: HTMLElement;
  private helloTimer = 0;
  private lastAt = 0;
  private loaded = false;
  private hands: HandPage;
  /**
   * The frame shares the tab's history. To make sure a sweep can never take
   * the visitor off Tension itself, count the pages visited inside the frame
   * and only go back (or forward) through those.
   */
  private depth = 0;
  private ahead = 0;
  private pendingHistory = 0;
  private firstLoad = true;

  constructor(engine: GestureEngine, _air: AirPointer) {
    this.frame = document.getElementById('page-frame') as HTMLIFrameElement;
    this.form = document.getElementById('page-form') as HTMLFormElement;
    this.input = document.getElementById('page-url') as HTMLInputElement;
    this.status = document.getElementById('page-status')!;
    this.frame.addEventListener('load', () => {
      if (this.pendingHistory > 0) this.pendingHistory--;
      else if (this.firstLoad) this.firstLoad = false;
      else {
        this.depth++;
        this.ahead = 0;
      }
      this.bridged = false;
      this.hands.reset();
      this.inject();
      clearTimeout(this.helloTimer);
      this.helloTimer = window.setTimeout(() => {
        if (!this.bridged) this.say('This site has not added tension-bridge.js, so it can be seen but not steered.', false);
      }, 3500);
    });
    addEventListener('message', (ev) => {
      if (ev.source !== this.frame.contentWindow) return;
      const m = ev.data as { tension?: number; type?: string };
      if ((m?.tension === 1 || m?.tension === 2) && m.type === 'hello') {
        this.bridged = true;
        this.origin = ev.origin;
        this.say('Connected. Point, pinch, drag.', true);
      }
    });
    // the sample page by its full address: what is shown can be typed back
    const initial = new URLSearchParams(location.search).get('site') ?? new URL('./site.html', location.href).href;
    this.input.value = initial;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.open(this.input.value.trim());
    });

    const target: PageTarget = {
      hover: (x, y) => this.send({ tension: 2, type: 'hover', x, y }),
      press: (x, y) => this.send({ tension: 2, type: 'press', x, y }),
      move: (x, y) => this.send({ tension: 2, type: 'move', x, y }),
      release: (x, y, vx, vy) => this.send({ tension: 2, type: 'release', x, y, vx, vy }),
      cancel: () => this.send({ tension: 2, type: 'cancel' }),
      leave: () => this.send({ tension: 2, type: 'leave' }),
      key: (key, why) => this.send({ tension: 2, type: 'key', key, why }),
      tick: () => {},
    };
    this.hands = new HandPage(engine, target, {
      map: (cx, cy) => {
        const r = this.rect();
        const x = cx * innerWidth, y = cy * innerHeight;
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? { x: x - r.left, y: y - r.top } : null;
      },
      size: () => {
        const r = this.rect();
        return { w: r.width, h: r.height };
      },
      onSweep: (dir) => this.sweep(dir > 0),
      onActivity: (a) => this.mark(a === 'press' ? 'click' : a === 'scroll' ? 'scroll' : a === 'sweep' ? 'sweep' : a === 'idle' ? 'idle' : 'aim'),
    });
    this.hands.enabled = false;
    this.lastAt = performance.now();
  }

  private sweep(back: boolean): void {
    if (back && this.depth > 0) {
      this.depth--;
      this.ahead++;
    } else if (!back && this.ahead > 0) {
      this.ahead--;
      this.depth++;
    } else {
      this.say(back ? 'This is the first page here; nothing further back.' : 'Nothing ahead to go forward to.', this.bridged);
      return;
    }
    this.pendingHistory++;
    this.send({ tension: 2, type: back ? 'back' : 'forward' });
  }

  private say(text: string, ok: boolean): void {
    this.status.textContent = text;
    this.status.classList.toggle('is-ok', ok);
  }

  /** same-origin pages need no setup: the bridge is injected for them */
  private inject(): void {
    const win = this.frame.contentWindow;
    if (!win) return;
    try {
      // touching the document throws for cross-origin frames
      const doc = win.document;
      if (doc?.head && !doc.querySelector('script[data-tension-bridge]')) {
        const s = doc.createElement('script');
        s.src = new URL('./tension-bridge.js', location.href).href;
        s.dataset.tensionBridge = '';
        doc.head.appendChild(s);
      }
    } catch {
      /* cross-origin: the page must include the bridge itself */
    }
  }

  private send(m: BridgeMessage): void {
    if (!this.bridged || !this.origin) return;
    this.frame.contentWindow?.postMessage(m, this.origin);
  }

  update(frame: GestureFrame, dt: number): void {
    if (!this.active) return;
    this.hands.update(frame, dt);
    if (this.activity !== 'idle' && performance.now() - this.lastAt > 900 && this.hands.activity === 'aim') this.activity = 'aim';
  }

  setActive(on: boolean): void {
    this.active = on;
    this.rectCache = null;
    this.hands.enabled = on;
    if (on && !this.loaded) this.open(this.input.value);
    // a press cut short by the switch still lets go in the page
    if (!on) this.hands.reset();
  }

  open(url: string): void {
    if (!url) return;
    let href = url;
    if (!/^(https?:)?\/\//i.test(url) && !url.startsWith('./') && !url.startsWith('/')) href = `https://${url}`;
    this.bridged = false;
    this.firstLoad = true;
    this.depth = this.ahead = this.pendingHistory = 0;
    this.say('Opening…', false);
    this.frame.src = href;
    this.loaded = true;
  }

  /**
   * Where the page sits, measured at most every quarter second: it is asked
   * several times a frame, and each fresh measurement can force a layout.
   */
  private rectCache: DOMRect | null = null;
  private rectAt = 0;
  private rect(): DOMRect {
    const now = performance.now();
    if (!this.rectCache || now - this.rectAt > 250) {
      this.rectCache = this.frame.getBoundingClientRect();
      this.rectAt = now;
    }
    return this.rectCache;
  }

  private mark(a: PageActivity): void {
    this.activity = a;
    this.lastAt = performance.now();
  }
}
