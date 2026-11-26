import type { GestureEngine, GestureEvent, GestureFrame, TrackedHand } from '../gesture/engine';
import type { Aim } from './pageDriver';

/**
 * Hand gestures, as a page understands them. One hand plays the page:
 *
 *   aim (an open or pointing hand)   → hover, at the cursor
 *   pinch and let go                 → click
 *   pinch and drag                   → scroll (content follows the hand),
 *                                      or drag what drags itself (sliders,
 *                                      carousels, canvases); a throw carries on
 *   sweep an open hand               → back / forward
 *   hold an open palm still          → Escape (close what is open)
 *
 * The page itself is reached through a PageTarget: the driver in this page,
 * or a framed page's driver over postMessage.
 */
export interface PageTarget {
  hover(x: number, y: number): Aim | void;
  press(x: number, y: number): void;
  move(x: number, y: number): void;
  release(x: number, y: number, vx: number, vy: number): void;
  cancel(): void;
  leave(): void;
  /** a key; why 'hold' means an open palm held still asked for it */
  key(key: string, why?: 'hold'): void;
  tick(dt: number): void;
}

export interface HandPageOptions {
  /** where a hand's cursor (0..1 of this window) lands in the page, in its CSS px; null when outside */
  map(cx: number, cy: number): { x: number; y: number } | null;
  /** size of the page's viewport in CSS px (scroll gain follows it) */
  size(): { w: number; h: number };
  /** a sweep: -1 forward, 1 back (as the engine reports it). Default: none */
  onSweep?: (dir: -1 | 1) => void;
  /** an open palm held still. Default: Escape */
  onHold?: () => void;
  /** may this pinch press the page? (false when the hand is on chrome around it) */
  mayPress?: (hand: TrackedHand) => boolean;
  /** told whenever what the hand does changes */
  onActivity?: (a: PageActivity) => void;
}

export type PageActivity = 'idle' | 'aim' | 'press' | 'scroll' | 'sweep' | 'hold';

export class HandPage {
  enabled = true;
  activity: PageActivity = 'idle';
  private id = -1;
  private pressing = false;
  private grip0 = { x: 0, y: 0 };
  private at0 = { x: 0, y: 0 };
  private last = { x: 0, y: 0 };
  private hovering = false;
  private off: () => void;

  constructor(
    engine: GestureEngine,
    private target: PageTarget,
    private opts: HandPageOptions,
  ) {
    this.off = engine.on((e) => this.event(e));
  }

  private set(a: PageActivity): void {
    if (a === this.activity) return;
    this.activity = a;
    this.opts.onActivity?.(a);
  }

  private event(e: GestureEvent): void {
    if (!this.enabled) return;
    if (e.type === 'pinchstart') {
      if (this.pressing || (this.id !== -1 && e.hand.id !== this.id)) return;
      if (this.opts.mayPress && !this.opts.mayPress(e.hand)) return;
      // press at the stabilised aim: where the hand pointed before the fingers
      // began to close (closing fingers pull the drawn ring off small targets)
      const p = this.opts.map(e.hand.cursor.x, e.hand.cursor.y);
      if (!p) return;
      this.id = e.hand.id;
      this.pressing = true;
      this.grip0 = { ...e.hand.drawnGrip };
      this.at0 = p;
      this.last = p;
      this.target.press(p.x, p.y);
      this.set('press');
    } else if (e.type === 'pinchend' && this.pressing && e.hand.id === this.id) {
      this.pressing = false;
      // a hand that vanished mid-pinch is let go of, never clicked: only
      // fingers seen to open mean "release"
      if (e.hand.stale > 0) {
        this.target.cancel();
        return;
      }
      const { w, h } = this.opts.size();
      // the hand's speed carries into the page: a throw
      this.target.release(this.last.x, this.last.y, e.hand.vel.x * w, e.hand.vel.y * h);
      this.set('aim');
    } else if (e.type === 'leave' && e.hand.id === this.id) {
      if (this.pressing) this.target.cancel();
      this.pressing = false;
      this.id = -1;
      this.hovering = false;
      this.target.leave();
      this.set('idle');
    } else if (e.type === 'swipe' && !this.pressing && e.hand.id === this.id) {
      this.opts.onSweep?.(e.dir);
      this.set('sweep');
    } else if (e.type === 'hold' && !this.pressing && e.hand.id === this.id) {
      if (this.opts.onHold) this.opts.onHold();
      else this.target.key('Escape', 'hold');
      this.set('hold');
    }
  }

  /** call every rendered frame */
  update(frame: GestureFrame, dt: number): void {
    this.target.tick(dt);
    if (!this.enabled) return;
    if (frame.source !== 'camera') {
      if (this.hovering) this.reset();
      return;
    }
    // follow one hand: the one pressing, else the first one in view
    let h = this.id !== -1 ? frame.hands.find((x) => x.id === this.id) : undefined;
    if (!h || h.stale) {
      if (this.pressing && h && h.stale) return; // a blink in tracking mid-press: hold on
      h = frame.hands.find((x) => !x.stale);
      if (!h) {
        if (this.hovering) this.reset();
        return;
      }
      if (this.pressing) {
        this.target.cancel();
        this.pressing = false;
      }
      this.id = h.id;
    }
    if (this.pressing) {
      // pressed things follow the knuckles, which stay put as fingers close
      const { w, h: ht } = this.opts.size();
      const x = this.at0.x + (h.drawnGrip.x - this.grip0.x) * w;
      const y = this.at0.y + (h.drawnGrip.y - this.grip0.y) * ht;
      this.last = { x, y };
      this.target.move(x, y);
      this.set('scroll');
      return;
    }
    // the drawn cursor: it moves on every display frame, not only when the camera has a frame
    const p = this.opts.map(h.drawnCursor.x, h.drawnCursor.y);
    if (!p) {
      if (this.hovering) {
        this.hovering = false;
        this.target.leave();
      }
      return;
    }
    this.hovering = true;
    this.last = p;
    this.target.hover(p.x, p.y);
    if (this.activity === 'idle') this.set('aim');
  }

  /** every hand let go (act switch, camera off) */
  reset(): void {
    if (this.pressing) this.target.cancel();
    this.pressing = false;
    this.id = -1;
    this.hovering = false;
    this.target.leave();
    this.set('idle');
  }

  destroy(): void {
    this.reset();
    this.off();
  }
}
