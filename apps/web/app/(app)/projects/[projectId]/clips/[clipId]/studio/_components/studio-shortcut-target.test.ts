import { expect, test } from "bun:test";
import { isPlaybackSpace, keyBelongsToTarget, mediaOverlayKeyAction, spaceBelongsToTarget } from "./studio-shortcut-target";

/** A stand-in element: its tag, input type, role and the ancestors `closest` can match. */
function element(tagName: string, options: { type?: string; role?: string; ancestors?: string[]; editable?: boolean } = {}) {
  const attributes: Record<string, string> = options.role ? { role: options.role } : {};
  return {
    tagName,
    type: options.type,
    isContentEditable: options.editable === true,
    getAttribute: (name: string) => attributes[name] ?? null,
    // Matches when any selector in the list names one of the given ancestors.
    closest: (selector: string) =>
      selector.split(",").some((part) => (options.ancestors ?? []).includes(part.trim())) ? {} : null,
  } as unknown as EventTarget;
}

const space = (target: EventTarget | null, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing: boolean }> = {}) => ({
  key: " ",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  target,
  ...extra,
});

test("Space plays from a clicked panel button, tab, tile, word or chip", () => {
  for (const target of [
    element("BUTTON"),
    element("BUTTON", { role: "tab" }),
    element("A"),
    element("DIV", { role: "button" }),
    element("SPAN", { role: "button" }),
    element("DIV", { role: "slider" }),
    element("BODY"),
    // A closed picker's trigger plays too; only an open one keeps Space.
    element("BUTTON", { role: "combobox", ancestors: [] }),
  ]) {
    expect(isPlaybackSpace(space(target))).toBe(true);
  }
});

test("Space plays from inputs that don't type: checkbox, radio, range, button", () => {
  for (const type of ["checkbox", "radio", "range", "button", "color"]) {
    expect(isPlaybackSpace(space(element("INPUT", { type })))).toBe(true);
  }
});

test("typing keeps Space: text inputs, textareas, selects and editable content", () => {
  for (const target of [
    element("INPUT", { type: "text" }),
    element("INPUT", { type: "search" }),
    element("INPUT", { type: "number" }),
    element("INPUT"),
    element("TEXTAREA"),
    element("SELECT"),
    element("DIV", { editable: true }),
  ]) {
    expect(spaceBelongsToTarget(target)).toBe(true);
    expect(isPlaybackSpace(space(target))).toBe(false);
  }
});

test("an open picker, a dialog and a popover keep Space", () => {
  expect(isPlaybackSpace(space(element("DIV", { role: "menuitem", ancestors: ['[role="menu"]'] })))).toBe(false);
  expect(isPlaybackSpace(space(element("DIV", { role: "option", ancestors: ['[role="listbox"]'] })))).toBe(false);
  expect(isPlaybackSpace(space(element("BUTTON", { ancestors: ['[role="combobox"][aria-expanded="true"]'] })))).toBe(false);
  expect(isPlaybackSpace(space(element("BUTTON", { ancestors: ['[role="alertdialog"]'] })))).toBe(false);
  // A non-modal popover such as the emoji picker: its focused "Clear search" button takes Space.
  expect(isPlaybackSpace(space(element("BUTTON", { ancestors: ['[role="dialog"]'] })))).toBe(false);
  // A checkbox in a modal (Auto-censor's "Review matches") toggles; playback behind the modal stays put.
  expect(isPlaybackSpace(space(element("INPUT", { type: "checkbox", ancestors: ['[role="dialog"]'] })))).toBe(false);
});

test("modified Space, composition and other keys are not playback", () => {
  const button = element("BUTTON");
  expect(isPlaybackSpace(space(button, { metaKey: true }))).toBe(false);
  expect(isPlaybackSpace(space(button, { ctrlKey: true }))).toBe(false);
  expect(isPlaybackSpace(space(button, { altKey: true }))).toBe(false);
  expect(isPlaybackSpace(space(button, { isComposing: true }))).toBe(false);
  expect(isPlaybackSpace({ ...space(button), key: "Enter" })).toBe(false);
});

test("Enter still presses a native button, so keyboard users can activate controls", () => {
  expect(keyBelongsToTarget({ key: "Enter", defaultPrevented: false, target: element("BUTTON") })).toBe(true);
});

test("a selected Media Overlay: arrows nudge 1% (Shift 5%), Delete and Backspace remove, Escape deselects", () => {
  const key = (k: string, extra: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
    key: k,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...extra,
  });
  expect(mediaOverlayKeyAction(key("ArrowLeft"))).toEqual({ kind: "nudge", dxPct: -1, dyPct: 0 });
  expect(mediaOverlayKeyAction(key("ArrowDown", { shiftKey: true }))).toEqual({ kind: "nudge", dxPct: 0, dyPct: 5 });
  expect(mediaOverlayKeyAction(key("ArrowUp"))).toEqual({ kind: "nudge", dxPct: 0, dyPct: -1 });
  expect(mediaOverlayKeyAction(key("ArrowRight", { shiftKey: true }))).toEqual({ kind: "nudge", dxPct: 5, dyPct: 0 });
  expect(mediaOverlayKeyAction(key("Delete"))).toEqual({ kind: "remove" });
  expect(mediaOverlayKeyAction(key("Backspace"))).toEqual({ kind: "remove" });
  expect(mediaOverlayKeyAction(key("Escape"))).toEqual({ kind: "deselect" });
  // Modified arrows and Delete keep their usual meaning; other keys are not the overlay's.
  expect(mediaOverlayKeyAction(key("ArrowLeft", { metaKey: true }))).toBeNull();
  expect(mediaOverlayKeyAction(key("Backspace", { metaKey: true }))).toBeNull();
  expect(mediaOverlayKeyAction(key("d"))).toBeNull();
  expect(mediaOverlayKeyAction(key(" "))).toBeNull();
});

test("Delete in a text field stays with the field, so a selected overlay is not removed", () => {
  for (const target of [element("INPUT", { type: "text" }), element("TEXTAREA"), element("DIV", { editable: true })]) {
    expect(keyBelongsToTarget({ key: "Delete", defaultPrevented: false, target })).toBe(true);
    expect(keyBelongsToTarget({ key: "Backspace", defaultPrevented: false, target })).toBe(true);
    expect(keyBelongsToTarget({ key: "ArrowLeft", defaultPrevented: false, target })).toBe(true);
  }
  // Outside a field (a timeline chip, the canvas) the Studio takes them, and the overlay's actions apply.
  expect(keyBelongsToTarget({ key: "Delete", defaultPrevented: false, target: element("DIV", { role: "button" }) })).toBe(false);
  expect(keyBelongsToTarget({ key: "ArrowLeft", defaultPrevented: false, target: element("BODY") })).toBe(false);
});
