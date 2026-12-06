/** Playback clock for sampled Pose frames. It owns no project state. */
export class PosePlayback {
  private index = 0;
  private _cycles = 0;
  private startedAt: number | null = null;
  private startedFrame = 0;
  readonly frameCount: number;
  readonly fps: number;
  /** When true (e.g. Spin), wraps cleanly over the unique frames `0..frameCount-2` and counts completed cycles. */
  loop = false;
  constructor(frameCount: number, fps: number) {
    if (!Number.isInteger(frameCount) || frameCount < 1 || !Number.isFinite(fps) || fps <= 0) throw new Error("Playback needs frames and a positive frame rate.");
    this.frameCount = frameCount; this.fps = fps;
  }
  get playing(): boolean { return this.startedAt !== null; }
  /** Completed loop revolutions while `loop` is true; always 0 for non-looping playback. */
  get cycles(): number { return this._cycles; }
  /** Current frame, advancing against the supplied monotonic time in milliseconds. */
  frame(now: number): number {
    if (this.startedAt !== null) {
      const advanced = Math.floor(Math.max(0, now - this.startedAt) * this.fps / 1000);
      if (this.loop && this.frameCount > 1) {
        const period = this.frameCount - 1;
        const total = this.startedFrame + advanced;
        this._cycles = Math.floor(total / period);
        this.index = total % period;
      } else if (this.loop) {
        this._cycles = 0;
        this.index = 0;
      } else {
        this._cycles = 0;
        this.index = Math.min(this.frameCount - 1, this.startedFrame + advanced);
        if (this.startedFrame + advanced >= this.frameCount) this.startedAt = null;
      }
    }
    return this.index;
  }
  play(now: number): void {
    if (this.playing) return;
    if (this.index === this.frameCount - 1) { this.index = 0; this._cycles = 0; }
    this.startedFrame = this.loop && this.frameCount > 1 ? this._cycles * (this.frameCount - 1) + this.index : this.index;
    this.startedAt = now;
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
