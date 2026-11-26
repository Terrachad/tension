import type { GestureFrame } from '../gesture/engine';

/**
 * The guide. The first time a visitor turns the camera on, it walks them
 * through the repertoire one gesture at a time and moves on only when the
 * gesture has actually been performed. Returning visitors get a single line.
 */
type Step = { key: 'hand' | 'turn' | 'two' | 'sweep'; text: string };

const STEPS: Step[] = [
  { key: 'hand', text: 'Raise a hand toward the screen. A white outline will follow it.' },
  { key: 'turn', text: 'Pinch thumb and index, then drag to turn the form. Let go and it keeps spinning.' },
  { key: 'two', text: 'Pinch with both hands and pull them apart to zoom in. Twist them to roll it.' },
  { key: 'sweep', text: 'Sweep an open hand sideways for the next form.' },
];
const DONE = 'That is all of it. Pinch the edge of the drop to pull a piece away; a still palm sets everything back.';
const BRIEF = 'Pinch to turn · both hands to zoom · sweep for the next form';
const KEY = 'tension.coached.v1';

export class Coach {
  private el = document.getElementById('coach')!;
  private text = document.getElementById('coach-text')!;
  private dots = [...this.el.querySelectorAll('li')];
  private step = -1;
  private active = false;
  private paused = false;
  private handSince = -1;
  private hideTimer = 0;

  constructor() {
    document.getElementById('coach-skip')!.addEventListener('click', () => this.finish(true));
  }

  private get learned(): boolean {
    try {
      return localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  }

  begin(): void {
    if (this.learned) {
      this.flash(BRIEF, 6000);
      return;
    }
    this.active = true;
    this.go(0);
  }

  end(): void {
    this.active = false;
    this.step = -1;
    this.hide();
  }

  pause(): void {
    this.paused = true;
    this.el.classList.remove('is-on');
  }

  resume(): void {
    this.paused = false;
    if (this.active) this.el.classList.add('is-on');
  }

  /** a gesture was performed for real (reported by the act) */
  did(kind: 'turn' | 'two' | 'sweep' | 'hold'): void {
    if (!this.active) return;
    const cur = STEPS[this.step];
    if (cur && cur.key === kind) this.next();
  }

  update(frame: GestureFrame): void {
    if (!this.active || STEPS[this.step]?.key !== 'hand') return;
    const seen = frame.source === 'camera' && frame.hands.some((h) => !h.stale);
    if (!seen) {
      this.handSince = -1;
      return;
    }
    if (this.handSince < 0) this.handSince = frame.t;
    if (frame.t - this.handSince > 700) this.next();
  }

  private next(): void {
    if (this.step + 1 >= STEPS.length) this.finish(false);
    else this.go(this.step + 1);
  }

  private go(i: number): void {
    this.step = i;
    this.el.hidden = false;
    this.el.classList.remove('is-done');
    this.dots.forEach((d, k) => {
      d.classList.toggle('is-past', k < i);
      d.classList.toggle('is-now', k === i);
    });
    this.swap(STEPS[i].text);
    if (!this.paused) requestAnimationFrame(() => this.el.classList.add('is-on'));
  }

  private finish(skipped: boolean): void {
    this.active = false;
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* private mode: it will simply teach again next time */
    }
    if (skipped) {
      this.hide();
      return;
    }
    this.dots.forEach((d) => d.classList.add('is-past'));
    this.el.classList.add('is-done');
    this.swap(DONE);
    clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), 6500);
  }

  private flash(msg: string, ms: number): void {
    this.el.hidden = false;
    this.el.classList.add('is-done', 'is-brief');
    this.swap(msg);
    requestAnimationFrame(() => this.el.classList.add('is-on'));
    clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), ms);
  }

  private swap(msg: string): void {
    this.text.classList.remove('is-in');
    window.setTimeout(() => {
      this.text.textContent = msg;
      this.text.classList.add('is-in');
    }, this.text.textContent ? 260 : 0);
  }

  private hide(): void {
    this.el.classList.remove('is-on');
    window.setTimeout(() => {
      if (!this.el.classList.contains('is-on')) {
        this.el.hidden = true;
        this.el.classList.remove('is-brief');
      }
    }, 600);
  }
}
