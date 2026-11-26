import type { GestureEngine, GestureFrame } from '../gesture/engine';
import { isHandheld } from '../gesture/space';
import { REPO_URL } from '../siteConfig';

/**
 * Act III: the operating system's own pointer, by hand. A browser cannot move
 * the system cursor, so a small companion process (companion/tension_desk.py)
 * listens on localhost and performs what this act sends.
 *
 *   point / open hand  → move the pointer
 *   pinch              → press; release to let go (so drag works)
 *   fist, then lift    → scroll
 *   sweep              → switch virtual desktop
 *   still palm, 1 s    → disarm, always
 */
const PORT = 47321;
/** quick looks for the companion when the act opens; then it waits for a reason to look again */
const QUICK_TRIES = 3;

type Msg =
  | { t: 'hello'; v: 1 }
  | { t: 'move'; x: number; y: number }
  | { t: 'down' | 'up' }
  | { t: 'scroll'; dy: number }
  | { t: 'key'; combo: string };

export class DeskAct {
  private ws: WebSocket | null = null;
  private ready = false;
  armed = false;
  private hasCamera = false;
  private active = false;
  private down = false;
  private tries = 0;
  private retryTimer = 0;
  private looking = false;
  private lastMove = { x: -1, y: -1 };
  private scrollAcc = 0;
  private lamp = document.getElementById('desk-lamp')!;
  private status = document.getElementById('desk-status')!;
  private arm = document.getElementById('desk-arm') as HTMLButtonElement;
  private again = document.getElementById('desk-retry') as HTMLButtonElement;

  constructor(engine: GestureEngine) {
    this.arm.addEventListener('click', () => this.setArmed(!this.armed));
    this.again.addEventListener('click', () => this.lookAgain());
    // the visitor went to a terminal to start the companion, and came back
    addEventListener('focus', () => this.lookAgain());
    // the command to run, as this page needs it: a page served from anywhere
    // but this computer must be named, or the companion turns it away
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    const cmd = document.getElementById('desk-cmd');
    if (cmd) cmd.textContent = `python tension_desk.py${local ? '' : ` --origin ${location.origin}`}`;
    const get = document.getElementById('desk-get') as HTMLAnchorElement | null;
    if (get && REPO_URL) {
      get.href = `${REPO_URL}/tree/main/companion`;
      get.hidden = false;
    }
    engine.on((e) => {
      if (!this.armed || engine.frame.source !== 'camera') return;
      if (e.type === 'pinchstart' && !this.down) {
        this.down = true;
        this.send({ t: 'down' });
      }
      if (e.type === 'pinchend' && this.down) {
        this.down = false;
        this.send({ t: 'up' });
      }
      if (e.type === 'swipe') this.send({ t: 'key', combo: e.dir > 0 ? 'ctrl+win+left' : 'ctrl+win+right' });
      if (e.type === 'hold') this.setArmed(false);
    });
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.armed) this.setArmed(false);
    });
  }

  setActive(on: boolean, hasCamera: boolean): void {
    this.active = on;
    this.cameraChanged(hasCamera);
    if (!on) clearTimeout(this.retryTimer);
    // a phone or tablet has no system pointer to hand over: never look
    else if (!isHandheld()) this.lookAgain();
  }

  /** a fresh round of quick looks (act opened, window focused, "Check again") */
  private lookAgain(): void {
    if (!this.active || this.ready || isHandheld()) return;
    clearTimeout(this.retryTimer);
    this.tries = 0;
    this.connect();
  }

  /** the camera came or went: arming follows it (no camera, no pointer) */
  cameraChanged(hasCamera: boolean): void {
    this.hasCamera = hasCamera;
    if (!hasCamera && this.armed) this.setArmed(false);
    this.paint();
  }

  private connect(): void {
    if (this.ws && this.ws.readyState <= 1) return;
    this.tries++;
    this.looking = true;
    this.paint();
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1 } satisfies Msg));
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.t === 'ready') {
          this.ready = true;
          this.looking = false;
          this.tries = 0;
          this.paint();
        }
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      this.ready = false;
      if (this.armed) this.setArmed(false);
      // a few quick looks while the act is open; after that, each failed
      // look is an error in the console, so wait for a reason to look again
      this.looking = this.active && this.tries < QUICK_TRIES;
      if (this.looking) this.retryTimer = window.setTimeout(() => this.connect(), 700 * this.tries);
      this.paint();
    };
    ws.onerror = () => ws.close();
  }

  private setArmed(on: boolean): void {
    if (on && (!this.ready || !this.hasCamera)) return;
    this.armed = on;
    if (!on && this.down) {
      this.down = false;
      this.send({ t: 'up' });
    }
    this.paint();
  }

  private paint(): void {
    this.lamp.classList.toggle('is-ready', this.ready && !this.armed);
    this.lamp.classList.toggle('is-armed', this.armed);
    this.again.hidden = this.ready || this.looking;
    this.status.textContent = !this.ready
      ? this.looking
        ? 'Looking for the companion on this computer…'
        : 'Companion not found. Start it on this computer:'
      : this.armed
        ? 'Armed. Your hand is the pointer. Esc or a still palm disarms.'
        : !this.hasCamera
          ? 'Companion connected. Turn the camera on to arm it.'
          : 'Companion connected. Ready when you are.';
    this.arm.disabled = !this.ready || !this.hasCamera;
    this.arm.textContent = this.armed ? 'Disarm' : 'Arm the desktop';
  }

  private send(m: Msg): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  update(frame: GestureFrame, dt: number): void {
    if (!this.armed) return;
    // only a real hand drives the real pointer
    const h = frame.source === 'camera' ? frame.hands.find((x) => !x.stale) : undefined;
    if (!h) return;
    if (h.pose === 'fist') {
      this.scrollAcc += -h.vel.y * dt * 1400;
      const step = Math.trunc(this.scrollAcc / 40) * 40;
      if (step) {
        this.send({ t: 'scroll', dy: step });
        this.scrollAcc -= step;
      }
      return;
    }
    this.scrollAcc = 0;
    const x = Math.round(h.cursor.x * 10000) / 10000;
    const y = Math.round(h.cursor.y * 10000) / 10000;
    if (x !== this.lastMove.x || y !== this.lastMove.y) {
      this.lastMove = { x, y };
      this.send({ t: 'move', x, y });
    }
  }
}
