import type { KeyboardEvent } from "react";

const STEP: Record<string, number> = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 };

/** Arrow keys or J and K move between rows; Enter follows the focused link. */
export function moveRowFocus(event: KeyboardEvent<HTMLElement>): void {
  const target = event.target as HTMLElement;
  if (!target.hasAttribute("data-row-link") || event.metaKey || event.ctrlKey || event.altKey) return;
  const links = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row-link]")];
  const at = links.indexOf(target);
  const next =
    event.key === "Home" ? 0
    : event.key === "End" ? links.length - 1
    : STEP[event.key] === undefined ? null
    : at + STEP[event.key]!;
  if (next === null) return;
  event.preventDefault();
  links[Math.max(0, Math.min(next, links.length - 1))]?.focus();
}
