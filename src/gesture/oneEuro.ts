/**
 * One Euro filter (Casiez, Roussel, Vogel 2012): heavy smoothing while the
 * hand is still, almost none while it moves fast. It removes tremor without
 * the rubber-band lag of a fixed low-pass.
 */
export class OneEuro {
  private x = 0;
  private dx = 0;
  private t = -1;

  constructor(
    private minCutoff = 1.2,
    private beta = 0.012,
    private dCutoff = 1.0,
  ) {}

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** smoothed rate of change, units per second (for prediction) */
  get velocity(): number {
    return this.dx;
  }

  reset(): void {
    this.t = -1;
  }

  filter(value: number, tMs: number): number {
    if (this.t < 0) {
      this.t = tMs;
      this.x = value;
      this.dx = 0;
      return value;
    }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000);
    this.t = tMs;
    const rawDx = (value - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}
