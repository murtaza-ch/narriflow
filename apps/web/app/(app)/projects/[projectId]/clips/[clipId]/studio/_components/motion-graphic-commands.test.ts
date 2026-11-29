import { describe, expect, test } from "bun:test";
import { type GraphicTemplateSpec, motionGraphicTemplateDurationSec, motionGraphicTemplates, studioMotionGraphicSchema } from "@narriflow/validators";
import {
  duplicateMotionGraphic,
  motionGraphicInsertTiming,
  motionGraphicKeyAction,
  newMotionGraphic,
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

describe("Shortcuts with a graphic selected", () => {
  const key = (k: string, mods: Partial<Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey">> = {}) => motionGraphicKeyAction({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });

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
    expect(key("d", { metaKey: true })).toBeNull();
  });
});
