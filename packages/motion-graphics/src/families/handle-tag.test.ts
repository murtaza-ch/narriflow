import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates, type ResolvedGraphicField } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { HANDLE_TAG_TIMING, handleAccounts, markLetter, platformMarkOf } from "./handle-tag";

/**
 * handle-tag rules the conformance suite cannot state: account pairs collapse only when both slots
 * are empty, platform names select marks (or draw their letter), further accounts add compact rows
 * (the directory lists them in its card), every layout stays within the 480 u height of a 68%
 * placement with all three accounts, every track holds still through the reading hold, and a
 * right-to-left handle mirrors the layout but keeps the mark upright.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "handle-tag");
const ASPECTS = [
  { width: 1080, height: 1920 },
  { width: 1080, height: 1080 },
  { width: 1920, height: 1080 },
] as const;

function build(templateId: string, fields: Record<string, string> = {}, toMs = 4000, canvas: { width: number; height: number } = ASPECTS[0]) {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 68, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result;
}
const pieces = (templateId: string, fields: Record<string, string> = {}, toMs = 4000) => build(templateId, fields, toMs).pieces;
const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
const field = (text: string): ResolvedGraphicField => ({ kind: "text", text, number: null });

const ALL_THREE = {
  account1Platform: "Instagram",
  account1Handle: "@extraordinary.editing.tips.every",
  account2Platform: "YouTube",
  account2Handle: "@extraordinaryeditingtipsforever",
  account3Platform: "Threads",
  account3Handle: "@a_very_long_handle_for_testing_x",
  action: "Extraordinary editing tips for every cre",
};
const EMPTY = { account1Platform: "", account1Handle: "", account2Platform: "", account2Handle: "", account3Platform: "", account3Handle: "", action: "" };

describe("handle-tag accounts", () => {
  test("a pair collapses only when both slots are empty", () => {
    const accounts = handleAccounts({
      account1Platform: field(" "),
      account1Handle: field(""),
      account2Platform: field(""),
      account2Handle: field("@maya"),
      account3Platform: field("Mastodon"),
      account3Handle: field(""),
    });
    expect(accounts.map((account) => [account.slot, account.platform, account.handle])).toEqual([
      [2, "", "@maya"],
      [3, "Mastodon", ""],
    ]);
  });

  test("platform names select marks regardless of case, spaces and punctuation; others draw their letter", () => {
    expect(["Instagram", "IG", "You Tube", "X (Twitter)", "twitter", "TikTok", "LinkedIn", "google"].map(platformMarkOf)).toEqual(["instagram", "instagram", "youtube", "x", "x", "tiktok", "linkedin", "google"]);
    expect(["Threads", "", "انستغرام", "小红书"].map(platformMarkOf)).toEqual([null, null, null, null]);
    expect(["Threads", "", "小红书", "👋 hi"].map(markLetter)).toEqual(["T", "@", "小", "👋"]);
  });
});

describe("handle-tag programs", () => {
  test("there are nine social templates at 68% height, one per variant", () => {
    expect(TEMPLATES).toHaveLength(9);
    expect(TEMPLATES.map((template) => template.variant)).toEqual(TEMPLATES.map((template) => template.id));
    for (const template of TEMPLATES) expect([template.category, template.defaults.centerX, template.defaults.centerY]).toEqual(["social", 50, 68]);
  });

  test("every track holds still from the intro's end to the outro, also compressed to one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, HANDLE_TAG_TIMING);
      for (const template of TEMPLATES) {
        for (const fields of [{}, ALL_THREE, EMPTY]) {
          for (const piece of pieces(template.id, fields, toMs)) {
            for (const [channel, frames] of Object.entries(piece.track)) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
              expect(moving.map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            const clip = piece.clip ? Object.entries(piece.clip).filter(([key]) => key !== "radius" && key !== "inverse") : [];
            for (const [edge, frames] of clip) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
              expect(moving.map(([t]) => `${template.id} ${toMs}ms ${piece.id} clip ${edge} @${t}`)).toEqual([]);
            }
          }
        }
      }
    }
  });

  test("with all three accounts every layout stays within 860 u wide and 480 u tall on every aspect", () => {
    for (const template of TEMPLATES) {
      for (const canvas of ASPECTS) {
        const u = Math.min(canvas.width, canvas.height) / 1080;
        const { box } = build(template.id, ALL_THREE, 4000, canvas);
        expect({ id: template.id, width: (box.x2 - box.x1) / u <= 860.5, height: (box.y2 - box.y1) / u <= 480 }).toEqual({ id: template.id, width: true, height: true });
      }
    }
  });

  test("further accounts add compact rows; the directory lists every account in its card instead", () => {
    const second = { account2Platform: "TikTok", account2Handle: "@maya.cuts" };
    for (const template of TEMPLATES) {
      const directory = template.id === "handle-tag-account-directory";
      expect(ids(pieces(template.id)).some((id) => id.startsWith("extra"))).toBe(false);
      const drawn = pieces(template.id, second);
      expect(texts(drawn)).toEqual(expect.arrayContaining(["TikTok", "@maya.cuts"]));
      expect(ids(drawn).includes("extra2:plate")).toBe(!directory);
      // A platform with no handle stays visible as a label; a handle with no platform keeps its row.
      expect(texts(pieces(template.id, { account3Platform: "Mastodon", account3Handle: "" }))).toContain("Mastodon");
      expect(texts(pieces(template.id, { account3Platform: "", account3Handle: "@solo" }))).toContain("@solo");
    }
  });

  test("a known platform draws its mark; an unknown one its first letter and its name; none an @", () => {
    // The link capsule and the search bar lead with their own glyph (chain, magnifier) and add the
    // platform's mark beside its name only when the name is known.
    const inline = new Set(["handle-tag-link-in-bio-capsule", "handle-tag-find-my-handle"]);
    for (const template of TEMPLATES) {
      const prefix = template.id === "handle-tag-account-directory" ? "a1:" : "";
      const id = inline.has(template.id) ? "platform:mark" : `${prefix}mark`;
      const markOf = (list: readonly Piece[]) => list.find((piece) => piece.id === `mg:g:${id}`);
      expect(markOf(pieces(template.id, { account1Platform: "YouTube" }))?.kind).toBe("shape");
      const unknown = pieces(template.id, { account1Platform: "Threads" });
      expect(texts(unknown)).toContain("Threads");
      const none = markOf(pieces(template.id, { account1Platform: "" }));
      if (inline.has(template.id)) {
        expect(markOf(unknown)).toBeUndefined();
        expect(none).toBeUndefined();
      } else {
        const letter = markOf(unknown)!;
        expect(letter.kind === "text" && letter.text).toBe("T");
        expect(none!.kind === "text" && none!.text).toBe("@");
      }
    }
  });

  test("the action shows in every layout when filled and leaves no piece when blank", () => {
    for (const template of TEMPLATES) {
      expect(texts(pieces(template.id, { action: "Join the list" }))).toContain("Join the list");
      const blank = pieces(template.id, { action: "" });
      expect(texts(blank)).not.toContain("Find the full guide");
      expect(ids(blank).some((id) => id.startsWith("chip") || id.startsWith("header") || id.startsWith("button"))).toBe(false);
    }
  });

  test("a right-to-left handle mirrors the layout but keeps the mark upright", () => {
    const rtl = { account1Handle: "@مايا_تصنع" };
    const restX = (list: readonly Piece[], id: string) => list.find((piece) => piece.id === `mg:g:${id}`)!.track.x!.at(-1)![1];
    for (const template of TEMPLATES) {
      const prefix = template.id === "handle-tag-account-directory" ? "a1:" : "";
      const mark = template.id === "handle-tag-link-in-bio-capsule" ? "chain" : template.id === "handle-tag-find-my-handle" ? "magnifier" : `${prefix}mark`;
      const shapeOf = (list: readonly Piece[]) => list.find((piece) => piece.id === `mg:g:${mark}`) as Extract<Piece, { kind: "shape" }>;
      const ltr = pieces(template.id);
      const mirrored = pieces(template.id, rtl);
      expect(shapeOf(mirrored).path).toEqual(shapeOf(ltr).path);
      // The mark leads the handle: left of it, or right of it once mirrored (the square tile stacks them, centred).
      if (template.id === "handle-tag-handle-square-tile") continue;
      expect([template.id, restX(ltr, mark) < restX(ltr, `${prefix}handle`)]).toEqual([template.id, true]);
      expect([template.id, restX(mirrored, mark) > restX(mirrored, `${prefix}handle`)]).toEqual([template.id, true]);
    }
  });
});
