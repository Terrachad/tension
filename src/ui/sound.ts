/**
 * The house sound, synthesised (no files): a low room tone under the stage,
 * a soft tick when fingers close, an airy sweep as a piece burns away, a
 * glassy shimmer as the next one gathers, a falling two-note chime on reset.
 * Off until the visitor turns it on; the choice is remembered.
 */
const KEY = 'tension.sound';

class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private room: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private last = new Map<string, number>();
  on = false;
  /** the ghost performer plays in silence */
  muted = false;

  constructor() {
    try {
      this.on = localStorage.getItem(KEY) === '1';
    } catch {
      /* private mode */
    }
  }

  /** must run inside a user gesture the first time (browser autoplay rules) */
  wake(): void {
    if (!this.on) return;
    if (!this.ctx) this.build();
    void this.ctx?.resume();
  }

  toggle(): boolean {
    this.on = !this.on;
    try {
      localStorage.setItem(KEY, this.on ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (this.on) this.wake();
    if (this.master && this.ctx) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setTargetAtTime(this.on ? 0.9 : 0, this.ctx.currentTime, 0.25);
    }
    return this.on;
  }

  private build(): void {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0;
    master.gain.setTargetAtTime(0.9, ctx.currentTime, 0.4);
    // a gentle limiter keeps stacked sounds from ever clipping
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 6;
    master.connect(comp).connect(ctx.destination);
    this.master = master;

    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // room tone: two detuned low sines through a dark filter, breathing slowly
    const room = ctx.createGain();
    room.gain.value = 0.018;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    room.connect(lp).connect(master);
    for (const [f, g] of [[55, 1], [82.6, 0.6], [110.3, 0.25]] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(room);
      o.start();
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.008;
    lfo.connect(lfoGain).connect(room.gain);
    lfo.start();
    this.room = room;
  }

  private ready(name: string, gapMs: number): AudioContext | null {
    if (!this.on || this.muted || !this.ctx || !this.master || this.ctx.state !== 'running') return null;
    const now = performance.now();
    if (now - (this.last.get(name) ?? 0) < gapMs) return null;
    this.last.set(name, now);
    return this.ctx;
  }

  private tone(freq: number, at: number, dur: number, gain: number, type: OscillatorType = 'sine'): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain, at + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(this.master!);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  private hiss(at: number, dur: number, gain: number, from: number, to: number, q = 1.4): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    bp.frequency.setValueAtTime(from, at);
    bp.frequency.exponentialRampToValueAtTime(to, at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain, at + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(bp).connect(g).connect(this.master!);
    src.start(at);
    src.stop(at + dur + 0.05);
  }

  /** fingers close on something */
  grab(): void {
    const ctx = this.ready('grab', 60);
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone(1320, t, 0.09, 0.05);
    this.tone(2640, t, 0.04, 0.015);
    this.hiss(t, 0.035, 0.03, 4000, 3000, 2);
  }

  /** fingers let go */
  release(): void {
    const ctx = this.ready('release', 60);
    if (!ctx) return;
    this.tone(880, ctx.currentTime, 0.12, 0.03);
  }

  /** a press on the interface */
  click(): void {
    const ctx = this.ready('click', 50);
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone(1760, t, 0.05, 0.035, 'triangle');
  }

  /** a piece burns away */
  vanish(): void {
    const ctx = this.ready('vanish', 400);
    if (!ctx) return;
    this.hiss(ctx.currentTime, 0.95, 0.07, 500, 4200, 0.9);
  }

  /** the next piece gathers out of the dust */
  appear(): void {
    const ctx = this.ready('appear', 400);
    if (!ctx) return;
    const t = ctx.currentTime;
    // a soft major-ninth arpeggio, glassy
    [1046.5, 1318.5, 1568, 2349.3].forEach((f, i) => this.tone(f, t + i * 0.07, 1.4 - i * 0.2, 0.022 - i * 0.003));
    this.hiss(t, 0.6, 0.02, 6000, 9000, 3);
  }

  /** set back to rest */
  reset(): void {
    const ctx = this.ready('reset', 500);
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone(784, t, 0.5, 0.035);
    this.tone(523.25, t + 0.12, 0.7, 0.035);
  }

  /** the room tone dips while the web act shows someone else's page */
  quiet(q: boolean): void {
    if (!this.room || !this.ctx) return;
    this.room.gain.setTargetAtTime(q ? 0.005 : 0.018, this.ctx.currentTime, 0.6);
  }
}

export const sound = new Sound();
