"use client";

import { useEffect, useLayoutEffect } from "react";

export const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Smooth-scrolls to an element selector or a pixel offset. */
export function scrollToTarget(target: string | number) {
  if (typeof target === "number") {
    window.scrollTo({ top: target, behavior: "smooth" });
    return;
  }
  document.querySelector(target)?.scrollIntoView({ behavior: "smooth" });
}
