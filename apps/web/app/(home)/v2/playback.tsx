"use client";

import {
  createContext,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { MediaClock } from "../_landing/demo/clock";
import { useInView } from "../_landing/demo/hooks";
import { usePageMotion } from "../_landing/demo/page-motion";
import styles from "./reel.module.css";

// MediaWell limits phones to one decoder. Release nearby autoplay slots while a
// visitor's selected export or example is still visible.
type Owner = RefObject<HTMLElement | null> | null;
const Selected = createContext<Owner>(null);
const Select = createContext<Dispatch<SetStateAction<Owner>>>(() => {});

export function PreviewGroup({ children }: { children: ReactNode }) {
  const [owner, setOwner] = useState<Owner>(null);
  return (
    <Select.Provider value={setOwner}>
      <Selected.Provider value={owner}>{children}</Selected.Provider>
    </Select.Provider>
  );
}

export function useAutoplayAvailable() {
  return useContext(Selected) === null;
}

export function usePreviewClock(
  root: RefObject<HTMLElement | null>,
  durationMs: number,
  { loop = false, startMs = 0, autoplay = false, selected = false } = {},
) {
  const [clock] = useState(() => new MediaClock(durationMs, loop, startMs));
  const visible = useInView(root);
  const { paused } = usePageMotion();
  const select = useContext(Select);
  const owner = useContext(Selected);
  const waiting = owner !== null && owner !== root;
  useEffect(() => {
    if (!visible || !selected) return;
    select(root);
    return () => select((current) => (current === root ? null : current));
  }, [root, select, selected, visible]);

  useEffect(() => {
    if (autoplay) clock.play();
    else clock.pause();
  }, [autoplay, clock]);

  useEffect(() => {
    const sync = () => clock.setBlocked(!visible || paused || waiting || document.hidden);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      clock.setBlocked(true);
    };
  }, [clock, visible, paused, waiting]);

  return clock;
}

export function Playhead({ clock, label }: { clock: MediaClock; label: string }) {
  const input = useRef<HTMLInputElement>(null);

  // Keep the thumb in sync without re-rendering the video and caption on each frame.
  useEffect(
    () =>
      clock.subscribe(() => {
        const field = input.current;
        const seconds = Math.round(clock.now() / 100) / 10;
        if (field && field.valueAsNumber !== seconds) field.valueAsNumber = seconds;
      }),
    [clock],
  );

  return (
    <input
      className={styles.scrub}
      aria-label={label}
      ref={input}
      type="range"
      min={0}
      max={clock.durationMs / 1000}
      step={0.1}
      defaultValue={clock.now() / 1000}
      onInput={(event) => {
        const position = event.currentTarget.valueAsNumber;
        clock.pause();
        clock.seek(position * 1000);
      }}
    />
  );
}
