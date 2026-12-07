"use client";

import { useSyncExternalStore } from "react";

/**
 * The Transitions panel's tab. A seam marker on the timeline opens the tool on Transition, so the tab is a module
 * store, not panel state: the panel mounts on demand and the lane sets it. Same shape as `text-panel-tab.ts`.
 */
export type TransitionsPanelTab = "transition" | "animation";

let current: TransitionsPanelTab = "transition";
const listeners = new Set<() => void>();

export function showTransitionsPanelTab(tab: TransitionsPanelTab) {
  if (current === tab) return;
  current = tab;
  for (const listener of listeners) listener();
}

/** The tab now, outside React. */
export function currentTransitionsPanelTab(): TransitionsPanelTab {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTransitionsPanelTab(): TransitionsPanelTab {
  // The panel renders only in the browser (the Studio loads it on demand), so both snapshots read the store.
  return useSyncExternalStore(subscribe, currentTransitionsPanelTab, currentTransitionsPanelTab);
}
