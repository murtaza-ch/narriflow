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
 * the timeline, captions and every `usePlaybackTime` consumer stay on the session's presented-frame clock.
 */
export interface DisplayClock extends PlaybackClock {
  /** True while the clock advances at display cadence; paused it reads the playhead (effects snap to the frame grid). */
  isPlaying: () => boolean;
  /**
   * The active deck's element. Read inside a subscriber it is the deck of the tick just published, so the footage
   * canvas draws the incoming deck's frame on the same tick as the hand-off.
   */
  activeVideoElement: () => HTMLVideoElement | null;
  /** Monotonic decoded-frame identity for the active deck (dedupes uploads across 60/120 Hz display ticks). */
  activeVideoFrameKey?: () => number | undefined;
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
 * hand-off and the effect's side switch land in the same frame), then notifies subscribers with the edited time of
 * the active deck's media time.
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

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const onFrame = (nowMs: number) => {
    frameId = null;
    if (!playing) return;
    const mediaTimeSec = media.tick(nowMs);
    // A hand-off inside the tick can end playback (the clip end): the session listener has already settled the time.
    if (!playing) return;
    frameId = frames.request(onFrame);
    const next = mediaTimeSec === null ? playback().editedTimeSec : session.editedTimeAtMediaTime(mediaTimeSec);
    if (next === time) return;
    time = next;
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
      notify();
      return;
    }
    // While playing, a seek reaches the next frame through the session's floor; paused, the playhead is the time.
    if (!playing && current.editedTimeSec !== time) {
      time = current.editedTimeSec;
      notify();
    }
  };

  return {
    getSnapshot: () => (started ? time : playback().editedTimeSec),
    getServerSnapshot: () => initialTime,
    isPlaying: () => (started ? playing : playback().state === "playing"),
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
