import type { GestureFrame, TrackedHand } from '../gesture/engine';

/** a hand's cursor, and what was last written to it (writes only on change) */
interface Cursor {
  root: HTMLElement;
  arc: SVGCircleElement;
  seen: number;
  hitX: number;
  hitY: number;
  target: Element | null;
  transform: string;
  opacity: string;
  dash: string;
}

/**
 * Makes the interface itself playable by hand. Each tracked hand gets a ring
 * cursor; anything marked [data-dwell] lights up when aimed at and is pressed
 * by a pinch. The conductor asks `claim()` at every pinch: if the hand was
 * aiming at the interface (or Act II's page), the pinch belongs here and never
 * also turns the specimen behind it.
 */
export class AirPointer {
  private layer: HTMLElement;
  private els = new Map<number, Cursor>();
  private aimed = new Map<number, Element | null>();
  private hands = new Map<number, TrackedHand>();
  /** extra claimants, e.g. the page inside Act II's frame */
  claimExtra: ((hand: TrackedHand) => boolean) | null = null;
  /** should the hold arc be drawn? (only when holding would do something) */
  holdMeans: () => boolean = () => false;
  enabled = true;

  constructor() {
    this.layer = document.getElementById('cursors')!;
  }

  claim = (id: number): boolean => {
    if (!this.enabled) return false;
    const el = this.aimed.get(id);
    const hand = this.hands.get(id);
    if (el) {
      (el as HTMLElement).click();
      const r = this.root(id).root;
      r.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 380, easing: 'cubic-bezier(.22,1,.36,1)' });
      return true;
    }
    return !!hand && !!this.claimExtra?.(hand);
  };

  private root(id: number): Cursor {
    let r = this.els.get(id);
    if (!r) {
      const root = document.createElement('div');
      root.className = 'hc';
      root.innerHTML =
        '<div class="hc__ring"></div><div class="hc__core"></div>' +
        '<svg viewBox="0 0 46 46"><circle cx="23" cy="23" r="21" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>';
      this.layer.appendChild(root);
      r = { root, arc: root.querySelector('circle')!, seen: 0, hitX: NaN, hitY: NaN, target: null, transform: '', opacity: '', dash: '' };
      this.els.set(id, r);
    }
    return r;
  }

  private stamp = 0;

  /**
   * Runs every frame, so it reads the layout first (hit tests, and only for
   * a cursor that moved) and writes styles after, and only what changed:
   * interleaving the two would force a fresh layout for every hand, every
   * frame.
   */
  update(frame: GestureFrame): void {
    const stamp = ++this.stamp;
    const visual = frame.source === 'camera';
    const showHold = this.holdMeans();

    // reads: where each hand aims (a held pinch keeps its target)
    for (const h of frame.hands) {
      const r = this.root(h.id);
      r.seen = stamp;
      this.hands.set(h.id, h);
      // the drawn cursor moves on every display frame, between camera frames too
      const x = h.drawnCursor.x * innerWidth;
      const y = h.drawnCursor.y * innerHeight;
      if (this.enabled && visual && !h.pinching) {
        // (written so a cursor never tested yet, at NaN, always tests)
        if (!(Math.abs(x - r.hitX) < 1 && Math.abs(y - r.hitY) < 1)) {
          r.hitX = x;
          r.hitY = y;
          r.target = document.elementFromPoint(x, y)?.closest('[data-dwell]') ?? null;
        }
      } else if (!h.pinching) {
        r.target = null;
        r.hitX = NaN;
      }
    }

    // writes
    for (const h of frame.hands) {
      const r = this.els.get(h.id)!;
      const transform = `translate3d(${h.drawnCursor.x * innerWidth}px, ${h.drawnCursor.y * innerHeight}px, 0)`;
      if (transform !== r.transform) r.root.style.transform = r.transform = transform;
      const opacity = !visual ? '0' : h.stale ? '0.3' : '1';
      if (opacity !== r.opacity) r.root.style.opacity = r.opacity = opacity;
      const dash = String(1 - (showHold ? h.hold : 0));
      if (dash !== r.dash) r.arc.style.strokeDashoffset = r.dash = dash;
      r.root.classList.toggle('is-pinch', h.pinching);
      const target = h.pinching ? (this.aimed.get(h.id) ?? null) : r.target;
      const prev = this.aimed.get(h.id);
      if (prev !== target) {
        prev?.classList.remove('is-aimed');
        target?.classList.add('is-aimed');
        this.aimed.set(h.id, target);
      }
      r.root.classList.toggle('is-aiming', !!target && !h.pinching);
    }

    for (const [id, r] of this.els) {
      if (r.seen === stamp) continue;
      this.aimed.get(id)?.classList.remove('is-aimed');
      r.root.remove();
      this.els.delete(id);
      this.aimed.delete(id);
      this.hands.delete(id);
    }
  }
}
