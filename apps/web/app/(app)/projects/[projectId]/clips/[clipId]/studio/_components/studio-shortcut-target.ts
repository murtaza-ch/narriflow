/**
 * Whether a key press belongs to what it was pressed on rather than to the Studio's shortcuts.
 * Text entry owns every key. A focused control (a button, a slider, a switch, a menu item, a tab, a
 * link) owns its activation and navigation keys: Space and Enter press it, arrows, Home/End and Page
 * keys move it. A handler that already took the key (`defaultPrevented`, like a colour slider's
 * arrows) owns it too. Everything else (D, Delete, Escape, ⌘Z, …) still reaches the shortcuts, so a
 * tile keeps focus after a click and Delete still removes what it added.
 */

const CONTROL_KEYS = new Set([" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
const CONTROL_ROLES = new Set(["button", "slider", "switch", "checkbox", "radio", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "spinbutton", "link"]);

interface TargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  getAttribute?(name: string): string | null;
}

function isTextEntry(target: TargetLike): boolean {
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
}

function isControl(target: TargetLike): boolean {
  if (target.tagName === "BUTTON" || (target.tagName === "A" && target.getAttribute?.("href") != null)) return true;
  const role = target.getAttribute?.("role");
  return role != null && CONTROL_ROLES.has(role);
}

export function keyBelongsToTarget(event: { key: string; defaultPrevented: boolean; target: EventTarget | null }): boolean {
  if (event.defaultPrevented) return true;
  const target = event.target as TargetLike | null;
  if (!target) return false;
  if (isTextEntry(target)) return true;
  return CONTROL_KEYS.has(event.key) && isControl(target);
}
