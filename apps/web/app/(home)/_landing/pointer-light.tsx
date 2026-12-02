"use client";

import { type PointerEvent, type ReactNode, useEffect, useRef } from "react";
import "./pointer-light.css";

type Point = { x: number; y: number; card: HTMLElement };

/**
 * One pointer handler for a group of cards with the hover light (`pointer-light.css`): the hero's dots and a faint
 * white light appear around the cursor on the card under it. Mark each card with `data-pointer-card`. A mouse or
 * pen moving over a card writes its position in that card to `--pl-mx` / `--pl-my`, at most once a frame and with
 * one layout read; the CSS fades the layers in and lets them trail a little. The first position on a newly entered
 * card lands without the trail (`data-pl-snap`). Touch never sets it; reduced motion hides the layers in CSS.
 */
export function PointerLight({ as: Tag = "div", className, children }: { as?: "div" | "ul"; className?: string; children: ReactNode }) {
  const point = useRef<Point | null>(null);
  const frame = useRef(0);
  const current = useRef<HTMLElement | null>(null);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const card = (event.target as Element).closest<HTMLElement>("[data-pointer-card]");
    if (!card) return;
    point.current = { x: event.clientX, y: event.clientY, card };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const next = point.current;
      if (!next) return;
      const box = next.card.getBoundingClientRect();
      if (current.current !== next.card) {
        current.current?.removeAttribute("data-pl-snap");
        current.current = next.card;
        next.card.dataset.plSnap = "";
      } else {
        delete next.card.dataset.plSnap;
      }
      next.card.style.setProperty("--pl-mx", `${Math.round(next.x - box.left)}px`);
      next.card.style.setProperty("--pl-my", `${Math.round(next.y - box.top)}px`);
    });
  };

  return (
    <Tag className={className} onPointerMove={onPointerMove}>
      {children}
    </Tag>
  );
}
