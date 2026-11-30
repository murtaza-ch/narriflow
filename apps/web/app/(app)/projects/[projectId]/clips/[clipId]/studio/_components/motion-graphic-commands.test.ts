import { describe, expect, test } from "bun:test";
import { type GraphicTemplateSpec, MOTION_GRAPHIC_FIELD_MAX_CHARS, captionPresetSchema, editorDocumentSchema, motionGraphicTemplateDurationSec, motionGraphicTemplates, studioEditsSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import type { Measure } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { platformSafeBand } from "@/lib/platform-safe-zones";
import { keyBelongsToTarget } from "./studio-shortcut-target";
import {
  type CaptionBandLayer,
  captionBandDuring,
  duplicateMotionGraphic,
  MOTION_GRAPHIC_CAPTION_GAP_PCT,
  motionGraphicInsertPlacement,
  fitMotionGraphicFieldText,
  motionGraphicInsertTiming,
  createNudgeBurst,
  motionGraphicKeyAction,
  motionGraphicOnScreen,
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
import { applyUnifiedEditorAction, createUnifiedEditorHistory } from "./unified-editor-history";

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

describe("Nudge bursts (review-05)", () => {
  /** The Studio's real undo history over one document; nudges of `id` write like the shell does. */
  function store(graphics: ReturnType<typeof graphic>[]) {
    const document = editorDocumentSchema.parse({
      version: 1, clipStartSec: 0, clipEndSec: 60, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [], studioEdits: { ...studioEditsSchema.parse({}), motionGraphics: graphics }, brollUrl: null, deletedRanges: [],
    });
    let state = createUnifiedEditorHistory(document, []);
    const burst = createNudgeBurst(() => {
      state = applyUnifiedEditorAction(state, { kind: "endCoalesce" });
    });
    const nudge = (id: string) => {
      burst.begin(id);
      const studioEdits = { ...state.doc.present.studioEdits, motionGraphics: nudgeMotionGraphic(state.doc.present.studioEdits.motionGraphics, id, [0.5, 0]) };
      state = applyUnifiedEditorAction(state, { kind: "document", action: { type: "setStudioEdits", studioEdits }, coalesceKey: `motion-graphic-nudge-${id}` });
    };
    return { burst, nudge, steps: () => state.doc.past.length };
  }

  test("a held arrow is one undo step; releasing it ends the burst, so the next press is another", () => {
    const s = store([graphic("a", 0, 4)]);
    s.nudge("a");
    s.nudge("a");
    s.nudge("a");
    expect(s.steps()).toBe(1);
    s.burst.end();
    s.nudge("a");
    expect(s.steps()).toBe(2);
  });

  test("selecting another graphic (or nothing) before the key up closes the burst: two bursts of A stay two steps", () => {
    for (const elsewhere of ["b", null]) {
      const s = store([graphic("a", 0, 4), graphic("b", 0, 4)]);
      s.nudge("a");
      s.nudge("a");
      s.burst.follow(elsewhere);
      s.burst.follow("a");
      s.nudge("a");
      expect(s.steps()).toBe(2);
    }
  });

  test("a nudge of another graphic never joins the open burst", () => {
    const s = store([graphic("a", 0, 4), graphic("b", 0, 4)]);
    s.nudge("a");
    s.nudge("b");
    s.nudge("a");
    expect(s.steps()).toBe(3);
  });

  test("following the graphic that owns the burst keeps it open; ending twice ends once", () => {
    let ends = 0;
    const burst = createNudgeBurst(() => {
      ends += 1;
    });
    burst.end();
    expect(ends).toBe(0);
    burst.begin("a");
    burst.follow("a");
    expect(ends).toBe(0);
    burst.end();
    burst.end();
    expect(ends).toBe(1);
  });
});

describe("Arrow keys on an unavailable graphic (review-05)", () => {
  const inside = [{ startSec: 0, endSec: 4 }];

  test("a known graphic under the playhead is on screen; outside its ranges it is not", () => {
    const known = { templateId: "big-number-classic" };
    expect(motionGraphicOnScreen(known, inside, 1)).toBe(true);
    expect(motionGraphicOnScreen(known, inside, 4)).toBe(false);
    expect(motionGraphicOnScreen(known, [], 1)).toBe(false);
    expect(motionGraphicOnScreen(undefined, inside, 1)).toBe(false);
  });

  test("an unknown template is never drawn, so its arrows keep seeking, while Delete still removes it", () => {
    const unknown = { templateId: "retired-template" };
    const onScreen = motionGraphicOnScreen(unknown, inside, 1);
    expect(onScreen).toBe(false);
    const key = (k: string) => motionGraphicKeyAction({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }, { onScreen });
    expect(key("ArrowLeft")).toBeNull();
    expect(key("ArrowUp")).toBeNull();
    expect(key("Delete")).toBe("remove");
  });
});

describe("Caption-aware insertion (wave 2 review F1)", () => {
  const boldPop = captionPresetSchema.parse({});
  const cue = (startSec: number, endSec: number, yPct = 72, preset = boldPop, extra: Partial<CaptionBandLayer> = {}): CaptionBandLayer => ({ activeRange: { startSec, endSec }, anchor: { xPct: 50, yPct }, preset, ...extra });

  test("the caption band is the union of the cues shown during the span, from each preset's size", () => {
    // Bold Pop: one 84 px line (1.3 em with its pop) plus its 7 px stroke on each side, about 72%.
    const band = captionBandDuring([cue(0, 1), cue(1, 2)], [{ startSec: 0.5, endSec: 1.5 }], 1080)!;
    const half = ((1.3 * 84) / 2 + 7) / 1080 * 100;
    expect(band.top).toBeCloseTo(72 - half);
    expect(band.bottom).toBeCloseTo(72 + half);
    expect(captionBandDuring([cue(0, 1)], [{ startSec: 1, endSec: 3 }], 1080)).toBeNull();
    expect(captionBandDuring([], [{ startSec: 0, endSec: 3 }], 1080)).toBeNull();
    // Cues at another anchor widen the band; a cue of a Dynamic Style counts its rows and a plate its padding.
    const stacked = captionBandDuring([cue(0, 1), cue(1, 2, 50, { ...boldPop, dynamic: "stack" }, { block: { style: "stack", roles: [], texts: [], keys: [], rows: [[0], [1], [2]], seed: 0 } })], [{ startSec: 0, endSec: 2 }], 1920)!;
    expect(stacked.top).toBeCloseTo(50 - ((3 * 1.5 * 84) / 2 + 7) / 1920 * 100);
    expect(stacked.bottom).toBeCloseTo(72 + ((1.3 * 84) / 2 + 7) / 1920 * 100);
    const plated = captionBandDuring([cue(0, 1, 72, { ...boldPop, backgroundColor: "#000000" })], [{ startSec: 0, endSec: 1 }], 1080)!;
    expect(plated.bottom - plated.top).toBeCloseTo(band.bottom - band.top + (2 * 0.3 * 84) / 1080 * 100);
  });

  const safe = { top: 15, bottom: 80 };
  test("the default place is kept when it is clear of the captions and inside the safe band", () => {
    expect(motionGraphicInsertPlacement({ defaultCenterY: 50, box: { top: 40, bottom: 60 }, captions: { top: 66, bottom: 78 }, safe })).toBe(50);
    expect(motionGraphicInsertPlacement({ defaultCenterY: 50, box: { top: 40, bottom: 60 }, captions: null, safe })).toBe(50);
  });

  test("over bottom captions it moves up the least distance: its box ends a gap above them", () => {
    const centerY = motionGraphicInsertPlacement({ defaultCenterY: 68, box: { top: 58, bottom: 78 }, captions: { top: 66, bottom: 78 }, safe });
    expect(centerY).toBeCloseTo(68 - (78 - (66 - MOTION_GRAPHIC_CAPTION_GAP_PCT)), 1);
  });

  test("under top captions it moves down below them", () => {
    const centerY = motionGraphicInsertPlacement({ defaultCenterY: 24, box: { top: 18, bottom: 30 }, captions: { top: 16, bottom: 24 }, safe });
    expect(centerY).toBeCloseTo(24 + (24 + MOTION_GRAPHIC_CAPTION_GAP_PCT - 18), 1);
  });

  test("a box past the safe band is pulled into it; an asymmetric box keeps its offset from the centre", () => {
    expect(motionGraphicInsertPlacement({ defaultCenterY: 68, box: { top: 50, bottom: 87 }, captions: null, safe })).toBeCloseTo(61);
    // Pulled up into the band clears captions sitting low in the frame without a second move.
    expect(motionGraphicInsertPlacement({ defaultCenterY: 68, box: { top: 60, bottom: 86 }, captions: { top: 82, bottom: 90 }, safe })).toBeCloseTo(62);
  });

  test("when no place clears the captions inside the safe band, the nearest place inside the band wins", () => {
    // 50% tall: above the captions leaves the band, below them too.
    expect(motionGraphicInsertPlacement({ defaultCenterY: 50, box: { top: 25, bottom: 75 }, captions: { top: 45, bottom: 55 }, safe })).toBe(50);
    expect(motionGraphicInsertPlacement({ defaultCenterY: 60, box: { top: 35, bottom: 85 }, captions: { top: 45, bottom: 55 }, safe })).toBeCloseTo(55);
    // Taller than the band: centred on it.
    expect(motionGraphicInsertPlacement({ defaultCenterY: 50, box: { top: 10, bottom: 90 }, captions: null, safe })).toBeCloseTo(47.5);
  });

  test("the 9:16 band is what TikTok, Reels and Shorts all leave clear; other frames keep the policy's bottom fifth", () => {
    const portrait = platformSafeBand("9:16");
    expect(portrait.top).toBeCloseTo(0.1386, 3);
    expect(portrait.bottom).toBeCloseTo(0.725, 3);
    expect(platformSafeBand("1:1")).toEqual({ top: 0.15, bottom: 0.8 });
    expect(platformSafeBand("16:9")).toEqual({ top: 0.15, bottom: 0.8 });
  });

  // Every lower third, built for real, inserted over default Bold Pop captions on each target.
  const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
  const targets = [
    { aspect: "9:16", width: 1080, height: 1920 },
    { aspect: "1:1", width: 1080, height: 1080 },
    { aspect: "16:9", width: 1920, height: 1080 },
  ] as const;
  const lowerThirds = motionGraphicTemplates.filter((template) => template.family === "action-button" || template.family === "identity-label");
  test.each(lowerThirds.map((template) => [template.id, template] as const))("%s lands clear of default captions inside the safe band", (_id, template) => {
    for (const target of targets) {
      const canvas = { width: target.width, height: target.height };
      const inserted = newMotionGraphic({ id: "g", template, playheadSec: 0, clipDurationSec: 30 })!;
      const restBox = (centerY: number) => buildMotionGraphic({ ...inserted, centerY }, { canvas, measure, fromMs: 0, toMs: 4000, zBase: 0 })!.box;
      const pct = (box: { y1: number; y2: number }) => ({ top: (box.y1 / canvas.height) * 100, bottom: (box.y2 / canvas.height) * 100 });
      const captions = captionBandDuring([cue(0, 30)], [{ startSec: inserted.startSec, endSec: inserted.endSec }], canvas.height)!;
      const band = platformSafeBand(target.aspect);
      const safeBand = { top: band.top * 100, bottom: band.bottom * 100 };
      const centerY = motionGraphicInsertPlacement({ defaultCenterY: inserted.centerY, box: pct(restBox(inserted.centerY)), captions, safe: safeBand });
      const placed = pct(restBox(centerY));
      const where = `${template.id} ${target.aspect} at ${centerY}%`;
      expect({ where, clear: placed.bottom <= captions.top - MOTION_GRAPHIC_CAPTION_GAP_PCT + 0.02 || placed.top >= captions.bottom }).toEqual({ where, clear: true });
      expect({ where, inside: placed.top >= safeBand.top - 0.02 && placed.bottom <= safeBand.bottom + 0.02 }).toEqual({ where, inside: true });
    }
  });
});
