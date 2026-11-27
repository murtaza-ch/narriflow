"use client";

import { useEffect, useRef } from "react";

/** The click on a link that the guard should hold, reduced to what decides it. */
export interface LinkClick {
  /** The link's resolved `href`. */
  href: string;
  target: string | null;
  download: boolean;
  button: number;
  modified: boolean;
  defaultPrevented: boolean;
}

/**
 * The in-app path a click would leave this page for, or null when the click
 * should go through untouched: a new tab or window, a download, another
 * origin, or a link to this same page.
 */
export function heldNavigation(click: LinkClick, current: string): string | null {
  if (click.defaultPrevented || click.button !== 0 || click.modified || click.download) return null;
  if (click.target && click.target !== "_self") return null;
  const here = new URL(current);
  const next = new URL(click.href, here);
  if (next.origin !== here.origin) return null;
  if (next.pathname === here.pathname && next.search === here.search) return null;
  return `${next.pathname}${next.search}${next.hash}`;
}

/**
 * While `dirty`, asks before the page is left: a reload, a closed tab or a
 * typed address get the browser's own prompt; an in-app link waits for
 * `confirmLeave` and then navigates. The editor's own back control calls
 * `confirmLeave` itself.
 */
export function useLeaveGuard(dirty: boolean, confirmLeave: () => Promise<boolean>, push: (path: string) => void) {
  const confirmRef = useRef(confirmLeave);
  confirmRef.current = confirmLeave;
  const pushRef = useRef(push);
  pushRef.current = push;

  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const click = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const path = heldNavigation(
        {
          href: anchor.href,
          target: anchor.getAttribute("target"),
          download: anchor.hasAttribute("download"),
          button: event.button,
          modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
          defaultPrevented: event.defaultPrevented,
        },
        window.location.href,
      );
      if (!path) return;
      // Captured before Next's link handler, so the navigation waits for the answer.
      event.preventDefault();
      event.stopPropagation();
      void confirmRef.current().then((leave) => {
        if (leave) pushRef.current(path);
      });
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty]);
}
