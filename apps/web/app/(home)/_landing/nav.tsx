"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SignInLink, StartLink } from "./link-field";
import { NAV_LINKS, ROUTES } from "./routes";
import "./nav.css";

/** The app icon's three bars (app/icon.svg) beside the wordmark; the centre bar in the accent. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={className ? `lp-wordmark ${className}` : "lp-wordmark"}>
      <svg viewBox="5 5 22 22" aria-hidden="true">
        <rect x="6" y="12" width="4.5" height="8" rx="2.25" fill="currentColor" />
        <rect x="13.75" y="6" width="4.5" height="20" rx="2.25" fill="var(--lp-accent)" />
        <rect x="21.5" y="10" width="4.5" height="12" rx="2.25" fill="currentColor" />
      </svg>
      Narriflow
    </span>
  );
}

function NavLink({ href, label, onGo, current }: { href: string; label: string; onGo: () => void; current?: boolean }) {
  // Section links are plain anchors (native scrolling); pages use Link.
  if (href.startsWith("#")) {
    return (
      <a href={href} onClick={onGo} data-current={current ? "" : undefined}>
        {label}
      </a>
    );
  }
  return (
    <Link href={href} onClick={onGo}>
      {label}
    </Link>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])';

/** The section link whose section crosses the middle of the viewport, if any. */
function useCurrentSection(): string | null {
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    const hashes = NAV_LINKS.map((item) => item.href).filter((href) => href.startsWith("#"));
    // The tallest element carrying each id (a section can also carry a zero-height scroll anchor with the same id).
    const targets = hashes.flatMap((hash) => {
      const found = [...document.querySelectorAll<HTMLElement>(`[id="${hash.slice(1)}"]`)];
      const tallest = found.sort((a, b) => b.offsetHeight - a.offsetHeight)[0];
      return tallest ? [tallest] : [];
    });
    if (targets.length === 0) return;
    const inside = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inside.add(entry.target.id);
          else inside.delete(entry.target.id);
        }
        const hit = targets.find((target) => inside.has(target.id));
        setCurrent(hit ? `#${hit.id}` : null);
      },
      { rootMargin: "-45% 0px -54% 0px" },
    );
    for (const target of targets) observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return current;
}

/**
 * Morphic-style top bar (spec 5.0): wordmark, centred links from `routes.ts`
 * (Features, Captions, Studio, Pricing, Docs, Blog; the section the visitor is
 * reading is marked), "Log in" and a white
 * "Start free" pill ("Open workspace" when signed in). Transparent at the top;
 * past 8 px of scroll it gains a blurred black backing. Under 900 px: wordmark,
 * "Start free" and a menu button opening a sheet that traps focus, closes on
 * Escape, a link or widening, and returns focus to the menu button.
 */
export function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const current = useCurrentSection();

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      setScrolled(window.scrollY > 8);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const first = sheetRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        menu?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      // Trap: the menu button plus the sheet's links.
      const items = [
        ...(menu ? [menu] : []),
        ...(sheetRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []),
      ];
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : at === items.length - 1 ? 0 : at + 1;
      event.preventDefault();
      items[next]?.focus();
    };
    const wide = window.matchMedia("(min-width: 900px)");
    const onWide = () => {
      if (wide.matches) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    wide.addEventListener("change", onWide);
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      wide.removeEventListener("change", onWide);
      document.body.style.overflow = overflow;
    };
  }, [open]);

  const close = () => setOpen(false);
  const closeFromSheet = () => {
    setOpen(false);
    menuRef.current?.focus({ preventScroll: true });
  };

  return (
    <header
      className="lp-nav"
      data-scrolled={scrolled || open ? "" : undefined}
      data-open={open ? "" : undefined}
    >
      <div className="lp-nav__bar">
        <Link href={ROUTES.home} aria-label="Narriflow home" className="lp-nav__brand" onClick={close}>
          <Wordmark />
        </Link>
        <nav className="lp-nav__links" aria-label="Main">
          {NAV_LINKS.map((item) => (
            <NavLink key={item.href} href={item.href} label={item.label} onGo={close} current={item.href === current} />
          ))}
        </nav>
        <div className="lp-nav__actions">
          <SignInLink className="lp-nav__login" />
          <StartLink className="lp-btn lp-btn--primary lp-nav__start">Start free</StartLink>
          <button
            ref={menuRef}
            type="button"
            className="lp-nav__menu"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="lp-nav-sheet"
            onClick={() => setOpen((value) => !value)}
          >
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </button>
        </div>
      </div>
      <div ref={sheetRef} className="lp-nav__sheet" id="lp-nav-sheet" inert={!open}>
        <nav className="lp-nav__sheet-links" aria-label="Menu">
          {NAV_LINKS.map((item) => (
            <NavLink key={item.href} href={item.href} label={item.label} onGo={closeFromSheet} />
          ))}
          <SignInLink className="lp-nav__sheet-login" />
        </nav>
      </div>
    </header>
  );
}
