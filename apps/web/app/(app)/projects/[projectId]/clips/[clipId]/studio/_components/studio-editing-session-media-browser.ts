import type { StudioDisplayMedia } from "./playback-clock";
import type {
  StudioMediaAdapter,
  StudioMediaArmTarget,
  StudioMediaBinding,
  StudioMediaCommand,
  StudioMediaEvent,
} from "./studio-editing-session";

type VideoFrameCallback = (
  now: DOMHighResTimeStamp,
  metadata: { mediaTime: number },
) => void;

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: VideoFrameCallback) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export type StudioMediaDeckIndex = 0 | 1;

/**
 * The Studio's two `<video>` decks (decisions.md D18). One is active: it is the clock, the audio and the picture. The
 * other is the standby, paused and parked on the first kept frame after the active segment, so a cut is crossed by
 * swapping decks instead of seeking the playing element. Only the active deck's events reach the session.
 */
export interface StudioBrowserMediaAdapter extends StudioMediaAdapter, StudioDisplayMedia {
  attachDeck(index: StudioMediaDeckIndex, element: HTMLVideoElement | null): void;
}

/** `data-studio-deck` on each element: the preview reads which deck is on screen without React state. */
export const STUDIO_DECK_ATTRIBUTE = "data-studio-deck";

/** A standby deck is ready once a seek has settled and it can play from its frame (`HAVE_FUTURE_DATA`). */
const READY_STATE_FUTURE_DATA = 3;
/** Frame and display intervals outside this range are gaps (a stall, a hidden tab), not cadence. */
const MIN_INTERVAL_SEC = 0.004;
const MAX_INTERVAL_SEC = 0.1;
const DEFAULT_DISPLAY_INTERVAL_SEC = 1 / 60;
const DEFAULT_FRAME_DURATION_SEC = 1 / 30;
/** Keeps the clamped display time strictly inside the presented frame's interval. */
const FRAME_INTERVAL_EPSILON_SEC = 1e-6;

type LoadCommand = Extract<StudioMediaCommand, { type: "load" }>;

interface Deck {
  element: VideoWithFrameCallback | null;
  unbind: (() => void) | null;
  /** Metadata has loaded for the current source: the deck can seek. */
  metadata: boolean;
  /** The media second this deck is parked on as the standby, or null. */
  parkedAt: number | null;
  /** The park's seek has settled. */
  seeked: boolean;
  /** The source failed to load on this deck (decoder limit, network): a cut seeks the active deck instead. */
  failed: boolean;
  /** Safari: the deck has had its own gesture-time play, so it may later play with sound. */
  primed: boolean;
  /** Monotonic decoded-frame identity for this deck (incremented on load, metadata, data, seek, rVFC). */
  frameSerial: number;
  /** True once a standby seek that landed on a removed-range frame was nudged forward to the first kept frame. */
  nudgedPastRemoved: boolean;
}

function bindingsEqual(
  left: StudioMediaBinding,
  right: StudioMediaBinding | null,
): boolean {
  return (
    right !== null &&
    left.sessionGeneration === right.sessionGeneration &&
    left.mediaGeneration === right.mediaGeneration
  );
}

function emptyDeck(): Deck {
  return {
    element: null,
    unbind: null,
    metadata: false,
    parkedAt: null,
    seeked: false,
    failed: false,
    primed: false,
    frameSerial: 0,
    nudgedPastRemoved: false,
  };
}

function disposeElement(element: HTMLVideoElement | null): void {
  if (!element) return;
  element.pause();
  element.removeAttribute("src");
  element.load();
}

const intervalOrNull = (seconds: number): number | null =>
  seconds > MIN_INTERVAL_SEC && seconds < MAX_INTERVAL_SEC ? seconds : null;

/**
 * How far the speaker runs behind a media element's clock. A media element reports the time being heard, but the
 * audio up to this far past it has already left for the device: on Bluetooth headphones 150–250 ms, enough to play a
 * short cut word in full after the hand-off. Zero where the browser does not say (Safari), which keeps the hand-off as
 * it was.
 */
export interface StudioOutputLatency {
  /** Inside the play gesture: start measuring. */
  wake(): void;
  /** Playback stopped: release the audio device. */
  sleep(): void;
  /** Leaving the Studio. */
  close(): void;
  seconds(): number;
}

/** Reads the default output device's latency from a Web Audio context the play click starts. */
export function browserOutputLatency(): StudioOutputLatency {
  let context: AudioContext | null = null;
  return {
    wake() {
      if (typeof AudioContext === "undefined") return;
      if (!context || context.state === "closed") {
        try {
          context = new AudioContext();
        } catch {
          return;
        }
      }
      void context.resume().catch(() => undefined);
    },
    sleep() {
      if (context?.state === "running") void context.suspend().catch(() => undefined);
    },
    close() {
      void context?.close().catch(() => undefined);
      context = null;
    },
    seconds() {
      return context?.state === "running" ? context.outputLatency || 0 : 0;
    },
  };
}

class BrowserStudioMediaAdapter implements StudioBrowserMediaAdapter {
  private readonly decks: [Deck, Deck] = [emptyDeck(), emptyDeck()];
  private activeIndex: StudioMediaDeckIndex = 0;
  private listener: ((event: StudioMediaEvent) => void) | null = null;
  private binding: StudioMediaBinding | null = null;
  private latestLoad: LoadCommand | null = null;
  private armed: StudioMediaArmTarget | null = null;
  /** The active deck is paused on its last kept frame until the standby is ready (the only remaining hold). */
  private holding = false;
  /** The active deck's last actual `requestVideoFrameCallback` frame, never a synthetic hand-off anchor. */
  private presentedMediaTime: number | null = null;
  /** Monotonic floor for display time between explicit seek/load boundaries. */
  private lastDisplayMediaTime: number | null = null;
  /** Incremented on play-state/position transitions so stale async play rejections cannot override newer intents. */
  private transitionGeneration = 0;
  /** Globally unique decoded-frame serial across both decks and reloads (Sol 6.1 P4 finding 1). */
  private nextFrameSerial = 0;
  private frameDurationSec = DEFAULT_FRAME_DURATION_SEC;
  private displayIntervalSec = DEFAULT_DISPLAY_INTERVAL_SEC;
  private lastTickNow: number | null = null;

  constructor(private readonly outputLatency: StudioOutputLatency) {}

  subscribe(listener: (event: StudioMediaEvent) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  attachDeck(index: StudioMediaDeckIndex, element: HTMLVideoElement | null): void {
    const deck = this.decks[index];
    if (deck.element === element) return;
    const previous = deck.element;
    deck.unbind?.();
    disposeElement(previous);
    if (index === this.activeIndex) {
      this.holding = false;
      this.presentedMediaTime = null;
      this.lastDisplayMediaTime = null;
      this.transitionGeneration += 1;
    }
    this.decks[index] = { ...emptyDeck(), element: element as VideoWithFrameCallback | null };
    if (!element) return;
    this.showRoles();
    if (this.latestLoad) this.loadDeck(index, this.latestLoad);
  }

  command(command: StudioMediaCommand): void {
    this.applyCommand(command);
    this.syncCutSilence();
  }

  private applyCommand(command: StudioMediaCommand): void {
    if (command.type === "load") {
      this.latestLoad = command;
      this.binding = command.binding;
      this.armed = null;
      this.holding = false;
      this.presentedMediaTime = null;
      this.lastDisplayMediaTime = null;
      this.frameDurationSec = DEFAULT_FRAME_DURATION_SEC;
      this.transitionGeneration += 1;
      this.loadDeck(0, command);
      this.loadDeck(1, command);
      return;
    }
    if (command.type === "unload") {
      this.outputLatency.close();
      this.latestLoad = null;
      this.binding = command.binding;
      this.armed = null;
      this.holding = false;
      this.presentedMediaTime = null;
      this.lastDisplayMediaTime = null;
      this.frameDurationSec = DEFAULT_FRAME_DURATION_SEC;
      this.transitionGeneration += 1;
      for (const deck of this.decks) {
        deck.unbind?.();
        deck.unbind = null;
        deck.metadata = false;
        deck.parkedAt = null;
        deck.seeked = false;
        disposeElement(deck.element);
      }
      return;
    }
    const latestLoad = this.latestLoad;
    if (!latestLoad || !bindingsEqual(command.binding, latestLoad.binding)) return;
    switch (command.type) {
      case "seek":
        this.latestLoad = { ...latestLoad, mediaTimeSec: command.mediaTimeSec };
        break;
      case "play":
        this.latestLoad = { ...latestLoad, playing: true };
        break;
      case "pause":
        this.latestLoad = { ...latestLoad, playing: false };
        break;
      case "set-rate":
        this.latestLoad = { ...latestLoad, rate: command.rate };
        break;
      case "set-audio":
        this.latestLoad = { ...latestLoad, muted: command.muted, volume: command.volume };
        break;
      case "arm":
        break;
    }
    if (!bindingsEqual(command.binding, this.binding)) return;
    const active = this.active().element;
    switch (command.type) {
      case "seek":
        this.holding = false;
        this.presentedMediaTime = null;
        this.lastDisplayMediaTime = null;
        this.transitionGeneration += 1;
        if (!active) return;
        active.currentTime = command.mediaTimeSec;
        if (this.latestLoad?.playing && active.paused && this.active().metadata) this.playActive(command.binding);
        return;
      case "play":
        this.outputLatency.wake();
        this.primeStandby();
        if (!active || this.holding) return;
        this.playActive(command.binding);
        return;
      case "pause":
        this.holding = false;
        this.transitionGeneration += 1;
        this.outputLatency.sleep();
        active?.pause();
        return;
      case "set-rate":
        for (const deck of this.decks) if (deck.element) deck.element.playbackRate = command.rate;
        return;
      case "set-audio":
        for (const deck of this.decks) {
          if (!deck.element) continue;
          deck.element.muted = command.muted;
          deck.element.volume = command.volume;
        }
        return;
      case "arm":
        this.arm(command.target);
        return;
    }
  }

  /**
   * One display tick: hand off if the cut is due, then the active deck's media time for the display clock, held
   * inside the presented frame's interval so the clock never crosses a boundary before the frame that crosses it.
   */
  tick(nowMs: number): number | null {
    if (this.lastTickNow !== null) {
      const interval = intervalOrNull((nowMs - this.lastTickNow) / 1_000);
      if (interval !== null) this.displayIntervalSec = interval;
    }
    this.lastTickNow = nowMs;
    if (!this.latestLoad || !bindingsEqual(this.latestLoad.binding, this.binding)) return null;
    this.checkCut();
    this.syncCutSilence();
    const active = this.active();
    if (!active.element || !active.metadata) return null;
    const currentTime = active.element.currentTime;
    const presented = this.presentedMediaTime;
    const raw =
      presented === null
        ? currentTime
        : Math.min(
            Math.max(currentTime, presented),
            presented + this.frameDurationSec - FRAME_INTERVAL_EPSILON_SEC,
          );
    const display = this.lastDisplayMediaTime === null ? raw : Math.max(raw, this.lastDisplayMediaTime);
    this.lastDisplayMediaTime = display;
    return display;
  }

  presentedFrameMediaTime(): number | null {
    if (!this.latestLoad || !bindingsEqual(this.latestLoad.binding, this.binding)) return null;
    const active = this.active();
    if (!active.element || !active.metadata) return null;
    return this.presentedMediaTime ?? active.element.currentTime;
  }

  activeVideoElement(): HTMLVideoElement | null {
    return this.active().element;
  }

  activeVideoFrameKey(): number | undefined {
    const deck = this.active();
    if (!deck.element) return undefined;
    // Before the active deck delivers its first rVFC after a load, seek or hand-off while playing, fall back to
    // `video.currentTime` so the WebGL canvas uploads every advancing decoded frame instead of holding the parked frame.
    if (this.presentedMediaTime === null && !deck.element.paused) return undefined;
    return deck.frameSerial;
  }

  private bumpFrameSerial(deck: Deck): void {
    this.nextFrameSerial += 1;
    deck.frameSerial = this.nextFrameSerial;
  }

  private active(): Deck {
    return this.decks[this.activeIndex];
  }

  private standby(): Deck {
    return this.decks[this.activeIndex === 0 ? 1 : 0];
  }

  private emit(event: StudioMediaEvent): void {
    if (bindingsEqual(event.binding, this.binding)) this.listener?.(event);
  }

  /** Marks which deck is active without hiding the standby (hiding throttles Chromium's video compositor on swap). */
  private showRoles(): void {
    this.decks.forEach((deck, index) => {
      const element = deck.element;
      if (!element) return;
      const active = index === this.activeIndex;
      element.setAttribute(STUDIO_DECK_ATTRIBUTE, active ? "active" : "standby");
    });
  }

  private playActive(binding: StudioMediaBinding): void {
    const element = this.active().element;
    if (!element) return;
    void element.play().catch(() => {
      if (this.active().element === element && bindingsEqual(binding, this.binding)) {
        this.emit({ type: "paused", binding });
      }
    });
  }

  /**
   * Safari lets an element play with sound only after its own play inside a user gesture. The `play` command arrives
   * inside the click, so the standby plays and pauses there once, muted, and its audio settings are restored.
   */
  private primeStandby(): void {
    const deck = this.standby();
    const element = deck.element;
    if (!element || deck.primed || !this.latestLoad) return;
    deck.primed = true;
    const { muted, volume } = element;
    element.muted = true;
    const played = element.play();
    element.pause();
    element.muted = muted;
    element.volume = volume;
    void played?.catch(() => undefined);
  }

  private arm(target: StudioMediaArmTarget | null): void {
    const same =
      target !== null &&
      this.armed !== null &&
      target.cutAtMediaTimeSec === this.armed.cutAtMediaTimeSec &&
      target.resumeAtMediaTimeSec === this.armed.resumeAtMediaTimeSec;
    this.armed = target;
    if (!same) this.park(this.standby());
    if (this.holding) this.resolveHold();
  }

  /** Parks a standby deck on the armed resume frame: paused, seeked, ready to show. */
  private park(deck: Deck): void {
    const element = deck.element;
    const target = this.armed;
    if (!target) {
      deck.parkedAt = null;
      deck.seeked = false;
      deck.nudgedPastRemoved = false;
      return;
    }
    // Without metadata the deck cannot seek yet; its `loadedmetadata` parks it on the target armed by then.
    if (!element || deck.failed || !deck.metadata) return;
    if (deck.parkedAt === target.resumeAtMediaTimeSec) return;
    deck.parkedAt = target.resumeAtMediaTimeSec;
    deck.seeked = false;
    deck.nudgedPastRemoved = false;
    if (!element.paused) element.pause();
    element.currentTime = target.resumeAtMediaTimeSec;
  }

  private standbyReady(): boolean {
    const deck = this.standby();
    const element = deck.element;
    return (
      element !== null &&
      !deck.failed &&
      deck.metadata &&
      deck.seeked &&
      this.armed !== null &&
      deck.parkedAt === this.armed.resumeAtMediaTimeSec &&
      element.readyState >= READY_STATE_FUTURE_DATA
    );
  }

  private standbyUnavailable(): boolean {
    const deck = this.standby();
    return deck.element === null || deck.failed;
  }

  /** Lead before the cut at which the hand-off runs: one display interval of media time. */
  private cutLeadSec(): number {
    return this.displayIntervalSec * (this.latestLoad?.rate ?? 1);
  }

  /**
   * Silences the active deck from the moment the audio already on its way to the speaker reaches the armed cut, so
   * no removed sound is heard while the picture still cuts on its frame. Every other moment plays the session's audio.
   */
  private syncCutSilence(): void {
    const load = this.latestLoad;
    const element = this.active().element;
    if (!load || !element) return;
    const target = this.armed;
    const leadSec = this.outputLatency.seconds() * load.rate;
    const silent =
      target !== null &&
      leadSec > 0 &&
      element.currentTime >= target.cutAtMediaTimeSec - leadSec - this.cutLeadSec() &&
      element.currentTime <= target.cutAtMediaTimeSec;
    const muted = load.muted || silent;
    if (element.muted !== muted) element.muted = muted;
  }

  /** Runs the hand-off when the active deck reaches the armed cut (on every display tick and media time update). */
  private checkCut(): void {
    const target = this.armed;
    const active = this.active().element;
    if (!target || this.holding || !active || active.paused || !this.latestLoad?.playing) return;
    if (active.currentTime < target.cutAtMediaTimeSec - this.cutLeadSec()) return;
    if (this.standbyUnavailable()) {
      this.degrade();
      return;
    }
    if (this.standbyReady()) {
      this.handOff();
      return;
    }
    // The standby is still seeking: hold on the last kept frame and hand off when it settles.
    this.holding = true;
    active.pause();
  }

  private resolveHold(): void {
    if (!this.holding) return;
    const active = this.active().element;
    const target = this.armed;
    if (!active || !target || active.currentTime < target.cutAtMediaTimeSec - this.cutLeadSec()) {
      // The cut moved away (an edit) or vanished: resume the active deck where it stands.
      this.holding = false;
      if (active && this.latestLoad?.playing && this.binding) this.playActive(this.binding);
      return;
    }
    if (this.standbyUnavailable()) this.degrade();
    else if (this.standbyReady()) this.handOff();
  }

  /**
   * Swaps roles in this tick: the parked frame is shown at once (a paused deck takes 20–60 ms from `play()` to its
   * first presented frame, P0 §3), then the standby plays, the old deck pauses and the session hears `handoff`.
   */
  private handOff(): void {
    const target = this.armed;
    const binding = this.binding;
    const latestLoad = this.latestLoad;
    if (!target || !binding || !latestLoad) return;
    const generation = ++this.transitionGeneration;
    const outgoingIndex = this.activeIndex;
    const outgoing = this.active();
    this.activeIndex = outgoingIndex === 0 ? 1 : 0;
    const incoming = this.active();
    this.armed = null;
    this.holding = false;
    this.presentedMediaTime = null;
    this.lastDisplayMediaTime = target.resumeAtMediaTimeSec;
    outgoing.parkedAt = null;
    outgoing.seeked = false;
    outgoing.nudgedPastRemoved = false;
    incoming.parkedAt = null;
    incoming.seeked = false;
    incoming.nudgedPastRemoved = false;
    this.showRoles();
    const element = incoming.element;
    if (element) {
      element.playbackRate = latestLoad.rate;
      element.muted = latestLoad.muted;
      element.volume = latestLoad.volume;
      void element.play().catch(() => {
        if (
          this.transitionGeneration !== generation ||
          this.active() !== incoming ||
          incoming.element !== element ||
          !bindingsEqual(binding, this.binding) ||
          !this.latestLoad?.playing
        ) {
          return;
        }
        incoming.failed = true;
        const fallback = outgoing.element;
        if (fallback && !outgoing.failed && outgoing.metadata) {
          this.activeIndex = outgoingIndex;
          outgoing.parkedAt = null;
          outgoing.seeked = false;
          this.presentedMediaTime = null;
          this.lastDisplayMediaTime = target.resumeAtMediaTimeSec;
          this.showRoles();
          fallback.playbackRate = this.latestLoad.rate;
          fallback.muted = this.latestLoad.muted;
          fallback.volume = this.latestLoad.volume;
          fallback.currentTime = target.resumeAtMediaTimeSec;
          this.playActive(binding);
          return;
        }
        this.emit({ type: "paused", binding });
      });
    }
    outgoing.element?.pause();
    this.emit({ type: "handoff", binding, mediaTimeSec: target.resumeAtMediaTimeSec });
  }

  /** The standby could not load: cross the cut by seeking the active deck in place (typed resource degradation). */
  private degrade(): void {
    const target = this.armed;
    const binding = this.binding;
    const active = this.active().element;
    if (!target || !binding || !active) return;
    this.transitionGeneration += 1;
    this.armed = null;
    this.holding = false;
    this.presentedMediaTime = null;
    this.lastDisplayMediaTime = target.resumeAtMediaTimeSec;
    active.currentTime = target.resumeAtMediaTimeSec;
    this.syncCutSilence();
    if (this.latestLoad?.playing && active.paused) this.playActive(binding);
    this.emit({ type: "handoff", binding, mediaTimeSec: target.resumeAtMediaTimeSec });
  }

  private loadDeck(index: StudioMediaDeckIndex, command: LoadCommand): void {
    const deck = this.decks[index];
    const element = deck.element;
    deck.unbind?.();
    deck.unbind = null;
    deck.metadata = false;
    deck.parkedAt = null;
    deck.seeked = false;
    deck.failed = false;
    deck.nudgedPastRemoved = false;
    this.bumpFrameSerial(deck);
    if (!element) return;
    const binding = command.binding;
    const isActive = () => this.decks[this.activeIndex] === deck;
    const current = () => bindingsEqual(binding, this.binding) && deck.element === element;
    const onLoadedMetadata = () => {
      const desired = this.latestLoad;
      if (!desired || !bindingsEqual(binding, desired.binding) || !current()) return;
      deck.metadata = true;
      this.bumpFrameSerial(deck);
      element.playbackRate = desired.rate;
      element.muted = desired.muted;
      element.volume = desired.volume;
      if (!isActive()) {
        if (!element.paused) element.pause();
        this.park(deck);
        return;
      }
      element.currentTime = desired.mediaTimeSec;
      if (desired.playing && !this.holding) this.playActive(binding);
      else if (!element.paused) element.pause();
    };
    const onLoadedData = () => {
      if (current()) this.bumpFrameSerial(deck);
    };
    const onPlay = () => {
      if (current() && isActive()) this.emit({ type: "played", binding });
    };
    const onPause = () => {
      if (!current() || !isActive() || this.holding) return;
      // A playing source swap pauses the element while it loads; the session keeps playing through it.
      if (!deck.metadata && this.latestLoad?.playing && bindingsEqual(binding, this.latestLoad.binding)) return;
      this.emit({ type: "paused", binding });
    };
    const onEnded = () => {
      if (current() && isActive()) this.emit({ type: "ended", binding });
    };
    const onSeeked = () => {
      if (!current()) return;
      this.bumpFrameSerial(deck);
      if (isActive()) {
        this.emit({ type: "seeked", binding, mediaTimeSec: element.currentTime });
        return;
      }
      if (deck.parkedAt !== null && !element.seeking) deck.seeked = true;
      this.resolveHold();
    };
    const onCanPlay = () => {
      if (current() && !isActive()) this.resolveHold();
    };
    const onTimeUpdate = () => {
      if (!current() || !isActive()) return;
      if (!element.requestVideoFrameCallback) {
        this.bumpFrameSerial(deck);
        this.emit({ type: "time", binding, mediaTimeSec: element.currentTime });
      }
      // The display clock's frames stop in a hidden tab; media time updates still reach the cut.
      this.checkCut();
      this.syncCutSilence();
    };
    const onError = () => {
      if (!current()) return;
      deck.failed = true;
      if (!isActive()) this.resolveHold();
    };
    element.addEventListener("loadedmetadata", onLoadedMetadata);
    element.addEventListener("loadeddata", onLoadedData);
    element.addEventListener("play", onPlay);
    element.addEventListener("pause", onPause);
    element.addEventListener("ended", onEnded);
    element.addEventListener("seeked", onSeeked);
    element.addEventListener("canplay", onCanPlay);
    element.addEventListener("timeupdate", onTimeUpdate);
    element.addEventListener("error", onError);
    let frameCallbackId = 0;
    if (element.requestVideoFrameCallback) {
      const onFrame: VideoFrameCallback = (_now, metadata) => {
        if (!current()) return;
        this.bumpFrameSerial(deck);
        if (isActive()) {
          const previous = this.presentedMediaTime;
          const interval = previous === null ? null : intervalOrNull(metadata.mediaTime - previous);
          if (interval !== null) this.frameDurationSec = interval;
          this.presentedMediaTime = metadata.mediaTime;
          this.emit({ type: "time", binding, mediaTimeSec: metadata.mediaTime });
        } else if (deck.parkedAt !== null && !deck.nudgedPastRemoved && metadata.mediaTime < deck.parkedAt - 0.001) {
          // Seeking to a cut between frames can land on the preceding removed-range frame: step forward one frame
          // so the parked standby holds the first kept frame before hand-off.
          deck.nudgedPastRemoved = true;
          deck.seeked = false;
          element.currentTime = Math.max(deck.parkedAt + 0.001, metadata.mediaTime + this.frameDurationSec + 0.002);
        }
        frameCallbackId = element.requestVideoFrameCallback!(onFrame);
      };
      frameCallbackId = element.requestVideoFrameCallback(onFrame);
    }
    deck.unbind = () => {
      if (frameCallbackId !== 0) element.cancelVideoFrameCallback?.(frameCallbackId);
      element.removeEventListener("loadedmetadata", onLoadedMetadata);
      element.removeEventListener("loadeddata", onLoadedData);
      element.removeEventListener("play", onPlay);
      element.removeEventListener("pause", onPause);
      element.removeEventListener("ended", onEnded);
      element.removeEventListener("seeked", onSeeked);
      element.removeEventListener("canplay", onCanPlay);
      element.removeEventListener("timeupdate", onTimeUpdate);
      element.removeEventListener("error", onError);
    };
    // Every Studio element on a signed playback URL starts in anonymous CORS mode before its first `src`, so Chrome
    // never caches a non-CORS response the WebGL footage canvas would later be refused (decisions.md D21).
    element.crossOrigin = "anonymous";
    this.showRoles();
    element.src = command.url;
    element.playbackRate = command.rate;
    element.muted = command.muted;
    element.volume = command.volume;
    element.load();
  }
}

export function createBrowserStudioMediaAdapter(
  outputLatency: StudioOutputLatency = browserOutputLatency(),
): StudioBrowserMediaAdapter {
  return new BrowserStudioMediaAdapter(outputLatency);
}
