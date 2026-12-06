/**
 * Whether a key press belongs to what it was pressed on rather than to the Studio's shortcuts. Only
 * elements that really use a key keep it:
 * - text entry (inputs, including range inputs, textareas, selects, editable content) keeps every key;
 * - a native button or link keeps Enter, which presses it (Space is the Studio's own, see `isPlaybackSpace`);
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

/** Inputs whose Space types a character. Checkboxes, radios, ranges and button inputs don't type, so Space plays. */
const NON_TYPING_INPUT_TYPES = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "file", "color", "image"]);
/** Open pickers, where Space chooses the highlighted item. A closed picker's trigger does not keep Space. */
const OPEN_PICKER = '[role="menu"], [role="menubar"], [role="listbox"], [role="combobox"][aria-expanded="true"]';
/** Dialogs and popovers (modal or not: the emoji and colour pickers, menus of choices), where Space presses the focused control. */
const DIALOG = '[role="dialog"], [role="alertdialog"]';

interface SpaceTargetLike extends TargetLike {
  readonly type?: string;
  closest?(selector: string): unknown;
}

/**
 * Space plays and pauses from anywhere in the Studio, as in OpusClip: after a click on a panel button, a
 * tab, a tile, a transcript word or a timeline chip, Space still plays instead of pressing that control
 * again (Enter still presses it). Only typing, an open picker and a dialog or popover keep Space.
 */
export function spaceBelongsToTarget(target: EventTarget | null): boolean {
  const element = target as SpaceTargetLike | null;
  if (!element) return false;
  if (element.closest?.(OPEN_PICKER) != null || element.closest?.(DIALOG) != null) return true;
  if (element.tagName === "INPUT") return !NON_TYPING_INPUT_TYPES.has((element.type ?? "text").toLowerCase());
  return isTextEntry(element);
}

/** The Studio's play/pause key: plain Space (Shift allowed), outside typing, open pickers, dialogs and popovers. */
export function isPlaybackSpace(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  target: EventTarget | null;
}): boolean {
  if (event.key !== " " || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  return !spaceBelongsToTarget(event.target);
}

/**
 * ⌘S / Ctrl+S: the explicit save. The Studio always takes it, so the browser's "Save page" dialog never
 * opens, in a text field, a read-only tab or with nothing to save. ⇧ and ⌥ variants stay the browser's.
 */
export function isSaveShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s";
}

/** Takes a ⌘S / Ctrl+S press: stops the browser's dialog and saves (a held key saves once). False for any other key. */
export function takeSaveShortcut(
  event: Parameters<typeof isSaveShortcut>[0] & { repeat: boolean; preventDefault(): void },
  save: () => void,
): boolean {
  if (!isSaveShortcut(event)) return false;
  event.preventDefault();
  if (!event.repeat) save();
  return true;
}

let restoringFocus = false;

/**
 * What a field does when it takes focus on the person's own act (a click, Tab): a caption row seeks to its
 * start. The focus a save gives back to the field is not that, so it must not move the playhead.
 */
export function seekOnFocus(seek: () => void): void {
  if (!restoringFocus) seek();
}

/**
 * Hands the text field being typed in over to the Studio before an explicit save. Fields keep their draft
 * until they blur, and the blur is what commits it, so a save that ignored the focused field would save
 * the document without the typed text and report it saved. Returns the step that puts focus (and the
 * caret) back, to run once the save has started.
 */
export function commitFocusedField(active: Element | null): () => void {
  const field = active as (TargetLike & Partial<HTMLInputElement> & { isConnected?: boolean }) | null;
  if (!field || !isTextEntry(field) || typeof field.blur !== "function") return () => undefined;
  let selection: [number, number] | null = null;
  try {
    if (typeof field.selectionStart === "number" && typeof field.selectionEnd === "number") {
      selection = [field.selectionStart, field.selectionEnd];
    }
  } catch {
    // Input types without a caret throw on read in some engines; they have none to put back.
  }
  field.blur();
  return () => {
    if (field.isConnected === false) return;
    restoringFocus = true;
    try {
      field.focus?.({ preventScroll: true });
    } finally {
      restoringFocus = false;
    }
    if (selection) field.setSelectionRange?.(selection[0], selection[1]);
  };
}
