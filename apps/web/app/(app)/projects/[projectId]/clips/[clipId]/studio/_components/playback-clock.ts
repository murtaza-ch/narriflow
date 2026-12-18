"use client";

import { useSyncExternalStore } from "react";
import type { StudioEditingSession } from "./studio-editing-session";

type Listener = () => void;

/** Read-only playback projection for time-based presentation consumers.
 * Commands go through Studio session intents; this interface cannot mutate
 * playback or address an HTML media element. */
export interface PlaybackClock {
  getSnapshot: () => number;
  getServerSnapshot: () => number;
  subscribe: (listener: Listener) => () => void;
}

export function createSessionPlaybackClock(
  session: StudioEditingSession,
): PlaybackClock {
  const initialTime = session.getSnapshot().playback.editedTimeSec;
  return {
    getSnapshot: () => session.getSnapshot().playback.editedTimeSec,
    getServerSnapshot: () => initialTime,
    subscribe: (listener) => {
      let previous = session.getSnapshot().playback.editedTimeSec;
      return session.subscribe(() => {
        const next = session.getSnapshot().playback.editedTimeSec;
        if (next === previous) return;
        previous = next;
        listener();
      });
    },
  };
}

export function usePlaybackTime(clock: PlaybackClock) {
  return useSyncExternalStore(
    clock.subscribe,
    clock.getSnapshot,
    clock.getServerSnapshot,
  );
}

/** The media side of a display tick: run a due deck hand-off, then the active deck's media time (null: none loaded). */
export interface StudioDisplayMedia {
  tick(nowMs: number): number | null;
  /**
   * The media time of the frame on screen: the active deck's last presented frame (`requestVideoFrameCallback`), or
   * its `currentTime` while none has been presented since a load, seek or hand-off (null: none loaded).
   */
  presentedFrameMediaTime(): number | null;
  /** The deck on screen now: after a tick's hand-off, the incoming one. */
  activeVideoElement(): HTMLVideoElement | null;
  /** Monotonic decoded-frame identity for the active deck, when the adapter tracks rVFC/load/seek serials. */
  activeVideoFrameKey?: () => number | undefined;
}

export interface DisplayFrameScheduler {
  request(callback: (nowMs: number) => void): number;
  cancel(id: number): void;
}

/**
 * The edited time at display cadence (decisions.md D18). While playing it advances on every animation frame, between
 * the presented video frames the session clock follows; paused it is the session's playhead. Effect painters read it;
 * the timeline, captions and every `usePlaybackTime` consumer stay on the session's presented-frame clock. What must
 * agree with the frame's content (the footage's scene, layout and crops) reads `presentedTime` on the same tick.
 */
export interface DisplayClock extends PlaybackClock {
  /** True while the clock advances at display cadence; paused it reads the playhead (effects snap to the frame grid). */
  isPlaying: () => boolean;
  /**
   * The edited time of the frame on screen. While playing, the active deck's presented frame (its `currentTime` until
   * one is presented), mapped as the captions' clock maps it, so a layout boundary between two frames switches with
   * the frame that crosses it. Paused it is the playhead, like `getSnapshot`.
   */
  presentedTime: () => number;
  /**
   * The active deck's element. Read inside a subscriber it is the deck of the tick just published, so the footage
   * canvas draws the incoming deck's frame on the same tick as the hand-off.
   */
  activeVideoElement: () => HTMLVideoElement | null;
  /** Monotonic decoded-frame identity for the active deck (dedupes uploads across 60/120 Hz display ticks). */
  activeVideoFrameKey?: () => number | undefined;
}

/** Everything the footage canvas paints from on one notification. */
interface PaintedFrame {
  readonly time: number;
  readonly presentedTime: number;
  readonly element: HTMLVideoElement | null;
  readonly frameKey: number | undefined;
}

function samePaintedFrame(a: PaintedFrame, b: PaintedFrame): boolean {
  return (
    a.time === b.time && a.presentedTime === b.presentedTime && a.element === b.element && a.frameKey === b.frameKey
  );
}

export interface RunningDisplayClock extends DisplayClock {
  /** Starts following the session; the frame loop runs only while it plays. Returns the stop function. */
  start(): () => void;
}

function browserFrameScheduler(): DisplayFrameScheduler {
  return {
    request: (callback) => window.requestAnimationFrame(callback),
    cancel: (id) => window.cancelAnimationFrame(id),
  };
}

/**
 * One `requestAnimationFrame` loop, running only while the session plays. Each frame first ticks the media (so a deck
 * hand-off and the effect's side switch land in the same frame), then notifies subscribers when anything the footage
 * canvas paints from changed: the display time, the presented frame's time, the active deck or its decoded frame.
 */
export function createDisplayClock(
  session: StudioEditingSession,
  media: StudioDisplayMedia,
  frames: DisplayFrameScheduler = browserFrameScheduler(),
): RunningDisplayClock {
  const playback = () => session.getSnapshot().playback;
  const initialTime = playback().editedTimeSec;
  const listeners = new Set<Listener>();
  let started = false;
  let time = initialTime;
  let playing = false;
  let frameId: number | null = null;
  /** What subscribers last painted from; a tick that changes none of it notifies nobody. */
  let notified: PaintedFrame | null = null;

  const presentedTime = () => {
    if (!started || !playing) return playback().editedTimeSec;
    const mediaTimeSec = media.presentedFrameMediaTime();
    return mediaTimeSec === null ? playback().editedTimeSec : session.editedTimeAtMediaTime(mediaTimeSec);
  };

  /** Notifies when the display time, the frame on screen, the active deck or its decoded frame changed (or always). */
  const notify = (always = false) => {
    const painted: PaintedFrame = {
      time,
      presentedTime: presentedTime(),
      element: media.activeVideoElement(),
      frameKey: media.activeVideoFrameKey?.(),
    };
    if (!always && notified && samePaintedFrame(painted, notified)) return;
    notified = painted;
    for (const listener of [...listeners]) listener();
  };

  const onFrame = (nowMs: number) => {
    frameId = null;
    if (!playing) return;
    const mediaTimeSec = media.tick(nowMs);
    // A hand-off inside the tick can end playback (the clip end): the session listener has already settled the time.
    if (!playing) return;
    frameId = frames.request(onFrame);
    time = mediaTimeSec === null ? playback().editedTimeSec : session.editedTimeAtMediaTime(mediaTimeSec);
    notify();
  };

  const follow = () => {
    const current = playback();
    const nowPlaying = current.state === "playing";
    if (nowPlaying !== playing) {
      playing = nowPlaying;
      if (playing) frameId ??= frames.request(onFrame);
      else if (frameId !== null) {
        frames.cancel(frameId);
        frameId = null;
      }
      time = current.editedTimeSec;
      notify(true);
      return;
    }
    // While playing, the next display frame publishes (a seek reaches it through the session's floor); paused, the
    // playhead is the time, and a seek's landed frame or a deck change still repaints.
    if (playing) return;
    time = current.editedTimeSec;
    notify();
  };

  return {
    getSnapshot: () => (started ? time : playback().editedTimeSec),
    getServerSnapshot: () => initialTime,
    isPlaying: () => (started ? playing : playback().state === "playing"),
    presentedTime,
    activeVideoElement: () => media.activeVideoElement(),
    activeVideoFrameKey: () => media.activeVideoFrameKey?.(),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: () => {
      if (started) return () => undefined;
      started = true;
      time = playback().editedTimeSec;
      playing = false;
      notified = null;
      const unsubscribe = session.subscribe(follow);
      follow();
      return () => {
        unsubscribe();
        if (frameId !== null) frames.cancel(frameId);
        frameId = null;
        started = false;
        playing = false;
      };
    },
  };
}
