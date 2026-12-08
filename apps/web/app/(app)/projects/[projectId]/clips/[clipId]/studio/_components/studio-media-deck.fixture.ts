/**
 * A `<video>` element for the Studio deck tests: it plays forward on `advance`, seeks only when the test settles
 * the seek, fires media events like a browser (no `pause` event on an already paused element), and records the CORS
 * mode each `src` was assigned under.
 */
export class FakeVideoElement extends EventTarget {
  readonly style = { visibility: "" };
  readonly attributes = new Map<string, string>();
  crossOrigin: string | null = null;
  /** The `crossOrigin` value at each `src` assignment. */
  readonly srcCorsModes: (string | null)[] = [];
  private source = "";
  private time = 0;
  /** Every `currentTime` assignment, in order. */
  readonly seeks: number[] = [];
  seeking = false;
  readyState = 0;
  playbackRate = 1;
  muted = false;
  volume = 1;
  paused = true;
  loadCount = 0;
  playCount = 0;
  pauseCount = 0;
  failPlay = false;

  get src(): string {
    return this.source;
  }

  set src(value: string) {
    this.srcCorsModes.push(this.crossOrigin);
    this.source = value;
  }

  get currentTime(): number {
    return this.time;
  }

  set currentTime(value: number) {
    this.seeks.push(value);
    this.time = value;
    this.seeking = true;
    this.readyState = Math.min(this.readyState, 1);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    if (name === "src") this.source = "";
    this.attributes.delete(name);
  }

  load(): void {
    this.loadCount += 1;
    this.readyState = 0;
  }

  play(): Promise<void> {
    this.playCount += 1;
    if (this.failPlay) return Promise.reject(new Error("NotAllowedError"));
    if (this.paused) {
      this.paused = false;
      this.dispatchEvent(new Event("play"));
    }
    return Promise.resolve();
  }

  pause(): void {
    this.pauseCount += 1;
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }

  /** Metadata arrives: the element can seek. */
  loadMetadata(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("loadedmetadata"));
    if (!this.seeking) this.readyState = 4;
  }

  /** The pending seek lands with enough data to play from it. */
  settleSeek(): void {
    if (!this.seeking) return;
    this.seeking = false;
    this.readyState = 4;
    this.dispatchEvent(new Event("seeked"));
    this.dispatchEvent(new Event("canplay"));
  }

  /** Plays forward `seconds` of media time when playing (no seek), then reports `timeupdate` unless told not to. */
  advance(seconds: number, report = true): void {
    if (this.paused) return;
    this.time += seconds;
    if (report) this.dispatchEvent(new Event("timeupdate"));
  }

  fail(): void {
    this.dispatchEvent(new Event("error"));
  }

  get visible(): boolean {
    return this.attributes.get("data-studio-deck") === "active";
  }
}
