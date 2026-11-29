import { describe, expect, test } from "bun:test";
import { type GraphicTemplateSpec, MOTION_GRAPHIC_FIELD_MAX_CHARS, motionGraphicTemplateDurationSec, motionGraphicTemplates, studioMotionGraphicSchema } from "@narriflow/validators";
import { keyBelongsToTarget } from "./studio-shortcut-target";
import {
  duplicateMotionGraphic,
  fitMotionGraphicFieldText,
  motionGraphicInsertTiming,
  motionGraphicKeyAction,
  motionGraphicNudgeStep,
  newMotionGraphic,
  nudgeMotionGraphic,
  patchMotionGraphic,
  removeMotionGraphic,
  retimeMotionGraphic,
  selectionAfterRemove,
  setMotionGraphicColour,
  setMotionGraphicField,
  setMotionGraphicFont,
} from "./motion-graphic-commands";

const graphic = (id: string, startSec: number, endSec: number) => studioMotionGraphicSchema.parse({ id, templateId: "any", startSec, endSec });

describe("Motion Graphic insertion", () => {
  test("starts at the playhead for its duration, cut at the clip's end", () => {
    expect(motionGraphicInsertTiming(2, 4, 30)).toEqual({ startSec: 2, endSec: 6 });
    expect(motionGraphicInsertTiming(28, 4, 30)).toEqual({ startSec: 28, endSec: 30 });
    expect(motionGraphicInsertTiming(26, 4, 30)).toEqual({ startSec: 26, endSec: 30 });
  });

  test("with less than 1 s left it starts earlier so its whole duration fits", () => {
    expect(motionGraphicInsertTiming(29.5, 4, 30)).toEqual({ startSec: 26, endSec: 30 });
    expect(motionGraphicInsertTiming(30, 4, 30)).toEqual({ startSec: 26, endSec: 30 });
    expect(motionGraphicInsertTiming(45, 4, 30)).toEqual({ startSec: 26, endSec: 30 });
  });

  test("never leaves the clip: a negative playhead starts at 0, a short clip is covered whole", () => {
    expect(motionGraphicInsertTiming(-3, 4, 30)).toEqual({ startSec: 0, endSec: 4 });
    expect(motionGraphicInsertTiming(1, 4, 2.5)).toEqual({ startSec: 1, endSec: 2.5 });
    expect(motionGraphicInsertTiming(2, 4, 2.5)).toEqual({ startSec: 0, endSec: 2.5 });
    expect(motionGraphicInsertTiming(0.3, 4, 0.6)).toEqual({ startSec: 0, endSec: 0.6 });
    expect(motionGraphicInsertTiming(0, 4, 0)).toBeNull();
  });

  test("every catalogue template inserts a valid graphic with its own duration and place", () => {
    for (const template of motionGraphicTemplates) {
      const created = newMotionGraphic({ id: "g", template, playheadSec: 1, clipDurationSec: 60 })!;
      expect(studioMotionGraphicSchema.safeParse(created).success).toBe(true);
      expect(created).toMatchObject({ templateId: template.id, startSec: 1, centerX: template.defaults.centerX, centerY: template.defaults.centerY, hideCaptions: false, fields: {}, fonts: {}, colours: {} });
      expect(created.endSec - created.startSec).toBe(motionGraphicTemplateDurationSec(template));
    }
  });

  test("a template's own scale and duration are used, kept in range", () => {
    const base = motionGraphicTemplates[0]!;
    const template: GraphicTemplateSpec = { ...base, defaults: { ...base.defaults, scale: 9, durationSec: 2 } };
    const created = newMotionGraphic({ id: "g", template, playheadSec: 0, clipDurationSec: 60 })!;
    expect(created.scale).toBe(2.5);
    expect(created.endSec).toBe(2);
  });
});

describe("Motion Graphic edits", () => {
  test("a duplicate goes right after the original when it fits, else at the same time", () => {
    expect(duplicateMotionGraphic(graphic("a", 2, 6), "b", 30)).toMatchObject({ id: "b", startSec: 6, endSec: 10 });
    expect(duplicateMotionGraphic(graphic("a", 22, 26), "b", 30)).toMatchObject({ id: "b", startSec: 26, endSec: 30 });
    expect(duplicateMotionGraphic(graphic("a", 24, 28), "b", 30)).toMatchObject({ id: "b", startSec: 24, endSec: 28 });
  });

  test("a move keeps the length inside the clip", () => {
    const g = graphic("a", 2, 6);
    expect(retimeMotionGraphic(g, { kind: "move", startSec: 10 }, 30)).toEqual({ startSec: 10, endSec: 14 });
    expect(retimeMotionGraphic(g, { kind: "move", startSec: 28 }, 30)).toEqual({ startSec: 26, endSec: 30 });
    expect(retimeMotionGraphic(g, { kind: "move", startSec: -5 }, 30)).toEqual({ startSec: 0, endSec: 4 });
  });

  test("a trim keeps the other end, at least 1 s, inside the clip", () => {
    const g = graphic("a", 2, 6);
    expect(retimeMotionGraphic(g, { kind: "start", sec: 4 }, 30)).toEqual({ startSec: 4, endSec: 6 });
    expect(retimeMotionGraphic(g, { kind: "start", sec: 5.8 }, 30)).toEqual({ startSec: 5, endSec: 6 });
    expect(retimeMotionGraphic(g, { kind: "start", sec: -1 }, 30)).toEqual({ startSec: 0, endSec: 6 });
    expect(retimeMotionGraphic(g, { kind: "end", sec: 2.2 }, 30)).toEqual({ startSec: 2, endSec: 3 });
    expect(retimeMotionGraphic(g, { kind: "end", sec: 40 }, 30)).toEqual({ startSec: 2, endSec: 30 });
  });

  test("on a clip shorter than 1 s the clip is the floor", () => {
    expect(retimeMotionGraphic(graphic("a", 0, 0.6), { kind: "end", sec: 0.1 }, 0.6)).toEqual({ startSec: 0, endSec: 0.6 });
  });

  test("remove drops the graphic and clears the selection only when it was selected", () => {
    const list = [graphic("a", 0, 2), graphic("b", 2, 4)];
    expect(removeMotionGraphic(list, "a").map((g) => g.id)).toEqual(["b"]);
    expect(selectionAfterRemove("a", "a")).toBeNull();
    expect(selectionAfterRemove("b", "a")).toBe("b");
    expect(selectionAfterRemove(null, "a")).toBeNull();
  });

  test("place and scale stay in the schema's range; fields, fonts and colours set one slot", () => {
    const list = [graphic("a", 0, 2), graphic("b", 2, 4)];
    const [a, b] = patchMotionGraphic(list, "a", { centerX: 140, centerY: -3, scale: 0.1, hideCaptions: true });
    expect(a).toMatchObject({ centerX: 100, centerY: 0, scale: 0.3, hideCaptions: true });
    expect(b).toBe(list[1]!);
    expect(setMotionGraphicField(list, "a", "value", "9")[0]!.fields).toEqual({ value: "9" });
    expect(setMotionGraphicFont(list, "a", "title", "Inter")[0]!.fonts).toEqual({ title: "Inter" });
    expect(setMotionGraphicColour(list, "a", "background", "#abcdef")[0]!.colours).toEqual({ background: "#ABCDEF" });
  });
});

describe("Arrow-key nudge", () => {
  const arrow = (k: string, shiftKey = false) => motionGraphicNudgeStep({ key: k, shiftKey, ctrlKey: false, metaKey: false, altKey: false });

  test("half a percent per press, ten times that with Shift", () => {
    expect(arrow("ArrowRight")).toEqual([0.5, 0]);
    expect(arrow("ArrowUp")).toEqual([0, -0.5]);
    expect(arrow("ArrowLeft", true)).toEqual([-5, 0]);
    expect(arrow("ArrowDown", true)).toEqual([0, 5]);
    expect(arrow("Enter")).toBeNull();
  });

  test("moves only that graphic, rounded and kept on the canvas", () => {
    const list = [{ ...graphic("a", 0, 2), centerX: 99.8, centerY: 0.2 }, graphic("b", 0, 2)];
    const moved = nudgeMotionGraphic(list, "a", [0.5, -0.5]);
    expect(moved[0]).toMatchObject({ centerX: 100, centerY: 0 });
    expect(moved[1]).toBe(list[1]);
    const near = nudgeMotionGraphic([{ ...graphic("a", 0, 2), centerX: 10.1, centerY: 20 }], "a", [0.5, 0])[0]!;
    expect(near.centerX).toBe(10.6);
    expect(nudgeMotionGraphic(list, "missing", [1, 1])).toEqual(list);
  });
});

describe("Shortcuts with a graphic selected", () => {
  const key = (k: string, mods: Partial<Pick<KeyboardEvent, "shiftKey" | "ctrlKey" | "metaKey" | "altKey">> = {}, onScreen = false) =>
    motionGraphicKeyAction({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods }, { onScreen });

  test("Delete and Backspace remove it, Escape deselects it", () => {
    expect(key("Delete")).toBe("remove");
    expect(key("Backspace")).toBe("remove");
    expect(key("Escape")).toBe("deselect");
  });

  test("D, S and Ctrl/⌘+B never fall through to a video cut", () => {
    for (const k of ["d", "D", "s", "S"]) expect(key(k)).toBe("swallow");
    expect(key("b", { ctrlKey: true })).toBe("swallow");
    expect(key("B", { metaKey: true })).toBe("swallow");
  });

  test("everything else keeps its meaning", () => {
    expect(key(" ")).toBeNull();
    expect(key("ArrowLeft")).toBeNull();
    expect(key("z", { metaKey: true })).toBeNull();
    expect(key("b")).toBeNull();
  });

  test("arrows nudge a graphic on screen; off screen, or with ⌘/Ctrl/Alt, they keep seeking", () => {
    for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      expect(key(k, {}, true)).toBe("nudge");
      expect(key(k, { shiftKey: true }, true)).toBe("nudge");
      expect(key(k)).toBeNull();
    }
    expect(key("ArrowLeft", { metaKey: true }, true)).toBeNull();
    expect(key("ArrowLeft", { altKey: true }, true)).toBeNull();
    expect(key("d", { metaKey: true })).toBeNull();
  });
});

describe("Field text limits", () => {
  test("cuts at the field's grapheme count, whole graphemes only", () => {
    expect(fitMotionGraphicFieldText("abcdef", 4)).toEqual({ text: "abcd", cut: true });
    expect(fitMotionGraphicFieldText("ab👍🏽cd", 3)).toEqual({ text: "ab👍🏽", cut: true });
    expect(fitMotionGraphicFieldText("abc", 4)).toEqual({ text: "abc", cut: false });
  });

  test("also keeps the stored bound in UTF-16 units, which joined emoji reach first", () => {
    const family = "👨‍👩‍👧‍👦";
    const { text, cut } = fitMotionGraphicFieldText(family.repeat(72), 180);
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(MOTION_GRAPHIC_FIELD_MAX_CHARS);
    expect(text).toBe(family.repeat(Math.floor(MOTION_GRAPHIC_FIELD_MAX_CHARS / family.length)));
  });
});

describe("Which keys are shortcuts", () => {
  const element = (tagName: string, attributes: Record<string, string> = {}, isContentEditable = false) => ({ tagName, isContentEditable, getAttribute: (name: string) => attributes[name] ?? null }) as unknown as EventTarget;
  const owns = (key: string, target: EventTarget | null, defaultPrevented = false) => keyBelongsToTarget({ key, target, defaultPrevented });

  test("text entry owns every key", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) expect(owns("d", element(tag))).toBe(true);
    expect(owns("Delete", element("DIV", {}, true))).toBe(true);
  });

  test("a native button or link owns Space and Enter only: arrows and Home/End still seek", () => {
    for (const target of [element("BUTTON"), element("A", { href: "/x" })]) {
      for (const key of [" ", "Enter"]) expect(owns(key, target)).toBe(true);
      for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "d", "Delete", "Escape", "z"]) expect(owns(key, target)).toBe(false);
    }
  });

  test("a slider or spinbutton owns its navigation keys only", () => {
    for (const target of [element("DIV", { role: "slider" }), element("DIV", { role: "spinbutton" })]) {
      for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]) expect(owns(key, target)).toBe(true);
      for (const key of [" ", "d", "Delete"]) expect(owns(key, target)).toBe(false);
    }
  });

  test("timeline chips, transcript words and other role=button elements own nothing: their own handlers take Enter/Space", () => {
    for (const target of [element("DIV", { role: "button", tabindex: "0" }), element("SPAN", { role: "button", tabindex: "0" }), element("DIV", { tabindex: "0" })]) {
      for (const key of [" ", "Enter", "ArrowLeft", "ArrowRight", "Home", "End", "Delete", "d"]) expect(owns(key, target)).toBe(false);
    }
  });

  test("a key another handler took is not a shortcut; the page itself is", () => {
    expect(owns("ArrowLeft", element("DIV"), true)).toBe(true);
    expect(owns(" ", element("DIV"))).toBe(false);
    expect(owns(" ", element("BODY"))).toBe(false);
    expect(owns(" ", null)).toBe(false);
  });
});
