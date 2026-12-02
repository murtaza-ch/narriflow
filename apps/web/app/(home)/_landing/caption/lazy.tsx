"use client";

import { type ComponentType, useEffect, useState } from "react";
import type { ProductCaptionLazyProps, ProductCaptionProps } from "./types";

export type { CaptionClock, CaptionWord, ProductCaptionLazyProps, ProductCaptionProps } from "./types";

let loaded: ComponentType<ProductCaptionProps> | null = null;
let loading: Promise<ComponentType<ProductCaptionProps>> | null = null;

/** Starts loading the painter's code (idempotent). `ProductCaptionLazy` calls it after first paint. */
export function preloadProductCaption(): Promise<ComponentType<ProductCaptionProps>> {
  loading ??= import("./product-caption").then((module) => {
    loaded = module.ProductCaption;
    return loaded;
  });
  return loading;
}

/** After the first paint, once the browser is idle (at most 1.2 s later). */
function afterFirstPaint(run: () => void): () => void {
  let idle = 0;
  let timer = 0;
  const frame = requestAnimationFrame(() => {
    if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(run, { timeout: 1200 });
    else timer = window.setTimeout(run, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    if (idle) window.cancelIdleCallback(idle);
    if (timer) window.clearTimeout(timer);
  };
}

/**
 * `ProductCaption` kept out of the landing's initial JavaScript: its code is fetched after first paint, and until its
 * first drawing is ready this renders `fallback` (default nothing). Nothing is rendered on the server.
 */
export function ProductCaptionLazy({ fallback = null, onReady, ...props }: ProductCaptionLazyProps) {
  const [Component, setComponent] = useState<ComponentType<ProductCaptionProps> | null>(() => loaded);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (Component) return;
    let live = true;
    const cancel = afterFirstPaint(() => {
      void preloadProductCaption().then((component) => {
        if (live) setComponent(() => component);
      });
    });
    return () => {
      live = false;
      cancel();
    };
  }, [Component]);
  return (
    <>
      {ready ? null : fallback}
      {Component ? (
        <Component
          {...props}
          onReady={() => {
            setReady(true);
            onReady?.();
          }}
        />
      ) : null}
    </>
  );
}
