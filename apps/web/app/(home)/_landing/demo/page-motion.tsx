"use client";

import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

export type PageMotion = {
  /** Page-wide pause: every script, loop and gallery video stops. Nothing on the page sets it today. */
  paused: boolean;
  setPaused(paused: boolean): void;
};

const PageMotionContext = createContext<PageMotion>({ paused: false, setPaused: () => {} });

/** Holds the page-wide pause state for this page view. Rendered by `Shell`; read anywhere with `usePageMotion()`. */
export function PageMotionProvider({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  const value = useMemo(() => ({ paused, setPaused }), [paused]);
  return <PageMotionContext.Provider value={value}>{children}</PageMotionContext.Provider>;
}

/** The page-wide pause state. `useDemo` and `MediaWell` already obey it; CSS loops obey `lp-loop`. */
export function usePageMotion(): PageMotion {
  return useContext(PageMotionContext);
}
