/**
 * Drives a web page the way a mouse would, from a hand.
 *
 * A hand has no buttons and its events are not "trusted", so a page only
 * sees what this driver synthesises: pointer and mouse events with the right
 * order and targets (hover chains, enter/leave, press, release, click),
 * wheel or native scrolling, focus. Where a browser refuses to act on
 * untrusted input (a range thumb, a native select, a new tab, a file picker),
 * the driver does the job itself or says plainly that it cannot.
 *
 * One driver runs inside the page it drives: in-page through the SDK, or
 * inside a framed page through the bridge. Coordinates are CSS pixels of the
 * driven window's viewport.
 */

export type ScrollMode = 'auto' | 'native' | 'wheel' | ((dx: number, dy: number, at: Element | null) => void);

export interface DriverOptions {
  /**
   * How a pinch-drag scrolls. 'auto' sends wheel events to pages that run
   * their own smooth scrolling (Lenis and the like), scrolls natively
   * elsewhere, and falls back to wheel events when nothing native moved.
   */
  scroll?: ScrollMode;
  /** a new-tab link cannot open without a real click: follow it here instead */
  links?: 'same-tab' | 'new-tab';
  /** added to the hovered element and its ancestors (synthetic events never match :hover) */
  hoverClass?: string;
  /** added to the pressed element while pressed (never matches :active either) */
  activeClass?: string;
  /** draw the hand's cursor in this page */
  cursor?: boolean;
  zIndex?: number;
  /** told when the hand tried something only a real click may do */
  onBlocked?: (el: Element, why: string) => void;
}

/** what the cursor is over: shapes the ring */
export type Aim = 'none' | 'press' | 'text' | 'drag' | 'blocked';

/** the pointer id hands use; distinct from the real mouse (1) */
export const HAND_POINTER_ID = 7071;

const SLOP = 10; // px a press may wander and still be a click
/** how far beside a link or button a hand still means it, px */
const MAGNET = [12, 24];
/** how far off what it aims at a hand may drift before letting go of it, px */
const STICK = 16;
/** natural scrolling moves the page a little further than the hand */
const SCROLL_GAIN = 1.6;
const MAX_FLING = 6000; // px/s

interface Hit {
  el: Element | null;
  /** coordinates in the hit element's own document */
  x: number;
  y: number;
  /** a frame that cannot be reached into (another origin) */
  blocked: boolean;
}

type Mode = 'pending' | 'scroll' | 'drag' | 'range' | 'select' | 'blocked';

const INTERACTIVE =
  'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], [tabindex]:not([tabindex="-1"]), [onclick], [data-hand-click], [contenteditable=""], [contenteditable="true"]';
const FOCUSABLE = 'input, textarea, select, button, a[href], [tabindex], [contenteditable=""], [contenteditable="true"]';
const TEXTUAL = /^(text|search|email|url|tel|password|number|date|datetime-local|month|time|week)$/;

/* --------------------------------------------------------------- helpers */

/** the window an element lives in (a framed page has its own classes) */
type Realm = Window & typeof globalThis;
function viewOf(el: Element): Realm {
  return (el.ownerDocument.defaultView ?? window) as Realm;
}

function parentAcross(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.parentNode;
  if (root && (root as ShadowRoot).host) return (root as ShadowRoot).host;
  // out of a same-origin frame, into the frame element
  const frame = el.ownerDocument.defaultView?.frameElement;
  return el === el.ownerDocument.documentElement && frame ? frame : null;
}

/** the element, then its ancestors, across shadow roots and same-origin frames */
function chainOf(el: Element | null): Element[] {
  const out: Element[] = [];
  for (let e = el; e; e = parentAcross(e)) out.push(e);
  return out;
}

/** the deepest element at a point: into open shadow roots and same-origin frames */
function deepHit(doc: Document, x: number, y: number): Hit {
  let el = doc.elementFromPoint(x, y);
  while (el && el.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (el && el.tagName === 'IFRAME') {
    const frame = el as HTMLIFrameElement;
    let inner: Document | null = null;
    try {
      inner = frame.contentDocument;
    } catch {
      inner = null;
    }
    if (!inner) return { el, x, y, blocked: true };
    const r = frame.getBoundingClientRect();
    return deepHit(inner, x - r.left - frame.clientLeft, y - r.top - frame.clientTop);
  }
  return { el, x, y, blocked: false };
}

function canScroll(el: Element, axis: 'x' | 'y'): boolean {
  const s = getComputedStyle(el);
  const o = axis === 'y' ? s.overflowY : s.overflowX;
  if (!/(auto|scroll|overlay)/.test(o)) return false;
  return axis === 'y' ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1;
}

/** the scrollers a gesture at this element can move, innermost first, ending with the page */
function scrollersOf(el: Element | null, withPage = true): Element[] {
  const out: Element[] = [];
  const doc: Document | null = el?.ownerDocument ?? null;
  for (let e = el; e; e = e.parentElement ?? ((e.parentNode as ShadowRoot | null)?.host ?? null)) {
    if (e === e.ownerDocument.documentElement || e === e.ownerDocument.body) break;
    if (canScroll(e, 'y') || canScroll(e, 'x')) out.push(e);
  }
  // a page that hides its overflow scrolls itself some other way (a
  // transform, a custom engine): moving it natively would tear its layout
  if (withPage && doc?.scrollingElement && pageScrolls(doc)) out.push(doc.scrollingElement);
  return out;
}

function pageScrolls(doc: Document): boolean {
  const view = doc.defaultView;
  if (!view) return false;
  const hidden = (e: Element | null) => !!e && /(hidden|clip)/.test(view.getComputedStyle(e).overflowY);
  return !hidden(doc.documentElement) && !hidden(doc.body);
}

function nativeValueSetter(el: HTMLInputElement | HTMLSelectElement): (v: string) => void {
  const proto = Object.getPrototypeOf(el) as object;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  // frameworks wrap the instance's setter; the prototype's is the real one
  return (v: string) => (desc?.set ? desc.set.call(el, v) : ((el as HTMLInputElement).value = v));
}

/* ----------------------------------------------------------------- style */

const STYLE_ID = 'tension-hands-style';
function ensureStyle(doc: Document, z: number): void {
  if (doc.getElementById(STYLE_ID)) return;
  const s = doc.createElement('style');
  s.id = STYLE_ID;
  s.textContent = `
.th-cursor{position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;
  border:1.5px solid #fff;box-sizing:border-box;pointer-events:none;z-index:${z};mix-blend-mode:difference;
  opacity:0;transition:opacity .2s,width .16s,height .16s,margin .16s,background-color .16s,border-style .16s;will-change:transform}
.th-cursor.is-on{opacity:1}
.th-cursor[data-aim=press]{width:22px;height:22px;margin:-11px 0 0 -11px;background:rgba(255,255,255,.22)}
.th-cursor[data-aim=text]{width:6px;height:28px;margin:-14px 0 0 -3px;border-radius:3px}
.th-cursor[data-aim=drag]{width:40px;height:40px;margin:-20px 0 0 -20px;border-style:dotted}
.th-cursor[data-aim=blocked]{border-style:dashed;opacity:.55}
.th-cursor.is-down{width:14px;height:14px;margin:-7px 0 0 -7px;background:#fff}
.th-picker{position:fixed;z-index:${z - 1};min-width:220px;max-width:min(420px,calc(100vw - 24px));max-height:min(60vh,520px);
  overflow:auto;padding:6px;border-radius:14px;background:rgba(14,14,16,.94);border:1px solid rgba(255,255,255,.16);
  box-shadow:0 20px 60px rgba(0,0,0,.45);font:500 15px/1.2 system-ui,sans-serif;color:#f4f4f5;backdrop-filter:blur(12px)}
.th-picker button{display:block;width:100%;text-align:left;padding:13px 14px;border:0;border-radius:9px;background:none;
  color:inherit;font:inherit;cursor:pointer}
.th-picker button.hand-hover,.th-picker button:hover{background:rgba(255,255,255,.1)}
.th-picker button[aria-selected=true]{background:rgba(255,255,255,.18)}
@media (prefers-reduced-motion: reduce){.th-cursor{transition:none}}`;
  (doc.head ?? doc.documentElement).appendChild(s);
}

/* ---------------------------------------------------------------- driver */

export class PageDriver {
  readonly doc: Document;
  private opts: Required<Omit<DriverOptions, 'onBlocked' | 'scroll'>> & Pick<DriverOptions, 'onBlocked'> & { scroll: ScrollMode };
  private ring: HTMLElement | null = null;
  private ringAt = '';
  private aim: Aim = 'none';
  private chain: Element[] = [];
  private last: Hit = { el: null, x: 0, y: 0, blocked: false };
  private top = { x: 0, y: 0 };

  private mode: Mode | null = null;
  private pressHit: Hit | null = null;
  private pressAt = { x: 0, y: 0 };
  private prev = { x: 0, y: 0 };
  private moved = 0;
  private capture: Element | null = null;
  private scrollTarget: Element | null = null;
  private carry = { x: 0, y: 0 };
  private fling = { x: 0, y: 0 };
  private picker: HTMLElement | null = null;
  private restore: Array<() => void> = [];

  constructor(doc: Document = document, options: DriverOptions = {}) {
    this.doc = doc;
    this.opts = {
      scroll: options.scroll ?? 'auto',
      links: options.links ?? 'same-tab',
      hoverClass: options.hoverClass ?? 'hand-hover',
      activeClass: options.activeClass ?? 'hand-active',
      cursor: options.cursor ?? true,
      zIndex: options.zIndex ?? 2147483646,
      onBlocked: options.onBlocked,
    };
    this.patchPointerCapture();
  }

  /**
   * Libraries that drag (sliders, carousels, canvases) capture the pointer
   * they were pressed with. A hand's pointer is not one the browser knows,
   * so capture would throw and the drag would never start: capture of the
   * hand's pointer id is kept here instead, and the drag follows it.
   */
  private patchPointerCapture(): void {
    const view = this.doc.defaultView;
    if (!view) return;
    const proto = (view as unknown as { Element: typeof Element }).Element.prototype;
    const set = proto.setPointerCapture, release = proto.releasePointerCapture, has = proto.hasPointerCapture;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const driver = this;
    proto.setPointerCapture = function (this: Element, id: number) {
      if (id === HAND_POINTER_ID) {
        driver.capture = this;
        return;
      }
      return set.call(this, id);
    };
    proto.releasePointerCapture = function (this: Element, id: number) {
      if (id === HAND_POINTER_ID) {
        if (driver.capture === this) driver.capture = null;
        return;
      }
      return release.call(this, id);
    };
    proto.hasPointerCapture = function (this: Element, id: number) {
      if (id === HAND_POINTER_ID) return driver.capture === this;
      return has.call(this, id);
    };
    this.restore.push(() => {
      proto.setPointerCapture = set;
      proto.releasePointerCapture = release;
      proto.hasPointerCapture = has;
    });
  }

  /* ------------------------------------------------------------- cursor */

  private cursor(x: number, y: number, aim: Aim, down: boolean): void {
    if (!this.opts.cursor) return;
    if (!this.ring) {
      ensureStyle(this.doc, this.opts.zIndex);
      const r = this.doc.createElement('div');
      r.className = 'th-cursor';
      r.setAttribute('aria-hidden', 'true');
      (this.doc.body ?? this.doc.documentElement).appendChild(r);
      this.ring = r;
    }
    const t = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    if (t !== this.ringAt) this.ring.style.transform = this.ringAt = t;
    if (this.ring.dataset.aim !== aim) this.ring.dataset.aim = aim;
    this.ring.classList.toggle('is-down', down);
    this.ring.classList.add('is-on');
  }

  /* ------------------------------------------------------------- events */

  private fire(el: Element, type: string, h: { x: number; y: number }, buttons: number, extra: Partial<MouseEventInit> = {}): boolean {
    const view = viewOf(el);
    const isPointer = type.startsWith('pointer');
    const noBubble = type.endsWith('enter') || type.endsWith('leave');
    const init: PointerEventInit = {
      bubbles: !noBubble,
      cancelable: !noBubble && type !== 'pointercancel',
      composed: true,
      clientX: h.x,
      clientY: h.y,
      screenX: h.x + (view.screenX || 0),
      screenY: h.y + (view.screenY || 0),
      view,
      buttons,
      button: /down|up|click/.test(type) ? 0 : isPointer ? -1 : 0,
      detail: type === 'click' ? 1 : 0,
      ...extra,
    };
    let ev: Event;
    if (isPointer) {
      const P = (view as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent ?? PointerEvent;
      ev = new P(type, { ...init, pointerId: HAND_POINTER_ID, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: buttons ? 0.5 : 0 });
    } else {
      const M = (view as unknown as { MouseEvent?: typeof MouseEvent }).MouseEvent ?? MouseEvent;
      ev = new M(type, init);
    }
    return el.dispatchEvent(ev);
  }

  private both(el: Element, kind: 'over' | 'out' | 'move' | 'down' | 'up', h: { x: number; y: number }, buttons: number, related?: Element | null): void {
    const extra = related !== undefined ? { relatedTarget: related } : {};
    // a page that cancels pointerdown asks for no mouse events (as browsers do)
    const ok = this.fire(el, `pointer${kind}`, h, buttons, extra);
    if (kind === 'down' && !ok) {
      this.mouseSuppressed = true;
      return;
    }
    if (this.mouseSuppressed && (kind === 'move' || kind === 'up')) return;
    this.fire(el, `mouse${kind}`, h, buttons, extra);
  }
  private mouseSuppressed = false;

  /* -------------------------------------------------------------- hover */

  private aimOf(hit: Hit): Aim {
    const el = hit.el;
    if (!el) return 'none';
    if (hit.blocked) return 'blocked';
    const input = el.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
    if (input) {
      if (input instanceof viewOf(el).HTMLInputElement) {
        const t = (input as HTMLInputElement).type;
        if (t === 'file' || t === 'color') return 'blocked';
        if (t === 'range') return 'drag';
        if (TEXTUAL.test(t)) return 'text';
        return 'press';
      }
      return 'text';
    }
    if (el.closest(INTERACTIVE)) return 'press';
    const host = this.dragHost(el);
    if (host && !this.isPageRoot(host)) return 'drag';
    try {
      if (getComputedStyle(el).cursor === 'pointer') return 'press';
    } catch {
      /* detached */
    }
    return 'none';
  }

  /** an element that handles its own dragging, so a pinch-drag drags it */
  private dragHost(el: Element): Element | null {
    const marked = el.closest('[data-hand-drag]');
    if (marked) return marked;
    if (el.closest('[data-hand-scroll]')) return null;
    if (el.tagName === 'CANVAS') return el;
    // touch-action that forbids panning says "I move under a finger myself";
    // on the page itself it means the page scrolls with its own engine (and
    // its own momentum and settling), which a drag feeds as a finger would
    for (let e: Element | null = el; e; e = e.parentElement) {
      const ta = getComputedStyle(e).touchAction;
      if (ta === 'none' || ta === 'pinch-zoom') return e;
    }
    return null;
  }

  private isPageRoot(el: Element | null): boolean {
    return !!el && (el === el.ownerDocument.documentElement || el === el.ownerDocument.body);
  }

  /**
   * What a hand means at a point. A fingertip is far blunter than a mouse:
   * aim stays on what it was on until the hand clearly leaves it, and a
   * point just beside a link or a button means that link or button.
   */
  private resolve(x: number, y: number): Hit {
    const hit = deepHit(this.doc, x, y);
    if (!hit.el || hit.blocked || hit.el.closest(INTERACTIVE)) {
      this.stick = hit.el?.closest(INTERACTIVE) ?? null;
      return hit;
    }
    const s = this.stick;
    if (s && s.isConnected && s.ownerDocument === this.doc) {
      const r = s.getBoundingClientRect();
      if (x > r.left - STICK && x < r.right + STICK && y > r.top - STICK && y < r.bottom + STICK && r.width > 0) {
        return { el: s, x: Math.min(r.right - 1, Math.max(r.left + 1, x)), y: Math.min(r.bottom - 1, Math.max(r.top + 1, y)), blocked: false };
      }
    }
    for (const rad of MAGNET) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const near = deepHit(this.doc, x + Math.cos(a) * rad, y + Math.sin(a) * rad);
        const el = near.el?.closest(INTERACTIVE);
        if (el && !near.blocked) {
          this.stick = el;
          return near;
        }
      }
    }
    this.stick = null;
    return hit;
  }
  private stick: Element | null = null;

  /** the hand aims here: hover chain, enter/leave, move */
  hover(x: number, y: number): Aim {
    this.top = { x, y };
    const hit = this.resolve(x, y);
    this.last = hit;
    const next = chainOf(hit.el);
    const prevTarget = this.chain[0] ?? null;
    const target = next[0] ?? null;
    if (target !== prevTarget) {
      const keep = new Set(next);
      const was = new Set(this.chain);
      if (prevTarget) this.both(prevTarget, 'out', this.coordsFor(prevTarget, hit), 0, target);
      for (const e of this.chain) {
        if (keep.has(e)) continue;
        e.classList?.remove(this.opts.hoverClass);
        this.fire(e, 'pointerleave', this.coordsFor(e, hit), 0, { relatedTarget: target });
        this.fire(e, 'mouseleave', this.coordsFor(e, hit), 0, { relatedTarget: target });
      }
      if (target) this.both(target, 'over', hit, 0, prevTarget);
      for (let i = next.length - 1; i >= 0; i--) {
        const e = next[i];
        if (was.has(e)) continue;
        e.classList?.add(this.opts.hoverClass);
        this.fire(e, 'pointerenter', this.coordsFor(e, hit), 0, { relatedTarget: prevTarget });
        this.fire(e, 'mouseenter', this.coordsFor(e, hit), 0, { relatedTarget: prevTarget });
      }
      this.chain = next;
      this.aim = this.aimOf(hit);
    }
    if (target) this.both(target, 'move', hit, 0);
    this.cursor(x, y, this.aim, false);
    return this.aim;
  }

  /** an element in a parent document gets the point in that document */
  private coordsFor(el: Element, hit: Hit): { x: number; y: number } {
    return el.ownerDocument === hit.el?.ownerDocument ? hit : this.top;
  }

  /* -------------------------------------------------------------- press */

  get pressing(): boolean {
    return this.mode !== null;
  }

  press(x: number, y: number): void {
    if (this.mode) this.cancel();
    this.stopFling();
    const hit = this.last.el && this.top.x === x && this.top.y === y ? this.last : this.resolve(x, y);
    this.top = { x, y };
    this.pressHit = hit;
    this.pressAt = { x, y };
    this.prev = { x, y };
    this.moved = 0;
    this.capture = null;
    this.mouseSuppressed = false;
    this.carry = { x: 0, y: 0 };
    const el = hit.el;
    this.scrollTarget = el;
    if (this.picker && (!el || !this.picker.contains(el))) this.closePicker();
    if (!el) {
      this.mode = 'scroll';
      return;
    }
    if (hit.blocked) {
      this.mode = 'blocked';
      this.opts.onBlocked?.(el, 'This frame belongs to another site, so a hand cannot reach into it.');
      this.cursor(x, y, 'blocked', true);
      return;
    }
    const view = viewOf(el);
    const input = el.closest('input') as HTMLInputElement | null;
    if (input && input instanceof view.HTMLInputElement && (input.type === 'file' || input.type === 'color')) {
      this.mode = 'blocked';
      this.opts.onBlocked?.(input, input.type === 'file' ? 'Choosing a file needs a real click.' : 'The colour picker needs a real click.');
      this.cursor(x, y, 'blocked', true);
      return;
    }
    el.classList?.add(this.opts.activeClass);
    if (input && input instanceof view.HTMLInputElement && input.type === 'range' && !input.disabled) {
      this.mode = 'range';
      this.both(input, 'down', hit, 1);
      this.setRange(input, hit.x);
    } else if (el.closest('select') && !(el.closest('select') as HTMLSelectElement).disabled) {
      this.mode = 'select';
      this.both(el, 'down', hit, 1);
    } else if (this.dragHost(el)) {
      this.mode = 'drag';
      this.both(el, 'down', hit, 1);
    } else {
      this.mode = 'pending';
      this.both(el, 'down', hit, 1);
    }
    this.cursor(x, y, this.aim, true);
  }

  /** the pinched hand moved to (x, y) */
  move(x: number, y: number): void {
    if (!this.mode) return;
    const dx = x - this.prev.x, dy = y - this.prev.y;
    this.prev = { x, y };
    this.top = { x, y };
    this.moved = Math.max(this.moved, Math.hypot(x - this.pressAt.x, y - this.pressAt.y));
    const hit = this.pressHit;
    const local = this.localPoint(x, y);
    switch (this.mode) {
      case 'range':
        if (hit?.el) this.setRange(hit.el.closest('input') as HTMLInputElement, local.x);
        break;
      case 'drag': {
        const to = this.capture ?? deepHit(this.doc, x, y).el ?? hit?.el;
        if (to) this.both(to, 'move', local, 1);
        break;
      }
      case 'pending':
      case 'select':
        if (this.moved > SLOP) {
          const sx = x - this.pressAt.x, sy = y - this.pressAt.y;
          const sideways = Math.abs(sx) > Math.abs(sy) * 1.4;
          if (sideways && this.mode === 'pending' && hit?.el && !scrollersOf(hit.el, false).some((e) => canScroll(e, 'x'))) {
            // a sideways pull where nothing scrolls sideways: the page gets
            // a mouse drag (rails, carousels, sliders built on pointer events)
            this.mode = 'drag';
            this.both(this.capture ?? hit.el, 'move', local, 1);
            break;
          }
          // a press that travels is a scroll: the pressed element hears the
          // press end, and is never clicked
          if (hit?.el) {
            hit.el.classList?.remove(this.opts.activeClass);
            this.both(hit.el, 'up', local, 0);
          }
          this.mode = 'scroll';
          // natural scrolling: content follows the hand, like paper
          this.scrollBy(-sx * SCROLL_GAIN, -sy * SCROLL_GAIN);
        }
        break;
      case 'scroll':
        this.scrollBy(-dx * SCROLL_GAIN, -dy * SCROLL_GAIN);
        break;
    }
    this.cursor(x, y, this.mode === 'scroll' ? 'none' : this.aim, true);
  }

  /** the pinch opened at (x, y), the hand moving at (vx, vy) px/s */
  release(x: number, y: number, vx = 0, vy = 0): void {
    const mode = this.mode;
    if (!mode) return;
    const hit = this.pressHit;
    const local = this.localPoint(x, y);
    this.mode = null;
    hit?.el?.classList?.remove(this.opts.activeClass);
    switch (mode) {
      case 'pending':
        if (hit?.el) {
          this.both(hit.el, 'up', hit, 0);
          this.click(hit);
        }
        break;
      case 'select': {
        if (hit?.el) this.both(hit.el, 'up', hit, 0);
        const sel = hit?.el?.closest('select') as HTMLSelectElement | null;
        if (sel) this.openPicker(sel);
        break;
      }
      case 'range': {
        const input = hit?.el?.closest('input');
        if (input) {
          this.both(input, 'up', local, 0);
          input.dispatchEvent(new (viewOf(input).Event)('change', { bubbles: true }));
        }
        break;
      }
      case 'drag': {
        const to = this.capture ?? deepHit(this.doc, x, y).el ?? hit?.el;
        if (to) this.both(to, 'up', local, 0);
        // a drag that barely moved was a click
        if (this.moved <= SLOP && hit) this.click(hit);
        if (this.capture) {
          this.fire(this.capture, 'lostpointercapture', local, 0);
          this.capture = null;
        }
        break;
      }
      case 'scroll':
        this.startFling(-vx * SCROLL_GAIN, -vy * SCROLL_GAIN);
        break;
      case 'blocked':
        break;
    }
    this.pressHit = null;
    this.hover(x, y);
  }

  /** the hand vanished mid-press: let go without clicking */
  cancel(): void {
    const hit = this.pressHit;
    if (this.mode && hit?.el && this.mode !== 'scroll' && this.mode !== 'blocked') {
      hit.el.classList?.remove(this.opts.activeClass);
      this.fire(this.capture ?? hit.el, 'pointercancel', hit, 0);
      if (!this.mouseSuppressed) this.fire(this.capture ?? hit.el, 'mouseup', hit, 0);
    }
    this.mode = null;
    this.pressHit = null;
    this.capture = null;
  }

  /** the hand left: hover ends, the cursor fades */
  leave(): void {
    this.cancel();
    const prevTarget = this.chain[0];
    if (prevTarget) this.both(prevTarget, 'out', this.top, 0, null);
    for (const e of this.chain) {
      e.classList?.remove(this.opts.hoverClass);
      this.fire(e, 'pointerleave', this.top, 0, { relatedTarget: null });
      this.fire(e, 'mouseleave', this.top, 0, { relatedTarget: null });
    }
    this.chain = [];
    this.aim = 'none';
    this.ring?.classList.remove('is-on');
  }

  /**
   * A key, for gestures that mean one (an open palm held still means
   * Escape). A palm held still over something it could press, type into or
   * drag is aiming, not dismissing: someone deciding which row of a list to
   * pick holds still too. So a hold's key only goes out over empty space.
   */
  key(key: string, why?: 'hold'): void {
    if (why === 'hold' && this.aim !== 'none') return;
    const target = (this.doc.activeElement && this.doc.activeElement !== this.doc.body ? this.doc.activeElement : this.doc) as EventTarget;
    if (key === 'Escape' && this.picker) {
      this.closePicker();
      return;
    }
    const K = (this.doc.defaultView as unknown as { KeyboardEvent?: typeof KeyboardEvent })?.KeyboardEvent ?? KeyboardEvent;
    const init = { key, code: key, bubbles: true, cancelable: true, composed: true };
    const go = target.dispatchEvent(new K('keydown', init));
    target.dispatchEvent(new K('keyup', init));
    // a browser closes dialogs and popovers only for a real Escape key: do
    // what it would, unless the page took the key for itself
    if (key === 'Escape' && go) this.dismiss();
  }

  private dismiss(): void {
    const popovers = Array.from(this.doc.querySelectorAll('[popover]')).filter((p) => {
      try {
        return p.matches(':popover-open');
      } catch {
        return false;
      }
    });
    const top = popovers.pop() as (HTMLElement & { hidePopover?: () => void }) | undefined;
    if (top?.hidePopover) {
      top.hidePopover();
      return;
    }
    const dialogs = Array.from(this.doc.querySelectorAll('dialog[open]')) as Array<HTMLDialogElement & { requestClose?: () => void }>;
    const d = dialogs.pop();
    if (!d) return;
    if (d.requestClose) d.requestClose();
    else if (d.dispatchEvent(new (viewOf(d).Event)('cancel', { cancelable: true }))) d.close();
  }

  /** where a top-level point falls in the pressed element's document */
  private localPoint(x: number, y: number): { x: number; y: number } {
    const el = this.pressHit?.el;
    if (!el || el.ownerDocument === this.doc) return { x, y };
    return { x: this.pressHit!.x + (x - this.pressAt.x), y: this.pressHit!.y + (y - this.pressAt.y) };
  }

  /* -------------------------------------------------------------- click */

  private click(hit: Hit): void {
    const el = hit.el;
    if (!el) return;
    const view = viewOf(el);
    const anchor = el.closest('a[href]') as HTMLAnchorElement | null;
    let follow: string | null = null;
    // a new tab needs a real click; unless the page handles the click
    // itself, follow the link in this tab instead
    const newTab = anchor && this.opts.links === 'same-tab' && (anchor.target === '_blank' || anchor.target === '_new');
    const late = (e: Event) => {
      if (e.target && !e.defaultPrevented && anchor) {
        e.preventDefault();
        follow = anchor.href;
      }
    };
    if (anchor && /^(mailto|tel|sms):/i.test(anchor.href)) {
      const to = decodeURIComponent(anchor.href.replace(/^[a-z]+:/i, '').split('?')[0]);
      this.opts.onBlocked?.(anchor, `Mail and phone links need a real click: ${to}`);
    }
    if (newTab) view.addEventListener('click', late);
    this.fire(el, 'click', hit, 0);
    if (newTab) view.removeEventListener('click', late);
    if (follow) view.location.assign(follow);

    // focus as a mouse press would, with the caret where the hand pointed
    const focusable = el.closest(FOCUSABLE) as HTMLElement | null;
    if (focusable && focusable.ownerDocument.activeElement !== focusable) {
      try {
        focusable.focus({ preventScroll: true });
      } catch {
        /* not focusable after all */
      }
    }
    const field = el.closest('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
    if (field && (field.tagName === 'TEXTAREA' || TEXTUAL.test((field as HTMLInputElement).type))) {
      try {
        const end = field.value.length;
        field.setSelectionRange(end, end);
      } catch {
        /* some input types have no selection */
      }
    } else if (el.closest('[contenteditable=""], [contenteditable="true"]')) {
      const doc = el.ownerDocument as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
      const range = doc.caretRangeFromPoint?.(hit.x, hit.y);
      if (range) {
        const sel = view.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
  }

  /* -------------------------------------------------------------- range */

  private setRange(input: HTMLInputElement, x: number): void {
    const r = input.getBoundingClientRect();
    const thumb = Math.min(20, r.height);
    const t = Math.min(1, Math.max(0, (x - r.left - thumb / 2) / Math.max(1, r.width - thumb)));
    const min = Number(input.min || 0), max = Number(input.max || 100);
    const step = input.step === 'any' ? 0 : Number(input.step || 1);
    let v = min + t * (max - min);
    if (step > 0) v = Math.round((v - min) / step) * step + min;
    const next = String(Math.min(max, Math.max(min, v)));
    if (next === input.value) return;
    nativeValueSetter(input)(next);
    input.dispatchEvent(new (viewOf(input).Event)('input', { bubbles: true }));
  }

  /* ------------------------------------------------------------- select */

  /**
   * A native select cannot be opened by script: the hand gets a list of its
   * own, with rows big enough to aim at, that sets the select as a click would.
   */
  private openPicker(sel: HTMLSelectElement): void {
    this.closePicker();
    ensureStyle(this.doc, this.opts.zIndex);
    const p = this.doc.createElement('div');
    p.className = 'th-picker';
    p.setAttribute('role', 'listbox');
    const r = sel.getBoundingClientRect();
    const frame = sel.ownerDocument.defaultView?.frameElement;
    const off = frame && sel.ownerDocument !== this.doc ? frame.getBoundingClientRect() : { left: 0, top: 0 };
    p.style.left = `${Math.max(12, Math.min(off.left + r.left, innerWidth - 240))}px`;
    const below = off.top + r.bottom + 6;
    if (below < innerHeight * 0.55) p.style.top = `${below}px`;
    else p.style.bottom = `${Math.max(12, innerHeight - (off.top + r.top) + 6)}px`;
    Array.from(sel.options).forEach((o, i) => {
      if (o.hidden) return;
      const b = this.doc.createElement('button');
      b.type = 'button';
      b.textContent = o.label || o.text;
      b.disabled = o.disabled;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(o.selected));
      b.addEventListener('click', () => {
        if (sel.multiple) o.selected = !o.selected;
        else sel.selectedIndex = i;
        const E = viewOf(sel).Event;
        sel.dispatchEvent(new E('input', { bubbles: true }));
        sel.dispatchEvent(new E('change', { bubbles: true }));
        if (sel.multiple) b.setAttribute('aria-selected', String(o.selected));
        else this.closePicker();
      });
      p.appendChild(b);
    });
    (this.doc.body ?? this.doc.documentElement).appendChild(p);
    this.picker = p;
    p.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }

  closePicker(): void {
    this.picker?.remove();
    this.picker = null;
  }

  /* ------------------------------------------------------------- scroll */

  private wheelSite(): boolean {
    const html = this.doc.documentElement;
    return html.classList.contains('lenis') || html.classList.contains('lenis-smooth') || html.hasAttribute('data-lenis-prevent-wheel') || !!(this.doc.defaultView as unknown as { lenis?: unknown })?.lenis;
  }

  /** scroll content by (dx, dy) px at the press point: positive dy shows what is below */
  scrollBy(dx: number, dy: number): void {
    const mode = this.opts.scroll;
    const at = this.scrollTarget;
    if (typeof mode === 'function') {
      mode(dx, dy, at);
      return;
    }
    if (mode === 'wheel' || (mode === 'auto' && this.wheelSite())) {
      // the page's own scroller hears it as a wheel; a scroller it leaves
      // alone (an inner panel it does not manage) is moved natively
      if (!this.wheel(dx, dy)) this.nativeScroll(dx, dy, at, false);
      return;
    }
    const rest = this.nativeScroll(dx, dy, at, true);
    // nothing native moved at all: the page runs its own scrolling
    if (mode === 'auto' && Math.abs(rest.x - Math.trunc(dx)) < 1 && Math.abs(rest.y - Math.trunc(dy)) < 1 && (Math.abs(rest.x) >= 1 || Math.abs(rest.y) >= 1)) {
      this.wheel(rest.x, rest.y);
    }
  }

  /** a wheel event where the hand is; true if the page took it */
  private wheel(dx: number, dy: number): boolean {
    const at = this.scrollTarget ?? this.doc.documentElement;
    const view = viewOf(at);
    const W = (view as unknown as { WheelEvent?: typeof WheelEvent }).WheelEvent ?? WheelEvent;
    const p = this.pressHit && this.pressHit.el === at ? this.pressHit : this.top;
    const ev = new W('wheel', { deltaX: dx, deltaY: dy, deltaMode: 0, clientX: p.x, clientY: p.y, bubbles: true, cancelable: true, composed: true, view });
    at.dispatchEvent(ev);
    return ev.defaultPrevented;
  }

  /** scroll the innermost scroller that can move, handing what is left to the next one out */
  private nativeScroll(dx: number, dy: number, at: Element | null, withPage: boolean): { x: number; y: number } {
    // whole pixels only; the fractions wait for the next move
    this.carry.x += dx;
    this.carry.y += dy;
    let rx = Math.trunc(this.carry.x), ry = Math.trunc(this.carry.y);
    this.carry.x -= rx;
    this.carry.y -= ry;
    if (!rx && !ry) return { x: 0, y: 0 };
    for (const s of scrollersOf(at, withPage)) {
      const bx = s.scrollLeft, by = s.scrollTop;
      s.scrollBy({ left: rx, top: ry, behavior: 'instant' as ScrollBehavior });
      rx -= s.scrollLeft - bx;
      ry -= s.scrollTop - by;
      if (Math.abs(rx) < 1 && Math.abs(ry) < 1) return { x: 0, y: 0 };
    }
    return { x: rx, y: ry };
  }

  /* -------------------------------------------------------------- fling */

  private startFling(vx: number, vy: number): void {
    const s = Math.hypot(vx, vy);
    const k = s > MAX_FLING ? MAX_FLING / s : 1;
    this.fling = s < 120 ? { x: 0, y: 0 } : { x: vx * k, y: vy * k };
  }

  stopFling(): void {
    this.fling = { x: 0, y: 0 };
  }

  get flinging(): boolean {
    return this.fling.x !== 0 || this.fling.y !== 0;
  }

  /** call every frame: carries a thrown scroll on and lets it settle */
  tick(dt: number): void {
    if (!this.flinging) return;
    this.scrollBy(this.fling.x * dt, this.fling.y * dt);
    const decay = Math.exp(-dt * 3.2);
    this.fling.x *= decay;
    this.fling.y *= decay;
    if (Math.hypot(this.fling.x, this.fling.y) < 24) this.stopFling();
  }

  /* --------------------------------------------------------------- done */

  destroy(): void {
    this.leave();
    this.closePicker();
    this.ring?.remove();
    this.ring = null;
    for (const r of this.restore) r();
    this.restore = [];
  }
}
