import { describe, expect, test } from "bun:test";
import { CAPTION_PRESETS, CAPTION_SCENE_NAMES, DEFAULT_CAPTION_PRESET, applyCaptionPresetLook, captionFontFace, getCaptionPresetById, type CaptionPreset } from "@narriflow/validators";
import type { BrandFontChoice } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { captionSceneCapabilities } from "@narriflow/caption-scene";
import {
  captionColourValue,
  captionCustomizeLayout,
  captionEffectOn,
  captionEffectPatch,
  captionEffectSwatch,
  captionElementPatch,
  captionElementShown,
  captionFontPatch,
  captionFontUploads,
  captionFontRowValue,
  captionLookName,
  captionLookReset,
  captionSelectedPresetId,
  sceneOutlinePatch,
  sceneShadowPatch,
  withLookOrigin,
  withHiddenElement,
  withSceneColour,
} from "./captions-panel-model";

/** A write as the Customize panel makes it: the origin is stamped before the patch. */
function edit(preset: CaptionPreset, patch: Partial<CaptionPreset>): CaptionPreset {
  return { ...withLookOrigin(preset), ...patch };
}

/** A catalogue preset as picking its card stores it (its look, the placement of the clip, its `presetId`). */
function picked(id: string, current: CaptionPreset = DEFAULT_CAPTION_PRESET): CaptionPreset {
  return applyCaptionPresetLook(current, getCaptionPresetById(id)!);
}

const labels = (layout: ReturnType<typeof captionCustomizeLayout>) => layout.colours.map((slot) => slot.label);

describe("Customize layout per preset kind (spec section 6)", () => {
  test("a classic preset shows every classic control and no Scene rows", () => {
    const layout = captionCustomizeLayout(picked("bold-pop"));
    expect(layout.kind).toBe("classic");
    expect(layout.fonts).toEqual([{ id: "text", label: "Font", templateFace: null, brand: true }]);
    expect(layout.caseChoice).toBe("classic");
    expect(layout.letterSpacing).toBe(true);
    expect(layout.emphasis).toBe(false);
    expect(layout.emphasisSize).toBe(false);
    expect(labels(layout)).toEqual(["Text", "Active word", "Outline"]);
    expect(layout.effects).toEqual(["outline", "shadow", "outerOutline", "backdrop", "pill", "glow", "activeGlow"]);
    expect(layout.elements).toEqual([]);
    expect(layout.words).toEqual({ min: 1, max: 5 });
    expect(layout.curve).toBe(false);
    expect(layout.animation).toBe(true);
  });

  test("a Dynamic Style with a hero: both fonts, emphasis, its block's effects, 2–5 words, curve where it has no tiles", () => {
    const layout = captionCustomizeLayout(picked("headline"));
    expect(layout.kind).toBe("dynamic");
    expect(layout.fonts.map((row) => [row.id, row.label, row.brand])).toEqual([["text", "Text font", true], ["hero", "Hero font", false]]);
    expect(layout.fonts[1]!.templateFace).toBe("Inter");
    expect(layout.emphasis).toBe(true);
    expect(layout.emphasisSize).toBe(true);
    expect(layout.letterSpacing).toBe(false);
    expect(labels(layout)[0]).toBe("Text");
    expect(labels(layout)).toContain("Hero");
    // No pill, backdrop or second outline: a block does not draw them.
    expect(layout.effects).toEqual(["outline", "shadow", "glow"]);
    expect(layout.words).toEqual({ min: 2, max: 5 });
    expect(layout.curve).toBe(true);
    expect(layout.animation).toBe(true);
  });

  test("a Dynamic Style without a hero (Cutout) has no hero font, emphasis or hero colour, and tiles do not curve", () => {
    const layout = captionCustomizeLayout(picked("cutout"));
    expect(layout.fonts.map((row) => row.id)).toEqual(["text"]);
    expect(layout.emphasis).toBe(false);
    expect(layout.emphasisSize).toBe(false);
    expect(labels(layout)).not.toContain("Hero");
    expect(layout.curve).toBe(false);
  });

  test("a Dynamic Style offers its decorations and hero gradient as elements; tiles are not offered", () => {
    expect(captionCustomizeLayout(picked("marker")).elements).toEqual([{ id: "underline", label: "Underline" }]);
    expect(captionCustomizeLayout(picked("stack")).elements).toEqual([{ id: "stars", label: "Stars" }]);
    expect(captionCustomizeLayout(picked("headline")).elements).toEqual([{ id: "gradient", label: "Hero gradient" }]);
    for (const id of ["cutout", "editorial", "groove", "arc"]) expect(captionCustomizeLayout(picked(id)).elements).toEqual([]);
    // No inert controls: Stack's accent colours only its stars, and Headline's gradient draws only in its own hero colour.
    expect(labels(captionCustomizeLayout(picked("stack")))).toContain("Accent");
    expect(labels(captionCustomizeLayout({ ...picked("stack"), dynamicHidden: ["stars"] }))).not.toContain("Accent");
    expect(captionCustomizeLayout({ ...picked("headline"), dynamicHidden: ["gradient"] }).elements).toEqual([{ id: "gradient", label: "Hero gradient" }]);
    expect(captionCustomizeLayout({ ...picked("headline"), highlightColor: "#FF0000" }).elements).toEqual([]);
  });

  test("a tagged Scene Style follows its capabilities: face groups, Auto case, labelled and extra colours, outline and shadow, elements", () => {
    const capabilities = captionSceneCapabilities("signal")!;
    const layout = captionCustomizeLayout(picked("signal"));
    expect(layout.kind).toBe("scene");
    expect(layout.fonts.map((row) => [row.id, row.label, row.templateFace, row.brand])).toEqual(
      capabilities.faces.map((group) => [group.id, group.label, group.faces[0], group.id === "text"]),
    );
    expect(layout.caseChoice).toBe("scene");
    expect(layout.letterSpacing).toBe(false);
    expect(labels(layout)).toEqual([
      capabilities.colours.primary,
      capabilities.colours.highlight,
      capabilities.colours.accent,
      ...(capabilities.extraColours ?? []).map((extra) => extra.label),
    ]);
    expect(layout.effects).toEqual(["sceneOutline", "sceneShadow"]);
    expect(layout.elements).toEqual(capabilities.elements);
    expect(layout.words).toEqual({ min: 1, max: 5 });
    expect(layout.animation).toBe(false);
    expect(layout.curve).toBe(false);
  });

  test("a locked control is hidden: Hollow's outline is the design", () => {
    expect(captionSceneCapabilities("hollow")!.locks).toContain("outline");
    expect(captionCustomizeLayout(picked("hollow")).effects).toEqual(["sceneShadow"]);
  });

  test("Bulletin's shadow slot is a colour with its own label", () => {
    const layout = captionCustomizeLayout(picked("bulletin"));
    expect(layout.colours).toContainEqual({ kind: "field", field: "shadowColor", label: "Plate shadow" });
  });

  // Any style the waves have not tagged yet; skipped once every style declares capabilities.
  const untagged = CAPTION_SCENE_NAMES.find((name) => captionSceneCapabilities(name) === null);
  test.skipIf(untagged === undefined)("a Scene Style without capabilities keeps today's controls", () => {
    const layout = captionCustomizeLayout(picked(untagged!));
    expect(layout.fonts).toEqual([]);
    expect(layout.caseChoice).toBeNull();
    expect(layout.effects).toEqual([]);
    expect(layout.elements).toEqual([]);
    expect(layout.words).toBeNull();
    expect(layout.animation).toBe(false);
    expect(labels(layout)).toEqual(["Text", "Hero", "Accent"]);
  });
});

describe("Scene Look values", () => {
  test("hidden elements stay sorted and unique, and absent when none is hidden", () => {
    expect(withHiddenElement(undefined, "scan", false)).toEqual(["scan"]);
    expect(withHiddenElement(["scan"], "cursor", false)).toEqual(["cursor", "scan"]);
    expect(withHiddenElement(["cursor", "scan"], "cursor", false)).toEqual(["cursor", "scan"]);
    expect(withHiddenElement(["cursor"], "cursor", true)).toBeUndefined();
  });

  test("an Elements switch writes the list its kind reads: dynamicHidden on a Dynamic Style, sceneHidden on a Scene Style", () => {
    const stack = picked("stack");
    expect(captionElementShown(stack, "stars")).toBe(true);
    expect(captionElementPatch(stack, "stars", false)).toEqual({ dynamicHidden: ["stars"] });
    const hidden = edit(stack, captionElementPatch(stack, "stars", false));
    expect(captionElementShown(hidden, "stars")).toBe(false);
    expect(captionElementPatch(hidden, "stars", true)).toEqual({ dynamicHidden: undefined });
    const signal = picked("signal");
    expect(captionElementPatch(signal, "scan", false)).toEqual({ sceneHidden: ["scan"] });
    expect(captionElementShown({ ...signal, dynamicHidden: ["scan"] }, "scan")).toBe(true);
  });

  test("an extra colour back at the template's own is unset, and an empty record absent", () => {
    expect(withSceneColour(undefined, "keyline", "#112233", "#000000")).toEqual({ keyline: "#112233" });
    expect(withSceneColour({ keyline: "#112233" }, "keyline", "#000000", "#000000")).toBeUndefined();
    const preset = picked("trail");
    const extra = captionCustomizeLayout(preset).colours.find((slot) => slot.kind === "extra")!;
    expect(captionColourValue(preset, extra)).toBe(extra.kind === "extra" ? extra.fallback : "");
  });

  test("a Scene font row shows the template face until one is chosen; the template face is stored as unset", () => {
    const preset = picked("signal");
    const [text, hero] = captionCustomizeLayout(preset).fonts;
    expect(captionFontRowValue(preset, text!)).toEqual({ face: text!.templateFace, upload: null });
    expect(captionFontPatch(preset, text!, { kind: "face", face: "Anton" })).toEqual({ fontAsset: null, sceneFontName: "Anton" });
    expect(captionFontPatch(preset, text!, { kind: "face", face: text!.templateFace! })).toEqual({ fontAsset: null, sceneFontName: undefined });
    expect(captionFontPatch(preset, hero!, { kind: "face", face: hero!.templateFace! })).toEqual({ heroFontName: undefined });
    const upload = { kind: "brand_font", id: "00000000-0000-4000-8000-000000000000", fingerprint: "f".repeat(64) } as const;
    // An upload takes the template's text face as its fallback, so the chosen catalogue face is cleared.
    expect(captionFontPatch({ ...preset, sceneFontName: "Anton" }, text!, { kind: "upload", upload })).toEqual({ fontAsset: upload, sceneFontName: undefined });
  });
});

describe("Selected card, header and Reset", () => {
  test("a picked preset has nothing to reset and names its card", () => {
    const preset = picked("signal");
    expect(preset.presetId).toBe("signal");
    expect(captionLookReset(preset)).toBeNull();
    expect(captionSelectedPresetId(preset)).toBe("signal");
    expect(captionLookName(preset)).toBe(getCaptionPresetById("signal")!.name);
  });

  test("a customised look keeps its card, and Reset restores every look field while keeping placement, display and emojis", () => {
    const base = picked("signal", { ...DEFAULT_CAPTION_PRESET, positionY: 30, visible: false, emojis: true });
    const edited: CaptionPreset = { ...base, fontSize: base.fontSize + 20, sceneHidden: ["scan"], sceneColours: { "split-left": "#123456" }, sceneShadow: "glow", sceneFontName: "Anton" };
    expect(captionSelectedPresetId(edited)).toBe("signal");
    const reset = captionLookReset(edited)!;
    expect(reset).not.toBeNull();
    expect(reset.fontSize).toBe(base.fontSize);
    expect(reset.sceneHidden).toBeUndefined();
    expect(reset.sceneColours).toBeUndefined();
    expect(reset.sceneShadow).toBeUndefined();
    expect(reset.sceneFontName).toBeUndefined();
    expect(reset.positionY).toBe(30);
    expect(reset.visible).toBe(false);
    expect(reset.emojis).toBe(true);
    expect(reset.presetId).toBe("signal");
    expect(captionLookReset(reset)).toBeNull();
  });

  test("a hidden Dynamic element is a look change: the card stays, Reset shows it again, showing it again needs no Reset", () => {
    const base = picked("marker", { ...DEFAULT_CAPTION_PRESET, positionY: 40 });
    const hidden = edit(base, captionElementPatch(base, "underline", false));
    expect(hidden.dynamicHidden).toEqual(["underline"]);
    expect(captionSelectedPresetId(hidden)).toBe("marker");
    const reset = captionLookReset(hidden)!;
    expect(reset).not.toBeNull();
    expect(reset.dynamicHidden).toBeUndefined();
    expect(reset.positionY).toBe(40);
    expect(captionLookReset(edit(hidden, captionElementPatch(hidden, "underline", true)))).toBeNull();
  });

  test("a move or a display toggle is not a look change", () => {
    const preset = picked("bold-pop");
    expect(captionLookReset({ ...preset, positionX: 20, positionY: 20, punctuation: false })).toBeNull();
  });

  test("a look that never had a card picked (pipeline default, brand template) keeps its card, name and Reset through a panel edit", () => {
    for (const id of ["bold-pop", "headline", "signal"]) {
      const { presetId: _presetId, ...unpicked } = picked(id);
      expect(captionSelectedPresetId(unpicked)).toBe(id);
      expect(captionLookReset(unpicked)).toBeNull();
      const edited = edit(unpicked, { fontSize: unpicked.fontSize + 7 });
      expect(edited.presetId).toBe(id as NonNullable<CaptionPreset["presetId"]>);
      expect(captionSelectedPresetId(edited)).toBe(id);
      expect(captionLookName(edited)).toBe(getCaptionPresetById(id)!.name);
      expect(captionLookReset(edited)).not.toBeNull();
      expect(captionLookReset(captionLookReset(edited)!)).toBeNull();
    }
  });

  test("a look already changed without a presetId has no origin to stamp", () => {
    const { presetId: _presetId, ...unpicked } = picked("bold-pop");
    const changed = { ...unpicked, fontSize: unpicked.fontSize + 7 };
    expect(withLookOrigin(changed)).toBe(changed);
    expect(captionSelectedPresetId(changed)).toBeNull();
    expect(captionLookName(changed)).toBe("Custom style");
  });

  test("a presetId of another kind names nothing", () => {
    const preset = { ...picked("signal"), presetId: "bold-pop" as const, fontSize: 99 };
    expect(captionSelectedPresetId(preset)).toBeNull();
    expect(captionLookName(preset)).toBe("Signal");
  });
});

describe("Effects: off and on again is no look change (no Reset)", () => {
  const switched = CAPTION_PRESETS.filter((named) => !named.preset.scene);

  test("every classic and Dynamic effect of every preset, flipped twice, returns to the preset", () => {
    for (const named of switched) {
      for (const effect of captionCustomizeLayout(named.preset).effects) {
        if (effect === "sceneOutline" || effect === "sceneShadow") continue;
        const base = picked(named.id);
        const once = edit(base, captionEffectPatch(base, effect, !captionEffectOn(base, effect)));
        expect(captionEffectOn(once, effect)).toBe(!captionEffectOn(base, effect));
        const twice = edit(once, captionEffectPatch(once, effect, !captionEffectOn(once, effect)));
        expect({ preset: named.id, effect, reset: captionLookReset(twice) }).toEqual({ preset: named.id, effect, reset: null });
      }
    }
  });

  test("the same round trip on a look that never had its card picked", () => {
    for (const named of switched) {
      for (const effect of captionCustomizeLayout(named.preset).effects) {
        if (effect === "sceneOutline" || effect === "sceneShadow") continue;
        const { presetId: _presetId, ...base } = picked(named.id);
        const once = edit(base, captionEffectPatch(base, effect, !captionEffectOn(base, effect)));
        const twice = edit(once, captionEffectPatch(once, effect, !captionEffectOn(once, effect)));
        expect({ preset: named.id, effect, reset: captionLookReset(twice) }).toEqual({ preset: named.id, effect, reset: null });
      }
    }
  });

  test("both glows off, then on again, bring back the preset's shared intensity", () => {
    const both = CAPTION_PRESETS.find((named) => named.preset.glowColor && named.preset.highlightGlowColor && named.preset.glowIntensity !== undefined)!;
    let preset = picked(both.id);
    for (const [effect, on] of [["glow", false], ["activeGlow", false], ["glow", true], ["activeGlow", true]] as const) {
      preset = edit(preset, captionEffectPatch(preset, effect, on));
    }
    expect(preset.glowIntensity).toBe(both.preset.glowIntensity!);
    expect(captionLookReset(preset)).toBeNull();
  });

  test("switching a glow off clears the intensity only when the other glow is off too", () => {
    const preset = { ...picked("bold-pop"), glowColor: "#FF2BD6", highlightGlowColor: "#22E4FF", glowIntensity: 10 };
    expect(captionEffectPatch(preset, "glow", false)).toEqual({ glowColor: undefined });
    expect(captionEffectPatch({ ...preset, highlightGlowColor: undefined }, "glow", false)).toEqual({ glowColor: undefined, glowIntensity: undefined });
  });

  test("a Scene outline colour chosen under Custom goes back to the template's when the row returns to Template", () => {
    const base = picked("signal");
    const layout = captionCustomizeLayout(base);
    const custom = edit(base, sceneOutlinePatch(base, layout, "custom"));
    const coloured = edit(custom, { outlineColor: "#123456" });
    const off = edit(coloured, sceneOutlinePatch(coloured, layout, "off"));
    const template = edit(off, sceneOutlinePatch(off, layout, "template"));
    expect(template.outlineColor).toBe(base.outlineColor);
    expect(captionLookReset(template)).toBeNull();
  });

  test("a Scene shadow colour chosen for a custom shadow goes back to the template's when the row returns to Template", () => {
    const base = picked("signal");
    const layout = captionCustomizeLayout(base);
    expect(captionEffectSwatch(layout, "shadowColor")).toBe(true);
    const glow = edit(base, { ...sceneShadowPatch(base, layout, "glow"), shadowColor: "#123456" });
    const template = edit(glow, sceneShadowPatch(glow, layout, "template"));
    expect(template.shadowColor).toBe(base.shadowColor);
    expect(captionLookReset(template)).toBeNull();
  });

  test("Bulletin's shadow colour is a Colors slot: no Shadow swatch, and Template keeps the colour picked in Colors", () => {
    const base = picked("bulletin");
    const layout = captionCustomizeLayout(base);
    expect(captionEffectSwatch(layout, "shadowColor")).toBe(false);
    const coloured = edit(base, { shadowColor: "#123456", sceneShadow: "hard" });
    expect(sceneShadowPatch(coloured, layout, "template")).toEqual({ sceneShadow: undefined });
  });

  test("the classic outline colour sits in Colors, so its effect row has no swatch; a Dynamic Style's has one", () => {
    expect(captionEffectSwatch(captionCustomizeLayout(picked("bold-pop")), "outlineColor")).toBe(false);
    expect(captionEffectSwatch(captionCustomizeLayout(picked("headline")), "outlineColor")).toBe(true);
  });
});

describe("Brand fonts in the font menu (plan gating)", () => {
  const font: BrandFontChoice = {
    id: "10000000-0000-4000-8000-000000000003",
    family: "My uploaded font",
    style: "Regular",
    weight: 400,
    fingerprint: "a".repeat(64),
    accessUrl: "https://storage.example.test/font.ttf",
    face: captionFontFace("Anton"),
  };

  test("paid users can pick an available uploaded face", () => {
    expect(captionFontUploads({ fonts: [font], requirement: null }, true)).toEqual([font]);
  });

  test("Free users get no selectable upload (the menu shows the upgrade notice instead)", () => {
    expect(captionFontUploads({ fonts: [font], requirement: "Custom fonts need the Creator plan." }, true)).toEqual([]);
  });

  test("deleted and missing fonts stay out of new selections", () => {
    const deleted = { ...font, insertable: false };
    const fileGone = { ...font, id: "10000000-0000-4000-8000-000000000004", accessUrl: null };
    const unmeasured = { ...font, id: "10000000-0000-4000-8000-000000000005", face: null };
    expect(captionFontUploads({ fonts: [deleted, fileGone, unmeasured, font], requirement: null }, true)).toEqual([font]);
  });

  test("a row that takes no uploads (a hero face) offers none", () => {
    expect(captionFontUploads({ fonts: [font], requirement: null }, false)).toEqual([]);
  });
});
