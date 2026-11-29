"use client";

import { useSyncExternalStore } from "react";

/**
 * The Graphics panel's view: the template library, or the selected graphic's settings. Selecting a
 * graphic (from the panel, the canvas or the timeline) shows its settings; the back arrow shows the
 * library and keeps the selection. A module store, not panel state: the panel mounts on demand, and
 * the shell and the tool sidebar's header read and set it.
 */
export type GraphicsPanelView = "library" | "settings";

let current: GraphicsPanelView = "library";
const listeners = new Set<() => void>();

export function showGraphicsPanelView(view: GraphicsPanelView) {
  if (current === view) return;
  current = view;
  for (const listener of listeners) listener();
}

/** The view now, outside React. */
export function currentGraphicsPanelView(): GraphicsPanelView {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useGraphicsPanelView(): GraphicsPanelView {
  // The panel and the sidebar header render only in the browser (the Studio loads on demand), so both snapshots read the store.
  return useSyncExternalStore(subscribe, currentGraphicsPanelView, currentGraphicsPanelView);
}
