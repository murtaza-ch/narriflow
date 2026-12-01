import { describe, expect, test } from "bun:test";
import {
  findMotionGraphicFamily,
  findMotionGraphicTemplate,
  MOTION_GRAPHIC_CATEGORIES,
  motionGraphicFamilies,
  motionGraphicScale,
  motionGraphicScaleOf,
  motionGraphicTemplateDurationSec,
  motionGraphicTemplates,
  motionGraphicNumberIssue,
  motionGraphicTemplatesByCategory,
  parseGraphicNumber,
  resolveMotionGraphic,
  searchMotionGraphicTemplates,
  studioMotionGraphicSchema,
  type StudioMotionGraphic,
} from "./motion-graphic";

const asset = { kind: "visual_asset", id: "33333333-3333-4333-8333-333333333333", fingerprint: "a".repeat(64) } as const;

function graphic(overrides: Partial<StudioMotionGraphic> & Record<string, unknown> = {}): StudioMotionGraphic {
  return studioMotionGraphicSchema.parse({ id: "g1", templateId: "big-number-classic", startSec: 1, endSec: 5, ...overrides });
}

describe("studioMotionGraphicSchema", () => {
  test("fills every default but id, template and timing", () => {
    expect(graphic()).toEqual({
      id: "g1",
      templateId: "big-number-classic",
      startSec: 1,
      endSec: 5,
      centerX: 50,
      centerY: 50,
      scale: 1,
      hideCaptions: false,
      fields: {},
      images: {},
      fonts: {},
      colours: {},
    });
    for (const key of ["id", "templateId", "startSec", "endSec"]) {
      const { [key]: _dropped, ...rest } = { id: "g1", templateId: "big-number-classic", startSec: 1, endSec: 5 };
      expect(studioMotionGraphicSchema.safeParse(rest).success).toBe(false);
    }
  });

  test("strips unknown keys, at the top level and in fonts", () => {
    const parsed = graphic({ rotation: 45, fonts: { title: "Inter", accent: "Anton" } as never });
    expect("rotation" in parsed).toBe(false);
    expect(parsed.fonts).toEqual({ title: "Inter" });
  });

  test("needs endSec after startSec, but no minimum length", () => {
    expect(studioMotionGraphicSchema.safeParse({ id: "g", templateId: "t", startSec: 2, endSec: 2 }).success).toBe(false);
    expect(studioMotionGraphicSchema.safeParse({ id: "g", templateId: "t", startSec: 2, endSec: 1 }).success).toBe(false);
    expect(studioMotionGraphicSchema.safeParse({ id: "g", templateId: "t", startSec: 2, endSec: 2.2 }).success).toBe(true);
  });

  test("bounds placement, scale and record sizes", () => {
    const fails = (overrides: Record<string, unknown>) => expect(studioMotionGraphicSchema.safeParse({ id: "g", templateId: "t", startSec: 0, endSec: 2, ...overrides }).success).toBe(false);
    const passes = (overrides: Record<string, unknown>) => expect(studioMotionGraphicSchema.safeParse({ id: "g", templateId: "t", startSec: 0, endSec: 2, ...overrides }).success).toBe(true);
    fails({ centerX: 101 });
    fails({ centerY: -1 });
    fails({ scale: 0.2 });
    fails({ scale: 2.6 });
    passes({ scale: 0.3, centerX: 0, centerY: 100 });
    fails({ startSec: -1 });
    fails({ endSec: Number.POSITIVE_INFINITY });
    const keys = (count: number, value: unknown) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, value]));
    passes({ fields: keys(24, "x") });
    fails({ fields: keys(25, "x") });
    fails({ fields: { value: "x".repeat(501) } });
    passes({ fields: { value: "x".repeat(500) } });
    passes({ images: keys(6, asset) });
    fails({ images: keys(7, asset) });
    fails({ images: { avatar: { kind: "visual_asset", id: "nope", fingerprint: "a" } } });
    passes({ colours: keys(8, "#A1b2C3") });
    fails({ colours: keys(9, "#FFFFFF") });
    fails({ colours: { text: "red" } });
  });

  test("an unknown template still parses", () => {
    expect(graphic({ templateId: "removed-template" }).templateId).toBe("removed-template");
  });
});

describe("resolveMotionGraphic", () => {
  test("an unknown template resolves to null", () => {
    expect(resolveMotionGraphic(graphic({ templateId: "removed-template" }))).toBeNull();
  });

  test("fills fields, fonts and colours from the template, then the family", () => {
    const resolved = resolveMotionGraphic(graphic())!;
    const family = findMotionGraphicFamily("metric-card")!;
    const template = findMotionGraphicTemplate("big-number-classic")!;
    expect(resolved.template).toBe(template);
    expect(resolved.family).toBe(family);
    expect(Object.keys(resolved.fields)).toEqual(family.fields.map((field) => field.key));
    for (const field of family.fields) expect(resolved.fields[field.key]!.text).toBe(template.defaults.fields?.[field.key] ?? field.default);
    // The template's title font overrides the family's; the body font is the family's.
    expect(resolved.fonts).toEqual({ title: "DM Serif Display", body: family.fonts.body!.default });
    // The template's accent overrides the family's; the other colours are the family's.
    expect(resolved.colours).toEqual({ ...Object.fromEntries(family.colours.map((slot) => [slot.key, slot.default])), accent: "#111111" });
    expect(resolved.images).toEqual({});
    // A template override of an empty-defaulted field: the parity Reply to comment hides the reply.
    const reply = resolveMotionGraphic(graphic({ templateId: "reply-to-comment-classic" }))!;
    expect(reply.fields.reply!.text).toBe("");
    // The program fills `{name}` from the name field, so the header follows the viewer.
    expect(reply.fields.meta!.text).toBe("Reply to {name}'s comment");
    expect(reply.fields.name!.text).toBe("Alex");
  });

  test("stored values win; unknown keys, fonts and colours are ignored", () => {
    const resolved = resolveMotionGraphic(graphic({
      fields: { label: "subscribers", nonsense: "ignored" },
      fonts: { title: "Anton", body: "Not A Font" },
      colours: { text: "#FF0000", glow: "#00FF00" },
      images: { label: asset },
    }))!;
    expect(resolved.fields.label!.text).toBe("subscribers");
    expect("nonsense" in resolved.fields).toBe(false);
    expect(resolved.fonts).toEqual({ title: "Anton", body: "Inter" });
    expect(resolved.colours.text).toBe("#FF0000");
    expect("glow" in resolved.colours).toBe(false);
    // An image is passed through only for an image field.
    expect(resolved.images).toEqual({});
  });

  test("a stored empty field stays empty", () => {
    expect(resolveMotionGraphic(graphic({ fields: { change: "" } }))!.fields.change!.text).toBe("");
  });

  test("image fields resolve to the upload or null", () => {
    const base = graphic({ templateId: "reply-to-comment-classic" });
    expect(resolveMotionGraphic(base)!.images).toEqual({ avatar: null });
    expect("avatar" in resolveMotionGraphic(base)!.fields).toBe(false);
    expect(resolveMotionGraphic({ ...base, images: { avatar: asset } })!.images).toEqual({ avatar: asset });
  });

  test("text is cut to maxChars graphemes, never inside an emoji or a combining mark", () => {
    // metric-card `label` allows 48.
    const family = findMotionGraphicFamily("metric-card")!;
    const max = family.fields.find((field) => field.key === "label")!.maxChars!;
    const emojiFamily = "👨‍👩‍👧‍👦";
    const accented = "é";
    const label = `${"a".repeat(max - 2)}${emojiFamily}${accented}tail`;
    expect(resolveMotionGraphic(graphic({ fields: { label } }))!.fields.label!.text).toBe(`${"a".repeat(max - 2)}${emojiFamily}${accented}`);
    const flags = "🇵🇰".repeat(max + 3);
    expect(resolveMotionGraphic(graphic({ fields: { label: flags } }))!.fields.label!.text).toBe("🇵🇰".repeat(max));
  });

  test("single-line fields lose line breaks; multiline fields keep them", () => {
    expect(resolveMotionGraphic(graphic({ fields: { label: "views\nin  \r\n 30 days" } }))!.fields.label!.text).toBe("views in 30 days");
    const reply = resolveMotionGraphic(graphic({ templateId: "reply-to-comment-classic", fields: { comment: "one\r\ntwo\rthree" } }))!;
    expect(reply.fields.comment!.text).toBe("one\ntwo\nthree");
  });

  test("number fields keep the typed text and expose the parsed number", () => {
    const value = resolveMotionGraphic(graphic({ fields: { value: "$1,234.50k" } }))!.fields.value!;
    expect(value.text).toBe("$1,234.50k");
    expect(value.number).toEqual({ prefix: "$", value: 1234.5, decimals: 2, grouping: true, suffix: "k" });
    expect(resolveMotionGraphic(graphic())!.fields.label!.number).toBeNull();
  });

  test.each(["lots", "abc", "1e999", "NaN", "--3", "5/5", "🔥", "١٢٣", "Infinity"])("an invalid number %p resolves to the default, text and number together", (typed) => {
    const value = resolveMotionGraphic(graphic({ fields: { value: typed } }))!.fields.value!;
    expect(value).toEqual(resolveMotionGraphic(graphic())!.fields.value!);
    expect(value.text).toBe("2.4");
  });

  test("a rating field reads a whole-field fraction on its own scale, and nothing else", () => {
    const rating = (typed: string) => resolveMotionGraphic(graphic({ templateId: "google-review-classic", fields: { rating: typed } }))!.fields.rating!;
    const fallback = rating("");
    expect(rating("4.8/5")).toEqual(rating("4.8"));
    expect(rating("4.8 / 5").number!.value).toBe(4.8);
    expect(rating("4.75/5")).toEqual(rating("4.75"));
    expect(rating("5/5").number!.value).toBe(5);
    const byDefault = resolveMotionGraphic(graphic({ templateId: "google-review-classic" }))!.fields.rating!;
    for (const typed of ["1/10", "4.8/0", "6/5", "Top 10 of 20", "4/5 stars", "abc"]) expect([typed, rating(typed)]).toEqual([typed, byDefault]);
    expect(fallback.number).toBeNull();
  });

  test("a number is judged before the field's cut, so a cut never makes a different valid number", () => {
    // Big number's value holds 16 characters; 17 digits is too long and takes the default.
    const value = resolveMotionGraphic(graphic({ fields: { value: "12345678901234567" } }))!.fields.value!;
    expect(value.text).toBe("2.4");
  });

  test("a blank number stays unset", () => {
    for (const typed of ["", "   "]) expect(resolveMotionGraphic(graphic({ fields: { value: typed } }))!.fields.value!.number).toBeNull();
    expect(resolveMotionGraphic(graphic({ fields: { value: "" } }))!.fields.value!.text).toBe("");
  });

  test("every number default in the catalogue is blank or a valid number", () => {
    for (const template of motionGraphicTemplates) {
      const family = findMotionGraphicFamily(template.family)!;
      for (const field of family.fields.filter((candidate) => candidate.kind === "number")) {
        const text = template.defaults.fields?.[field.key] ?? field.default;
        expect([template.id, field.key, text.trim() === "" || parseGraphicNumber(text) !== null]).toEqual([template.id, field.key, true]);
      }
    }
  });
});

describe("motionGraphicNumberIssue", () => {
  test("names why a number field's text is not drawn as typed", () => {
    const metric = { maxChars: 12 };
    expect(motionGraphicNumberIssue(metric, "2.4M")).toBeNull();
    expect(motionGraphicNumberIssue(metric, "")).toBeNull();
    expect(motionGraphicNumberIssue(metric, "   ")).toBeNull();
    expect(motionGraphicNumberIssue(metric, "abc")).toBe("invalid");
    expect(motionGraphicNumberIssue(metric, "Top 10 of 20")).toBe("invalid");
    expect(motionGraphicNumberIssue(metric, "12345678901234567")).toBe("too-long");
    const rating = { maxChars: 4, outOf: 5 };
    expect(motionGraphicNumberIssue(rating, "4.8/5")).toBeNull();
    expect(motionGraphicNumberIssue(rating, "4.75 / 5")).toBeNull();
    expect(motionGraphicNumberIssue(rating, "6/5")).toBe("invalid");
    expect(motionGraphicNumberIssue(rating, "1/10")).toBe("invalid");
  });

  test("agrees with the resolver on every catalogue number field: an issue draws exactly the default", () => {
    const samples = ["4.8/5", "4.75 / 5", "Top 10 of 20", "12345678901234567", "abc", "+128%", "7", "", "1/10", "6/10"];
    for (const template of motionGraphicTemplates) {
      const family = findMotionGraphicFamily(template.family)!;
      for (const field of family.fields.filter((candidate) => candidate.kind === "number")) {
        const base = { templateId: template.id, fields: {}, images: {}, fonts: {}, colours: {} };
        const unset = resolveMotionGraphic(base)!.fields[field.key];
        for (const typed of samples) {
          const drawn = resolveMotionGraphic({ ...base, fields: { [field.key]: typed } })!.fields[field.key];
          const issue = motionGraphicNumberIssue(field, typed, resolveMotionGraphic(base)!.fields);
          if (issue !== null) expect([template.id, field.key, typed, drawn]).toEqual([template.id, field.key, typed, unset]);
          else if (typed.trim() !== "") expect([template.id, field.key, typed, drawn!.number]).not.toEqual([template.id, field.key, typed, null]);
        }
      }
    }
  });
});

describe("a rating out of another field (outOf: { field })", () => {
  const stamp = "rating-summary-score-stamp"; // rating 8, maximum 10
  const resolve = (fields: Record<string, string>) => resolveMotionGraphic({ templateId: stamp, fields, images: {}, fonts: {}, colours: {} })!.fields;
  const rating = findMotionGraphicFamily("rating-summary")!.fields.find((field) => field.key === "rating")!;

  test("every field a rating names is a number field of its family that names none itself", () => {
    for (const family of motionGraphicFamilies) {
      for (const field of family.fields) {
        if (field.outOf === undefined || typeof field.outOf === "number") continue;
        const named = family.fields.find((candidate) => candidate.key === (field.outOf as { field: string }).field);
        expect([family.id, field.key, named?.kind, named?.outOf]).toEqual([family.id, field.key, "number", undefined]);
      }
    }
  });

  test("x/d reads as x when d is the resolved maximum", () => {
    expect(resolve({ rating: "6/10" }).rating!.number?.value).toBe(6);
    expect(resolve({ rating: "6/10" }).rating!.text).toBe("6");
    expect(motionGraphicNumberIssue(rating, "6/10", resolve({ rating: "6/10" }))).toBeNull();
    expect(resolve({ rating: "4.5 / 5", maximum: "5" }).rating!.number?.value).toBe(4.5);
  });

  test("a fraction on another scale is invalid (hint and default), never converted", () => {
    const fields = resolve({ rating: "4/5" });
    expect(motionGraphicNumberIssue(rating, "4/5", fields)).toBe("invalid");
    expect(fields.rating).toEqual(resolve({}).rating);
    expect(fields.rating!.number?.value).toBe(8);
    expect(motionGraphicNumberIssue(rating, "11/10", fields)).toBe("invalid");
  });

  test("changing the maximum after typing a rating re-judges the fraction", () => {
    expect(resolve({ rating: "6/10", maximum: "10" }).rating!.number?.value).toBe(6);
    const narrowed = resolve({ rating: "6/10", maximum: "5" });
    expect(motionGraphicNumberIssue(rating, "6/10", narrowed)).toBe("invalid");
    expect(narrowed.rating!.number?.value).toBe(8);
    expect(resolve({ rating: "3/5", maximum: "5" }).rating!.number?.value).toBe(3);
  });

  test("a blank, zero or invalid maximum: the scale is 5, or the maximum's resolved default", () => {
    expect(motionGraphicScale(resolve({ maximum: "" }).maximum)).toBe(5);
    expect(motionGraphicScale(resolve({ maximum: "0" }).maximum)).toBe(5);
    expect(resolve({ rating: "4/5", maximum: "" }).rating!.number?.value).toBe(4);
    // An invalid maximum draws its default (10), and the rating is judged against that.
    expect(resolve({ rating: "6/10", maximum: "abc" }).rating!.number?.value).toBe(6);
    expect(motionGraphicScaleOf(rating, resolve({ maximum: "abc" }))).toBe(10);
  });

  test("a fixed outOf is unchanged", () => {
    const fixed = { maxChars: 5, outOf: 5 };
    expect(motionGraphicScaleOf(fixed)).toBe(5);
    expect(motionGraphicNumberIssue(fixed, "4.8/5")).toBeNull();
    expect(motionGraphicNumberIssue(fixed, "4.8/5", resolve({ maximum: "10" }))).toBeNull();
    expect(motionGraphicNumberIssue(fixed, "8/10")).toBe("invalid");
    const review = resolveMotionGraphic({ templateId: "testimonial-card-classic", fields: { rating: "4.5/5" }, images: {}, fonts: {}, colours: {} })!;
    expect(review.fields.rating!.number?.value).toBe(4.5);
  });
});

describe("parseGraphicNumber", () => {
  test("reads one number with a non-numeric prefix and suffix", () => {
    expect(parseGraphicNumber("2.4M")).toEqual({ prefix: "", value: 2.4, decimals: 1, grouping: false, suffix: "M" });
    expect(parseGraphicNumber("+128%")).toEqual({ prefix: "+", value: 128, decimals: 0, grouping: false, suffix: "%" });
    expect(parseGraphicNumber("-5 pts")).toEqual({ prefix: "", value: -5, decimals: 0, grouping: false, suffix: " pts" });
    expect(parseGraphicNumber("−0.5")).toEqual({ prefix: "", value: -0.5, decimals: 1, grouping: false, suffix: "" });
    expect(parseGraphicNumber("Top 10")).toEqual({ prefix: "Top ", value: 10, decimals: 0, grouping: false, suffix: "" });
    expect(parseGraphicNumber("4.8 stars")).toMatchObject({ value: 4.8, suffix: " stars" });
    expect(parseGraphicNumber("12345")).toMatchObject({ value: 12345, grouping: false });
    expect(parseGraphicNumber(".5x")).toMatchObject({ value: 0.5, decimals: 1, suffix: "x" });
    expect(parseGraphicNumber("")).toBeNull();
    expect(parseGraphicNumber("n/a")).toBeNull();
  });

  test("a second number, an exponent or a doubled sign makes the text no number", () => {
    for (const text of ["Top 10 of 20", "5/5", "4.8/5", "1e999", "1e5", "--3", "-$5", "1.2.3", "NaN", "Infinity", "🔥", "١٢٣"]) expect([text, parseGraphicNumber(text)]).toEqual([text, null]);
  });
});

describe("catalogue search", () => {
  test("an empty query returns every template in catalogue order", () => {
    expect(searchMotionGraphicTemplates("")).toEqual(motionGraphicTemplates);
    expect(searchMotionGraphicTemplates("   ")).toEqual(motionGraphicTemplates);
  });

  test("matches name, keyword, category label and family, case-insensitively", () => {
    const ids = (query: string) => searchMotionGraphicTemplates(query).map((template) => template.id);
    expect(ids("BIG NUM")).toEqual(["big-number-classic"]);
    expect(ids("stat")).toContain("big-number-classic");
    const of = (keep: (template: (typeof motionGraphicTemplates)[number]) => boolean) => motionGraphicTemplates.filter(keep).map((template) => template.id);
    // Every Social template matches its category label (more arrive with each wave).
    expect(ids("Social")).toEqual(expect.arrayContaining(of((template) => template.category === "social")));
    expect(ids("Social")).toContain("reply-to-comment-classic");
    expect(ids("Social")).not.toContain("big-number-classic");
    expect(ids("comment-card")).toEqual(expect.arrayContaining(of((template) => template.family === "comment-card")));
    expect(ids("metric card")).toEqual(of((template) => template.family === "metric-card"));
    expect(ids("zzz")).toEqual([]);
  });

  test("categories are the nine library chips, in chip order, with labels", () => {
    expect(MOTION_GRAPHIC_CATEGORIES.map((category) => [category.id, category.label])).toEqual([
      ["data", "Data"],
      ["social", "Social"],
      ["promo", "Promo"],
      ["text", "Text"],
      ["proof", "Proof"],
      ["titles", "Titles"],
      ["steps", "Steps"],
      ["callouts", "Callouts"],
      ["doodles", "Doodles"],
    ]);
  });

  test("a category filters both search and listing", () => {
    expect(searchMotionGraphicTemplates("", "data")).toEqual(motionGraphicTemplates.filter((template) => template.category === "data"));
    expect(searchMotionGraphicTemplates("", "data").map((template) => template.id)).toContain("big-number-classic");
    expect(searchMotionGraphicTemplates("comment", "data")).toEqual([]);
    for (const { id } of MOTION_GRAPHIC_CATEGORIES)
      expect(motionGraphicTemplatesByCategory(id)).toEqual(motionGraphicTemplates.filter((template) => template.category === id));
  });

  test("only Doodles may declare decorative hold motion", () => {
    expect(motionGraphicTemplates.filter((template) => template.holdMotion !== undefined && template.category !== "doodles").map((template) => template.id)).toEqual([]);
  });

  test("a template's duration is its own, else its family's", () => {
    expect(motionGraphicTemplateDurationSec(findMotionGraphicTemplate("big-number-classic")!)).toBe(4);
    expect(motionGraphicTemplateDurationSec(findMotionGraphicTemplate("reply-to-comment-classic")!)).toBe(4);
  });
});
