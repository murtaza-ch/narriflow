import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { type Piece, type TextPiece, pieceBounds } from "@narriflow/caption-scene";
import { DEFAULT_CAPTION_PRESET } from "@narriflow/validators";
import { renderAssRaw } from "../scripts/caption-scene-probe";
import { assScript } from "./caption-ass";
import { SceneMeasurer, sceneEvents } from "./caption-scene-ass";

/**
 * Emoji sequences are fitted with the advance libass really paints (review-doodles R1). In an event with no
 * real-script letter libass shapes Common and Inherited code points as separate runs, so the monochrome
 * fallback draws a ZWJ sequence as its separate pictures and a keycap as a digit beside a free-standing
 * U+20E3 box (`libassScriptBreaks`); one Latin letter in the event and the same sequence draws as one
 * picture. Each row here is one Scene piece written by the export writer and burned by the real libass:
 * its ink must stay inside the box the layout reserved (`pieceBounds`), and that box must not be much wider
 * than the ink (the outer glyphs' side bearings, no more).
 */

const hasLibass = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout?.includes(" ass ") ?? false;
const CANVAS = { width: 1080, height: 960 };
const SIZE = 48;
const ROW = 120;

const ROWS = [
  { name: "ZWJ sequences, emoji only", text: "👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻" },
  { name: "a ZWJ family and a ZWJ flag", text: "👨‍👩‍👧🏳️‍🌈" },
  { name: "keycaps", text: "1️⃣2️⃣3️⃣4️⃣5️⃣" },
  { name: "skin tones", text: "👍🏽👋🏿👍🏻" },
  { name: "flags", text: "🇵🇰🇯🇵🇧🇷" },
  { name: "fire", text: "🔥🔥🔥🔥🔥" },
  { name: "ZWJ sequences after a Latin word (one picture each)", text: "Go 👩‍💻👩‍💻👩‍💻" },
] as const;

const piece = (text: string, index: number): TextPiece => ({
  id: `row-${index}`,
  kind: "text",
  z: 0,
  fromMs: 0,
  toMs: 1000,
  track: { x: [[0, CANVAS.width / 2]], y: [[0, ROW * (index + 0.75)]] },
  text,
  face: "Inter",
  sizePx: SIZE,
  letterSpacingEm: 0,
  fill: "#FFFFFF",
  anchor: "baseline-center",
});

describe("the measured advance of emoji text", () => {
  const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
  const em = (text: string) => measurer.measure(text, "Inter", 1, 0).advance;

  test("an emoji-only ZWJ sequence or keycap advances by each picture libass draws; a Latin letter makes it one", () => {
    const one = em("👩");
    expect(em("👩‍💻")).toBeCloseTo(2 * one, 3);
    expect(em("👨‍👩‍👧")).toBeCloseTo(3 * one, 3);
    expect(em("1️⃣")).toBeCloseTo(2 * one, 3);
    expect(em("1⃣")).toBeCloseTo(2 * one, 3);
    // Common throughout: one picture, as before.
    expect(em("👍🏽")).toBeCloseTo(one, 3);
    expect(em("🇵🇰")).toBeCloseTo(one, 3);
    expect(em("❤️")).toBeCloseTo(one, 3);
    // A real-script letter resolves the ZWJ: the sequence ligates.
    expect(em("a👩‍💻") - em("a")).toBeCloseTo(one, 3);
    expect(em("👩‍💻a") - em("a")).toBeCloseTo(one, 3);
  });
});

describe.skipIf(!hasLibass)("emoji ink against the measured box on the real libass", () => {
  test("every row's painted ink stays inside the box the layout reserved", () => {
    const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
    const pieces: Piece[] = ROWS.map((row, index) => piece(row.text, index));
    const ass = assScript(sceneEvents({ pieces }, measurer, { canvas: CANVAS, frameRate: { numerator: 30, denominator: 1 } }), CANVAS, DEFAULT_CAPTION_PRESET);
    const frame = renderAssRaw({ ass, width: CANVAS.width, height: CANVAS.height, tMs: 500, background: "black" });
    const rows = ROWS.map((row, index) => {
      const box = pieceBounds(pieces[index]!, 500, measurer.measure)!;
      const ink = { x1: CANVAS.width, x2: 0 };
      for (let y = index * ROW; y < (index + 1) * ROW; y++) {
        for (let x = 0; x < CANVAS.width; x++) {
          if (frame.data[(y * CANVAS.width + x) * 3]! > 60) {
            ink.x1 = Math.min(ink.x1, x);
            ink.x2 = Math.max(ink.x2, x + 1);
          }
        }
      }
      return { name: row.name, box: { x1: Math.round(box.x1), x2: Math.round(box.x2) }, ink, spare: Math.round(box.x2 - box.x1 - (ink.x2 - ink.x1)) };
    });
    for (const row of rows) {
      expect(row.ink.x2).toBeGreaterThan(row.ink.x1);
      // Inside the reserved box, give or take antialiasing.
      expect({ name: row.name, left: row.ink.x1 >= row.box.x1 - 2, right: row.ink.x2 <= row.box.x2 + 2 }).toEqual({ name: row.name, left: true, right: true });
      // Not over-reserved: what is left over is the outer glyphs' side bearings (a keycap's digit is narrow).
      expect({ name: row.name, spare: row.spare <= 0.75 * SIZE }).toEqual({ name: row.name, spare: true });
    }
  }, 30_000);
});
