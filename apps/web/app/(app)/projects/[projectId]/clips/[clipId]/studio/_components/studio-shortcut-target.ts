/**
 * Whether a key press belongs to what it was pressed on rather than to the Studio's shortcuts. Only
 * elements that really use a key keep it:
 * - text entry (inputs, including range inputs, textareas, selects, editable content) keeps every key;
 * - a native button or link keeps Space and Enter, which press it;
 * - a slider or spinbutton (the colour picker's channels, for example) keeps arrows, Home, End and Page keys;
 * - a key another handler already took (`defaultPrevented`) is not a shortcut.
 * Every other focusable element (a timeline chip, a transcript word, any `role="button"` that handles
 * its own Enter/Space) leaves the rest to the shortcuts: arrows and Home/End still seek, and keys it
 * does not handle still play. D, Delete, Escape and ⌘Z reach the shortcuts from anywhere but text entry.
 */

const ACTIVATION_KEYS = new Set([" ", "Enter"]);
const NAVIGATION_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
const RANGE_ROLES = new Set(["slider", "spinbutton"]);

interface TargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  getAttribute?(name: string): string | null;
}

function isTextEntry(target: TargetLike): boolean {
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
}

function isNativeActivator(target: TargetLike): boolean {
  return target.tagName === "BUTTON" || (target.tagName === "A" && target.getAttribute?.("href") != null);
}

function isRangeControl(target: TargetLike): boolean {
  const role = target.getAttribute?.("role");
  return role != null && RANGE_ROLES.has(role);
}

export function keyBelongsToTarget(event: { key: string; defaultPrevented: boolean; target: EventTarget | null }): boolean {
  if (event.defaultPrevented) return true;
  const target = event.target as TargetLike | null;
  if (!target) return false;
  if (isTextEntry(target)) return true;
  if (ACTIVATION_KEYS.has(event.key)) return isNativeActivator(target);
  if (NAVIGATION_KEYS.has(event.key)) return isRangeControl(target);
  return false;
}
