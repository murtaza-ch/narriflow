import { describe, expect, test } from "bun:test";
import {
  CAPTION_DYNAMIC_STYLES,
  CAPTION_PRESET_GROUPS,
  CAPTION_SCENES,
  CAPTION_SCENE_NAMES,
  captionSceneDefaultPositionY,
  CAPTION_CATALOG_PRESET_IDS,
  CAPTION_PRESETS,
  DEFAULT_CAPTION_PRESET,
  applyCaptionPresetLook,
  applyCaptionTemplate,
  applyCaptionTextTransform,
  captionBlockAnimation,
  captionPresetIdSchema,
  captionPresetSchema,
  captionPresetsEqual,
  formatCaptionWord,
  getCaptionPresetById,
  matchCaptionPreset,
  CAPTION_MOTIONS,
  captionBlockPaintLayers,
  captionStyleCurves,
} from ".";

describe("captionPresetSchema defaults", () => {
  test("the schema defaults are the Bold Pop preset", () => {
    const boldPop = CAPTION_PRESETS.find((named) => named.id === "bold-pop")!;
    expect(captionPresetSchema.parse({})).toEqual(boldPop.preset);
    expect(DEFAULT_CAPTION_PRESET).toEqual(boldPop.preset);
  });

  test("visible and punctuation default to absent (shown / kept)", () => {
    const parsed = captionPresetSchema.parse({});
    expect(parsed.visible).toBeUndefined();
    expect(parsed.punctuation).toBeUndefined();
  });

  test("rejects fonts outside the vendored catalog and retired shapes", () => {
    expect(captionPresetSchema.safeParse({ fontName: "Impact" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ shadow: 1 }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ animation: "word-by-word" }).success).toBe(false);
  });
});

describe("caption preset catalog", () => {
  test("has 140 presets with unique ids and names, the Dynamic group first and the Motion group after it", () => {
    expect(CAPTION_PRESETS).toHaveLength(140);
    expect(new Set(CAPTION_PRESETS.map((named) => named.id)).size).toBe(140);
    expect(new Set(CAPTION_PRESETS.map((named) => named.name)).size).toBe(140);
    expect(CAPTION_PRESET_GROUPS.slice(0, 2)).toEqual(["Dynamic", "Motion"]);
    expect(CAPTION_PRESETS[0]!.group).toBe("Dynamic");
    expect(CAPTION_PRESETS.filter((named) => named.group === "Motion")).toHaveLength(109);
    for (const group of CAPTION_PRESET_GROUPS.filter((name) => name !== "Dynamic" && name !== "Motion")) {
      expect(CAPTION_PRESETS.filter((named) => named.group === group)).toHaveLength(6);
    }
  });

  test("Motion group presets, and only they, set a Scene Style named by their id", () => {
    const motion = CAPTION_PRESETS.filter((named) => named.group === "Motion");
    expect(motion.map((named) => named.id)).toEqual([...CAPTION_SCENE_NAMES]);
    for (const named of CAPTION_PRESETS) expect(named.preset.scene !== undefined).toBe(named.group === "Motion");
    for (const named of motion) {
      const meta = CAPTION_SCENES[named.preset.scene!];
      expect(named.preset.scene).toBe(named.id);
      expect(named.preset.dynamic).toBeUndefined();
      expect(named.name).toBe(meta.name);
      expect(named.preset.fontSize).toBe(meta.bodyPx);
      expect(named.preset.primaryColor).toBe(meta.colours.primary);
      expect(named.preset.highlightColor).toBe(meta.colours.highlight);
      expect(named.preset.wordsPerCue).toBe(meta.wordsPerCue);
      expect(captionSceneDefaultPositionY(named.preset.scene!)).toBeCloseTo((meta.anchorLineY / 1920) * 100, 2);
    }
  });

  test("a preset is a Dynamic Style or a Scene Style, never both", () => {
    expect(captionPresetSchema.safeParse({ scene: "reveal", dynamic: "headline" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ scene: "reveal" }).success).toBe(true);
    expect(captionPresetSchema.safeParse({ scene: "nope" }).success).toBe(false);
  });

  test("applying a Scene Style keeps the user's placement and matching finds it again", () => {
    const reveal = getCaptionPresetById("reveal")!;
    const placed = applyCaptionPresetLook({ ...DEFAULT_CAPTION_PRESET, positionX: 30, positionY: 40, visible: false }, reveal);
    expect(placed).toMatchObject({ scene: "reveal", positionX: 30, positionY: 40, visible: false });
    expect(matchCaptionPreset(placed)?.id).toBe("reveal");
    expect(matchCaptionPreset({ ...placed, primaryColor: "#123456" })).toBeUndefined();
  });

  test("Dynamic group presets, and only they, set a Dynamic Style", () => {
    const dynamic = CAPTION_PRESETS.filter((named) => named.group === "Dynamic");
    expect(dynamic.map((named) => named.id)).toEqual(["headline", "editorial", "cutout", "marker", "stack", "groove", "arc"]);
    for (const named of CAPTION_PRESETS) {
      expect(named.preset.dynamic !== undefined).toBe(named.group === "Dynamic");
    }
    for (const named of dynamic) {
      const style = CAPTION_DYNAMIC_STYLES[named.preset.dynamic!];
      // The catalog motion drives the block itself rather than falling back.
      expect(captionBlockAnimation(named.preset, style)).toBe(named.preset.animation);
      expect(named.preset.wordsPerCue).toBeGreaterThanOrEqual(2);
      expect(named.preset.wordsPerCue).toBeLessThanOrEqual(5);
    }
  });

  test("Headline follows the section 6 catalog row", () => {
    const headline = CAPTION_PRESETS.find((named) => named.id === "headline")!.preset;
    expect(headline).toMatchObject({
      dynamic: "headline", fontName: "Inter SemiBold", fontSize: 80, textTransform: "none",
      primaryColor: "#FFFFFF", highlightColor: "#36B780", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
    });
    const style = CAPTION_DYNAMIC_STYLES.headline;
    expect(style.roles.minor.sizeEm).toBe(style.roles.body.sizeEm);
    // Ticket 06b: an all-caps hero caps at 3.0 S.
    expect(style.heroFill).toEqual({ widthFraction: 0.8, minEm: 2.2, maxEm: 3.4, maxEmCaps: 3 });
    expect(style.roles.hero).toMatchObject({ font: "hero", letterSpacing: -0.03, transform: "none", colour: "highlight" });
    expect(style.heroFontName).toBe("Inter");
    expect(style.rowGapEm).toBe(0.04);
    // Strengthened in ticket 05 for white support words on bright frames (black 85%, CSS blur 12 px at S).
    expect(style.softShadow).toEqual([{ offsetYEm: 0.03, blurEm: 0.075, opacity: 0.85 }]);
    // Phase 2: the hero runs from light mint at its top to the hero green at its bottom.
    expect(style.gradient).toEqual({ top: "#A5EBC5", bottom: "#36B780" });
  });

  test("Editorial, Cutout, Marker, Stack, Groove and Arc follow the section 6 catalog rows", () => {
    const preset = (id: string) => CAPTION_PRESETS.find((named) => named.id === id)!.preset;
    const S = (id: string) => preset(id).fontSize;

    const editorial = CAPTION_DYNAMIC_STYLES.editorial;
    expect(preset("editorial")).toMatchObject({ dynamic: "editorial", fontName: "Inter SemiBold", fontSize: 68, primaryColor: "#F6EFE4", highlightColor: "#F6EFE4", outlineWidth: 0, animation: "slide", wordsPerCue: 4 });
    expect(editorial.defaultMotion).toBe("slide");
    // Ticket 06b: minor 52 px white sans, body 68 px cream serif, hero 2.2 S (149.6 px) lowercase serif.
    expect(editorial.roles.minor.sizeEm * S("editorial")).toBeCloseTo(52, 9);
    expect(editorial.roles.minor.colour).toBe("#FFFFFF");
    expect(editorial.roles.body).toMatchObject({ font: "hero", sizeEm: 1, colour: "primary" });
    expect(editorial.roles.hero).toMatchObject({ font: "hero", sizeEm: 2.2, transform: "lowercase", colour: "highlight" });
    expect(editorial.heroFontName).toBe("Instrument Serif");
    expect(editorial.staggerEm).toBe(0.6);
    expect(editorial.rowGapEm).toBe(0.1);

    const cutout = CAPTION_DYNAMIC_STYLES.cutout;
    // Ticket 06b: Anton at S = 105, so a 5-word row ("AND I KEEP IT SHORT") spans 81% of the frame.
    expect(preset("cutout")).toMatchObject({ dynamic: "cutout", fontName: "Anton", fontSize: 105, textTransform: "uppercase", primaryColor: "#F5923E", animation: "drop", wordsPerCue: 5 });
    expect(cutout.heroFontName).toBe("Anton");
    expect(cutout.layout).toBe("row");
    expect(cutout.emphasis).toBe("never");
    expect(cutout.accentColor).toBe("#F4B6D2");
    expect(cutout.tile).toEqual({
      // Ticket 06b: tile colour by letter count, not by role.
      fill: "#16161A",
      short: { maxLetters: 2, fill: "accent", ink: "#16161A" },
      tiltsDeg: [-2, 1.5, -1, 2],
      // Ticket 05b: taller, rounder tiles read closer to reference 05 on the bright frame.
      radiusEm: 0.1, padXEm: 0.16, padYEm: 0.12, gapEm: 0.08, shadowEm: 3 / 84,
    });
    expect(cutout.roles.minor.colour).toBe("primary");

    const marker = CAPTION_DYNAMIC_STYLES.marker;
    // Ticket 06b: Inter SemiBold support at 52 px under the 120 px Poppins ExtraBold hero (rule 2).
    expect(preset("marker")).toMatchObject({ dynamic: "marker", fontName: "Inter SemiBold", fontSize: 52, textTransform: "lowercase", primaryColor: "#FFFFFF", highlightColor: "#FFD248", animation: "slide", wordsPerCue: 4 });
    expect(marker.defaultMotion).toBe("slide");
    expect(marker).toMatchObject({ layout: "stack", align: "left", leftGuidePct: 8, rowGapEm: 0.14, heroColours: ["highlight", "accent"], accentColor: "#EF8DB9", heroFontName: "Poppins" });
    expect(marker.roles.hero.sizeEm * S("marker")).toBeCloseTo(120, 9);
    expect(marker.decorations).toEqual(["underline"]);

    const stack = CAPTION_DYNAMIC_STYLES.stack;
    // Ticket 06b: support words in Inter Regular, as reference 08's light rows.
    expect(preset("stack")).toMatchObject({ dynamic: "stack", fontName: "Inter Regular", fontSize: 64, textTransform: "lowercase", primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", animation: "slide", wordsPerCue: 4 });
    expect(stack).toMatchObject({ layout: "stack", align: "center", rowGapEm: 0.04, heroFontName: "Inter" });
    // Ticket 05b: S = 64 and the hero 2.4 S (153.6 px), so support words read at reference 08's share of the hero.
    expect(stack.roles.hero.sizeEm * S("stack")).toBeCloseTo(153.6, 9);
    // Phase 2: stars in the accent colour, white by default.
    expect(stack).toMatchObject({ decorations: ["stars"], accentColor: "#FFFFFF" });

    const groove = CAPTION_DYNAMIC_STYLES.groove;
    // Later catalog addition: DM Serif Display caps (80 px since ticket 06b) around a 176 px capitalised Caprasimo hero in pink.
    expect(preset("groove")).toMatchObject({ dynamic: "groove", fontName: "DM Serif Display", fontSize: 80, textTransform: "uppercase", primaryColor: "#FFFFFF", highlightColor: "#F59ABB", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4 });
    expect(groove).toMatchObject({ layout: "stack", align: "center", heroFontName: "Caprasimo", defaultMotion: "slide" });
    expect(groove.roles.hero).toMatchObject({ font: "hero", transform: "capitalize", colour: "highlight" });
    expect(groove.roles.hero.sizeEm * S("groove")).toBeCloseTo(176, 9);
    expect(groove.rowGapEm * S("groove")).toBeCloseTo(8, 9);

    const arc = CAPTION_DYNAMIC_STYLES.arc;
    // Later catalog addition (reference 14): cream DM Serif Display, sentence case, hero 2.2 S, every row curved at 0.55.
    expect(preset("arc")).toMatchObject({ dynamic: "arc", fontName: "DM Serif Display", fontSize: 64, textTransform: "none", primaryColor: "#F3E9C6", highlightColor: "#F3E9C6", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4, curve: 0.55 });
    expect(arc).toMatchObject({ layout: "stack", align: "center", heroFontName: "DM Serif Display", rowGapEm: 0.04, staggerEm: 0, defaultMotion: "slide" });
    expect(arc.roles.hero).toMatchObject({ font: "hero", sizeEm: 2.2, transform: "none", colour: "highlight" });
    // Ticket 07: the single 70% shadow failed rule 5 on the bright frame; the small-text pair at 80% passes.
    expect(arc.softShadow).toEqual([{ offsetYEm: 0.04, blurEm: 0.12, opacity: 0.8 }, { offsetYEm: 0.01, blurEm: 0.04, opacity: 0.8 }]);
    // Curves keep opacity, blur and travel only, and the hero is the only blur (rule 6): slide, not blur.
    expect(CAPTION_MOTIONS.slide.word.some((frame) => frame.blurEm !== undefined)).toBe(false);
    // Only the catalog's Arc preset curves.
    for (const named of CAPTION_PRESETS) expect(named.preset.curve).toBe(named.id === "arc" ? 0.55 : undefined);

    // Rule 1: the hero is at least 2.2 times the body size (Cutout has no hero).
    for (const style of [CAPTION_DYNAMIC_STYLES.headline, editorial, marker, stack, groove, arc]) {
      expect(Math.min(style.roles.hero.sizeEm, style.heroFill?.minEm ?? Infinity) / style.roles.body.sizeEm).toBeGreaterThanOrEqual(2.2 - 1e-9);
    }
    // Only Editorial shrinks minor words; the others draw them at body size (ticket 02).
    for (const style of [CAPTION_DYNAMIC_STYLES.headline, marker, stack, cutout, groove, arc]) expect(style.roles.minor.sizeEm).toBe(style.roles.body.sizeEm);
    // Styles without an outline carry a soft shadow on every word (rule 5); Cutout's tiles carry their own.
    for (const id of ["headline", "editorial", "marker", "stack", "groove", "arc"]) {
      expect(preset(id)).toMatchObject({ outlineWidth: 0, shadow: "soft" });
      expect(CAPTION_DYNAMIC_STYLES[id as "headline"].softShadow!.length).toBeGreaterThan(0);
    }
  });

  test("dynamic preset fields are optional and range-checked", () => {
    const parsed = captionPresetSchema.parse({});
    for (const key of ["dynamic", "heroFontName", "accentColor", "emphasisScale", "curve"] as const) {
      expect(parsed[key]).toBeUndefined();
    }
    expect(captionPresetSchema.safeParse({ dynamic: "headline", heroFontName: "Anton", accentColor: "#112233", emphasisScale: 1.2, curve: -0.5 }).success).toBe(true);
    expect(captionPresetSchema.safeParse({ dynamic: "nope" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ heroFontName: "Impact" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ emphasisScale: 0.6 }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ emphasisScale: 1.5 }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ curve: 1.1 }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ accentColor: "red" }).success).toBe(false);
  });

  test("equality and matching see the dynamic fields", () => {
    const headline = CAPTION_PRESETS.find((named) => named.id === "headline")!;
    expect(captionPresetsEqual(headline.preset, { ...headline.preset })).toBe(true);
    expect(captionPresetsEqual(headline.preset, { ...headline.preset, heroFontName: "Anton" })).toBe(false);
    expect(captionPresetsEqual(headline.preset, { ...headline.preset, curve: 0.3 })).toBe(false);
    expect(matchCaptionPreset({ ...headline.preset, positionY: 40 })?.id).toBe("headline");
    expect(matchCaptionPreset({ ...headline.preset, emphasisScale: 1.2 })).toBeUndefined();
    expect(matchCaptionPreset({ ...headline.preset, dynamic: undefined })).toBeUndefined();
    const boldPop = CAPTION_PRESETS.find((named) => named.id === "bold-pop")!;
    expect(applyCaptionPresetLook({ ...headline.preset, positionY: 40 }, boldPop)).toEqual({ ...boldPop.preset, positionY: 40, presetId: "bold-pop" });
  });

  test("keeps the classic presets by id so stored references stay valid", () => {
    for (const id of ["karaoke", "highlighter", "frosted-glass", "street", "electric"]) {
      expect(captionPresetIdSchema.safeParse(id).success).toBe(true);
    }
  });

  test("every preset is in canonical parsed form", () => {
    for (const named of CAPTION_PRESETS) {
      expect(captionPresetSchema.parse(named.preset)).toEqual(named.preset);
    }
  });

  test("matchCaptionPreset recognises each preset and ignores placement", () => {
    for (const named of CAPTION_PRESETS) {
      expect(matchCaptionPreset(named.preset)?.id).toBe(named.id);
      const placed = {
        ...named.preset, position: "top" as const, positionX: 30, positionY: 40, emojis: true,
        emojiPalette: { a: "#59f0d2", b: "#1a1a1a", c: "#fff3d6" }, emojiSize: 1.25 as const, emojiPosition: "below" as const, emojiSticker: false, emojiTone: 3,
      };
      expect(matchCaptionPreset(placed)?.id).toBe(named.id);
    }
  });

  test("the emoji style fields parse, compare by value and carry across a look change", () => {
    const palette = { a: "#59f0d2", b: "#1a1a1a", c: "#fff3d6" };
    const styled = captionPresetSchema.parse({ emojis: true, emojiPalette: palette, emojiSize: 0.8, emojiPosition: "above", emojiSticker: false, emojiTone: 4 });
    expect(styled).toMatchObject({ emojis: true, emojiPalette: palette, emojiSize: 0.8, emojiPosition: "above", emojiSticker: false, emojiTone: 4 });
    // The Skin tone is 1 to 5; the default yellow is its absence.
    for (const tone of [0, 6, 2.5]) expect(captionPresetSchema.safeParse({ emojiTone: tone }).success).toBe(false);
    expect(captionPresetsEqual(styled, { ...styled, emojiTone: 5 })).toBe(false);
    expect(captionPresetsEqual(styled, { ...styled, emojiTone: undefined })).toBe(false);
    expect(captionPresetSchema.safeParse({ emojiSize: 1.1 }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ emojiPosition: "left" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ emojiPalette: { a: "#59f0d2", b: "#1a1a1a" } }).success).toBe(false);
    // A palette is compared by value, not by reference.
    expect(captionPresetsEqual(styled, { ...styled, emojiPalette: { ...palette } })).toBe(true);
    expect(captionPresetsEqual(styled, { ...styled, emojiPalette: { ...palette, b: "#000000" } })).toBe(false);
    expect(captionPresetsEqual(styled, { ...styled, emojiPalette: undefined })).toBe(false);
    expect(captionPresetsEqual({ ...styled, emojiPalette: undefined }, { ...styled, emojiPalette: undefined })).toBe(true);
    const neon = getCaptionPresetById("neon")!;
    expect(applyCaptionPresetLook(styled, neon)).toMatchObject({ emojis: true, emojiPalette: palette, emojiSize: 0.8, emojiPosition: "above", emojiSticker: false, emojiTone: 4 });
  });

  test("matchCaptionPreset stops matching once the look is edited", () => {
    const boldPop = CAPTION_PRESETS.find((named) => named.id === "bold-pop")!;
    expect(matchCaptionPreset({ ...boldPop.preset, fontSize: 90 })).toBeUndefined();
    expect(matchCaptionPreset({ ...boldPop.preset, glowColor: "#FF00FF" })).toBeUndefined();
  });

  test("applyCaptionPresetLook drops positionX when the horizontal anchor changes", () => {
    const marker = getCaptionPresetById("marker")!;
    const boldPop = getCaptionPresetById("bold-pop")!;
    const headline = getCaptionPresetById("headline")!;
    const draggedMarker = { ...marker.preset, positionX: 8, positionY: 40 };
    expect(applyCaptionPresetLook(draggedMarker, boldPop).positionX).toBeUndefined();
    expect(applyCaptionPresetLook(draggedMarker, boldPop).positionY).toBe(40);
    expect(applyCaptionPresetLook({ ...headline.preset, positionX: 50 }, marker).positionX).toBe(marker.preset.positionX);
    expect(applyCaptionPresetLook({ ...headline.preset, positionX: 30 }, boldPop).positionX).toBe(30);
  });

  test("applyCaptionPresetLook replaces the look and keeps placement and toggles", () => {
    const neon = CAPTION_PRESETS.find((named) => named.id === "neon")!;
    const current = { ...DEFAULT_CAPTION_PRESET, position: "top" as const, positionX: 41, positionY: 19, visible: false, punctuation: false };
    const applied = applyCaptionPresetLook(current, neon);
    expect(matchCaptionPreset(applied)?.id).toBe("neon");
    expect(applied).toMatchObject({ position: "top", positionX: 41, positionY: 19, visible: false, punctuation: false });
  });
});

describe("Scene Look fields", () => {
  const signal = getCaptionPresetById("signal")!;
  const look = {
    ...signal.preset,
    presetId: "signal" as const,
    sceneFontName: "Anton" as const,
    sceneOutlineWidth: 6,
    outlineColor: "#112233",
    sceneShadow: "glow" as const,
    sceneHidden: ["cursor", "scan"],
    sceneColours: { plate: "#AABBCC" },
  };

  test("the catalogue id list names exactly the catalogue presets", () => {
    expect([...CAPTION_CATALOG_PRESET_IDS].sort()).toEqual(CAPTION_PRESETS.map((named) => named.id).sort());
  });

  test("absent by default, so every stored preset keeps the template's own look", () => {
    for (const named of CAPTION_PRESETS) {
      for (const key of ["presetId", "sceneFontName", "sceneOutlineWidth", "sceneShadow", "sceneHidden", "sceneColours"] as const) {
        expect(named.preset[key]).toBeUndefined();
      }
    }
    expect(captionPresetSchema.parse({ scene: "signal" }).sceneHidden).toBeUndefined();
  });

  test("parse and reject", () => {
    expect(captionPresetSchema.parse(look)).toEqual(look);
    for (const bad of [
      { sceneHidden: [] },
      { sceneHidden: ["scan", "cursor"] },
      { sceneHidden: ["cursor", "cursor"] },
      { sceneHidden: ["Cursor"] },
      { sceneHidden: Array.from({ length: 33 }, (_, at) => `e${String(at).padStart(2, "0")}`) },
      { sceneColours: {} },
      { sceneColours: { plate: "red" } },
      { sceneColours: { Plate: "#FFFFFF" } },
      { sceneColours: Object.fromEntries(Array.from({ length: 13 }, (_, at) => [`c${at}`, "#FFFFFF"])) },
      { sceneOutlineWidth: 17 },
      { sceneOutlineWidth: 2.5 },
      { sceneShadow: "extrude" },
      { presetId: "brand_default" },
      { presetId: "nope" },
    ]) expect(captionPresetSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  test("captionPresetsEqual compares the hidden list and the colour record by value", () => {
    expect(captionPresetsEqual(look, { ...look, sceneHidden: [...look.sceneHidden], sceneColours: { ...look.sceneColours } })).toBe(true);
    expect(captionPresetsEqual(look, { ...look, sceneColours: { plate: "#aabbcc" } })).toBe(true);
    expect(captionPresetsEqual(look, { ...look, sceneHidden: ["cursor"] })).toBe(false);
    expect(captionPresetsEqual(look, { ...look, sceneHidden: undefined })).toBe(false);
    expect(captionPresetsEqual(look, { ...look, sceneColours: { plate: "#000000" } })).toBe(false);
    expect(captionPresetsEqual(look, { ...look, sceneColours: { plate: "#AABBCC", tape: "#000000" } })).toBe(false);
    expect(captionPresetsEqual(look, { ...look, presetId: "hollow" })).toBe(false);
  });

  test("matchCaptionPreset ignores presetId and stops matching on any look field", () => {
    expect(matchCaptionPreset({ ...signal.preset, presetId: "signal" })?.id).toBe("signal");
    expect(matchCaptionPreset({ ...signal.preset, sceneHidden: ["cursor"] })).toBeUndefined();
    expect(matchCaptionPreset({ ...signal.preset, sceneColours: { plate: "#000000" } })).toBeUndefined();
    expect(matchCaptionPreset({ ...signal.preset, sceneShadow: "none" })).toBeUndefined();
    expect(matchCaptionPreset({ ...signal.preset, sceneFontName: "Anton" })).toBeUndefined();
  });

  test("applyCaptionPresetLook sets presetId and clears the Scene Look", () => {
    const hollow = getCaptionPresetById("hollow")!;
    const placed = { ...look, positionY: 40, visible: false };
    const applied = applyCaptionPresetLook(placed, hollow);
    expect(applied.presetId).toBe("hollow");
    expect(applied).toMatchObject({ positionY: 40, visible: false, scene: "hollow" });
    for (const key of ["sceneFontName", "sceneOutlineWidth", "sceneShadow", "sceneHidden", "sceneColours"] as const) expect(applied[key]).toBeUndefined();
    expect(matchCaptionPreset(applied)?.id).toBe("hollow");
    expect(captionPresetSchema.parse(applied)).toEqual(applied);
    // A look built in place (a brand's default captions) names no catalogue preset.
    expect(applyCaptionPresetLook(placed, { id: "default", name: "Default", group: "Clean", preset: DEFAULT_CAPTION_PRESET }).presetId).toBeUndefined();
  });

  test("presetId names a catalogue preset of the look's own kind", () => {
    const hollow = getCaptionPresetById("hollow")!.preset;
    const headline = getCaptionPresetById("headline")!.preset;
    expect(captionPresetSchema.safeParse({ ...hollow, presetId: "hollow" }).success).toBe(true);
    expect(captionPresetSchema.safeParse({ ...hollow, presetId: "signal" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ ...hollow, presetId: "bold-pop" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ ...hollow, presetId: "headline" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ ...headline, presetId: "headline" }).success).toBe(true);
    expect(captionPresetSchema.safeParse({ ...headline, presetId: "hollow" }).success).toBe(false);
    expect(captionPresetSchema.safeParse({ ...DEFAULT_CAPTION_PRESET, presetId: "bold-pop" }).success).toBe(true);
    expect(captionPresetSchema.safeParse({ ...DEFAULT_CAPTION_PRESET, presetId: "hollow" }).success).toBe(false);
    // Every catalogue preset picked onto any look parses.
    for (const named of CAPTION_PRESETS) {
      for (const from of [DEFAULT_CAPTION_PRESET, hollow, headline]) expect(captionPresetSchema.safeParse(applyCaptionPresetLook(from, named)).success, `${named.id} over ${from.scene ?? from.dynamic ?? "classic"}`).toBe(true);
    }
  });
});

describe("Dynamic elements (dynamicHidden)", () => {
  const stack = { ...getCaptionPresetById("stack")!.preset, presetId: "stack" as const };

  test("absent by default; parses sorted unique ids and rejects the rest", () => {
    for (const named of CAPTION_PRESETS) expect(named.preset.dynamicHidden).toBeUndefined();
    expect(captionPresetSchema.parse({ ...stack, dynamicHidden: ["gradient", "stars"] }).dynamicHidden).toEqual(["gradient", "stars"]);
    for (const bad of [[], ["stars", "gradient"], ["stars", "stars"], ["Stars"]]) {
      expect(captionPresetSchema.safeParse({ ...stack, dynamicHidden: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  test("compared by value, and any hidden element stops the catalogue match", () => {
    const hidden = { ...stack, dynamicHidden: ["stars"] };
    expect(captionPresetsEqual(hidden, { ...hidden, dynamicHidden: ["stars"] })).toBe(true);
    expect(captionPresetsEqual(hidden, stack)).toBe(false);
    expect(matchCaptionPreset(stack)?.id).toBe("stack");
    expect(matchCaptionPreset(hidden)).toBeUndefined();
  });

  test("picking a preset or applying a template clears it", () => {
    const hidden = { ...stack, dynamicHidden: ["stars"] };
    expect(applyCaptionPresetLook(hidden, getCaptionPresetById("stack")!).dynamicHidden).toBeUndefined();
    expect(applyCaptionTemplate(hidden, getCaptionPresetById("stack")!.preset).dynamicHidden).toBeUndefined();
  });
});

describe("applyCaptionTemplate", () => {
  const LOOK_IDENTITY = ["presetId", "scene", "dynamic", "fontAsset", "heroFontName", "sceneFontName", "sceneOutlineWidth", "sceneShadow", "sceneHidden", "sceneColours", "dynamicHidden"] as const;

  test("a template over any customised catalogue look parses and carries none of the clip's look", () => {
    for (const picked of CAPTION_PRESETS) {
      const base = { ...applyCaptionPresetLook({ ...DEFAULT_CAPTION_PRESET, visible: false }, picked), positionX: 30, positionY: 60, fontSize: 70 };
      const clip = captionPresetSchema.parse(base.scene
        ? { ...base, sceneFontName: "Anton", sceneOutlineWidth: 4, sceneShadow: "glow", sceneHidden: ["rule"], sceneColours: { plate: "#123456" } }
        : base.dynamic ? { ...base, dynamicHidden: ["gradient", "stars", "underline"] } : base);
      for (const named of CAPTION_PRESETS) {
        // A Brand Template stores a parsed preset, sometimes one picked from the catalogue.
        for (const template of [captionPresetSchema.parse(named.preset), captionPresetSchema.parse(applyCaptionPresetLook(DEFAULT_CAPTION_PRESET, named))]) {
          const applied = applyCaptionTemplate(clip, template);
          const label = `${named.id} over ${picked.id}`;
          expect(captionPresetSchema.safeParse(applied).success, label).toBe(true);
          for (const key of LOOK_IDENTITY) expect(applied[key], `${label}: ${key}`).toEqual(template[key]);
          // The clip's size survives only between looks of the same units; its X only between looks of the same anchor.
          const sameUnits = clip.scene === template.scene && clip.dynamic === template.dynamic;
          const anchor = (preset: typeof clip) => (preset.dynamic ? CAPTION_DYNAMIC_STYLES[preset.dynamic].align : "center");
          expect(applied).toMatchObject({ positionY: 60, fontSize: sameUnits ? 70 : template.fontSize, visible: false });
          expect(applied.positionX, label).toBe(anchor(clip) === anchor(template) ? 30 : undefined);
        }
      }
    }
  });

  test("a Signal clip under a Hollow template draws Hollow at Hollow's size; a Hollow clip keeps its scaled size", () => {
    const signal = { ...getCaptionPresetById("signal")!.preset, fontSize: 70 };
    const hollow = getCaptionPresetById("hollow")!.preset;
    expect(applyCaptionTemplate(signal, hollow).fontSize).toBe(hollow.fontSize);
    expect(applyCaptionTemplate({ ...hollow, fontSize: 150 }, hollow).fontSize).toBe(150);
  });

  test("a centred clip's X is dropped under a left-aligned template", () => {
    const left = Object.entries(CAPTION_DYNAMIC_STYLES).find(([, style]) => style.align === "left")![0];
    const template = CAPTION_PRESETS.find((named) => named.preset.dynamic === left)!.preset;
    const applied = applyCaptionTemplate({ ...DEFAULT_CAPTION_PRESET, positionX: 30, positionY: 60 }, template);
    expect("positionX" in applied).toBe(false);
    expect(applied.positionY).toBe(60);
  });

  test("absent clip coordinates stay absent", () => {
    const template = captionPresetSchema.parse({ ...getCaptionPresetById("hollow")!.preset, positionX: 10, positionY: 20 });
    const applied = applyCaptionTemplate(DEFAULT_CAPTION_PRESET, template);
    expect("positionX" in applied).toBe(false);
    expect("positionY" in applied).toBe(false);
  });
});

describe("applyCaptionTextTransform", () => {
  test("capitalizes word starts without capitalizing after apostrophes", () => {
    expect(applyCaptionTextTransform("don't", "capitalize")).toBe("Don't");
    expect(applyCaptionTextTransform("state-of-the-art", "capitalize")).toBe("State-Of-The-Art");
    expect(applyCaptionTextTransform("élan", "capitalize")).toBe("Élan");
  });

  test("upper, lower and none", () => {
    expect(applyCaptionTextTransform("Make It", "uppercase")).toBe("MAKE IT");
    expect(applyCaptionTextTransform("Make It", "lowercase")).toBe("make it");
    expect(applyCaptionTextTransform("Make It", "none")).toBe("Make It");
  });
});

describe("formatCaptionWord (vizard-parity Phase C — punctuation on/off)", () => {
  test("passes the word through unchanged when punctuation is on", () => {
    expect(formatCaptionWord("don't,", { punctuation: true })).toBe("don't,");
    expect(formatCaptionWord("...", { punctuation: true })).toBe("...");
  });

  test("strips trailing punctuation but preserves an intra-word apostrophe", () => {
    expect(formatCaptionWord("don't,", { punctuation: false })).toBe("don't");
  });

  test("strips a trailing period but preserves intra-word hyphens", () => {
    expect(formatCaptionWord("state-of-the-art.", { punctuation: false })).toBe(
      "state-of-the-art",
    );
  });

  test("strips leading and trailing quotes", () => {
    expect(formatCaptionWord('"Hello"', { punctuation: false })).toBe("Hello");
    expect(formatCaptionWord("“Hello”", { punctuation: false })).toBe("Hello");
    expect(formatCaptionWord("'Hello'", { punctuation: false })).toBe("Hello");
  });

  test("collapses a pure-punctuation token to empty string", () => {
    expect(formatCaptionWord("...", { punctuation: false })).toBe("");
    expect(formatCaptionWord("—", { punctuation: false })).toBe("");
    expect(formatCaptionWord("!?", { punctuation: false })).toBe("");
  });

  test("strips a trailing unicode ellipsis", () => {
    expect(formatCaptionWord("wait…", { punctuation: false })).toBe("wait");
  });

  test("strips surrounding em-dashes", () => {
    expect(formatCaptionWord("—wait—", { punctuation: false })).toBe("wait");
  });

  test("leaves an ordinary word untouched", () => {
    expect(formatCaptionWord("hello", { punctuation: false })).toBe("hello");
  });

  test("preserves a mid-word apostrophe with no edge punctuation", () => {
    expect(formatCaptionWord("y'all", { punctuation: false })).toBe("y'all");
  });
});

describe("curved rows (spec 5.11)", () => {
  test("every style without tiles may curve; Cutout's tiles may not", () => {
    for (const [name, style] of Object.entries(CAPTION_DYNAMIC_STYLES)) expect(captionStyleCurves(style)).toBe(name !== "cutout");
  });

  test("paint layers per word: shadow layers, outer stroke, glow layers and the fill", () => {
    const arc = CAPTION_PRESETS.find((named) => named.id === "arc")!.preset;
    expect(captionBlockPaintLayers(arc, CAPTION_DYNAMIC_STYLES.arc)).toBe(3);
    expect(captionBlockPaintLayers({ ...arc, shadow: "none" }, CAPTION_DYNAMIC_STYLES.arc)).toBe(1);
    expect(captionBlockPaintLayers({ ...arc, shadow: "extrude" }, CAPTION_DYNAMIC_STYLES.arc)).toBe(7);
    expect(captionBlockPaintLayers({ ...arc, glowColor: "#FF00FF", outerOutlineWidth: 4, outerOutlineColor: "#000000" }, CAPTION_DYNAMIC_STYLES.arc)).toBe(6);
    expect(captionBlockPaintLayers(CAPTION_PRESETS[0]!.preset, CAPTION_DYNAMIC_STYLES.headline)).toBe(2);
  });
});
