/** Playback clock for sampled Pose frames. It owns no project state. */
export class PosePlayback {
  private index = 0;
  private _cycles = 0;
  private startedAt: number | null = null;
  private startedFrame = 0;
  readonly frameCount: number;
  readonly fps: number;
  /** Spin shares its endpoints. Other clips can include a distinct final frame. */
  loop = false;
  private readonly sharedEndpoint: boolean;
  private speed = 1;
  get rate(): number { return this.speed; }
  private get period(): number { return Math.max(1, this.frameCount - (this.sharedEndpoint ? 1 : 0)); }
  constructor(frameCount: number, fps: number, sharedEndpoint = true) {
    if (!Number.isInteger(frameCount) || frameCount < 1 || !Number.isFinite(fps) || fps <= 0) throw new Error("Playback needs frames and a positive frame rate.");
    this.sharedEndpoint = sharedEndpoint;
    this.frameCount = frameCount; this.fps = fps;
  }
  get playing(): boolean { return this.startedAt !== null; }
  /** Keep completed revolutions when Loop is turned off so spinning bearings finish in phase. */
  get cycles(): number { return this._cycles; }
  /** Current frame, advancing against the supplied monotonic time in milliseconds. */
  frame(now: number): number {
    if (this.startedAt !== null) {
      const advanced = Math.floor(Math.max(0, now - this.startedAt) * this.fps * this.speed / 1000);
      if (this.loop && this.frameCount > 1) {
        const period = this.period;
        const total = this.startedFrame + advanced;
        this._cycles = Math.floor(total / period);
        this.index = total % period;
      } else if (this.loop) {
        this._cycles = 0;
        this.index = 0;
      } else {
        this.index = Math.min(this.frameCount - 1, this.startedFrame + advanced);
        if (this.startedFrame + advanced >= this.frameCount) this.startedAt = null;
      }
    }
    return this.index;
  }
  play(now: number): void {
    if (this.playing) return;
    if (this.index === this.frameCount - 1) { this.index = 0; this._cycles = 0; }
    this.startedFrame = this.loop && this.frameCount > 1 ? this._cycles * this.period + this.index : this.index;
    this.startedAt = now;
  }
  /** Change transport settings at the current frame, without applying them to time already played. */
  configure(now: number, loop: boolean, rate: number): void {
    if (!Number.isFinite(rate) || rate <= 0) return;
    this.frame(now);
    this.loop = loop;
    this.speed = rate;
    if (this.playing) {
      this.startedFrame = loop ? this._cycles * this.period + this.index : this.index;
      this.startedAt = now;
    }
  }
  pause(now: number): void { this.frame(now); this.startedAt = null; }
  seek(index: number): number {
    if (!Number.isFinite(index)) return this.index;
    this.index = Math.max(0, Math.min(this.frameCount - 1, Math.round(index)));
    this._cycles = 0;
    this.startedAt = null;
    return this.index;
  }
}
