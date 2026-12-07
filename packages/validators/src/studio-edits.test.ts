import { describe, expect, test } from "bun:test";

import {
  applyStudioEditsPatchSchema,
  applyStudioEditsToAllSchema,
  capDuckingWindows,
  computeSpeechWindows,
  DUCKING_DEFAULTS,
  duckingGainMultiplierAt,
  extractSpeechWordIntervals,
  MAX_DUCKING_WINDOWS,
  MEDIA_OVERLAY_LIMITS,
  mediaOverlayLastsLongEnough,
  MUSIC_BLOCK_MIN_DURATION_SEC,
  STUDIO_EDIT_LIMITS,
  resolveMusicFadeWindows,
  studioEditsEqual,
  studioEditsSchema,
  studioMusicBlockSchema,
  studioMediaOverlaySchema,
  studioMusicSchema,
  studioSfxPlacementSchema,
  withCaptionEmojis,
  type DuckingWindow,
} from "./studio-edits";
import { DEFAULT_LAYOUT_PREFERENCES } from "./scene-layout";
import type { TranscriptUtterance } from "./transcript";

function makeUtterance(
  words: Array<[string, number, number]>,
): TranscriptUtterance {
  return {
    index: 0,
    speaker: 0,
    speakerLabel: "Speaker 1",
    startSec: words[0]![1],
    endSec: words[words.length - 1]![2],
    text: words.map(([w]) => w).join(" "),
    confidence: 0.95,
    words: words.map(([word, startSec, endSec]) => ({
      word,
      startSec,
      endSec,
      confidence: 0.95,
    })),
  };
}

describe("studioEditsSchema (source audio + music fades)", () => {
  test("parse({}) defaults sourceAudio to unmuted 100 and an empty music lane", () => {
    const parsed = studioEditsSchema.parse({});
    expect(parsed.sourceAudio).toEqual({ volume: 100, muted: false });
    expect(parsed.music).toEqual({ blocks: [], ducking: false });
    expect(parsed.logo).toEqual({
      enabled: true,
      position: null,
      opacity: null,
      scalePct: null,
      center: null,
    });
  });

  test("parse(undefined) applies the same defaults as parse({})", () => {
    const parsed = studioEditsSchema.parse(undefined);
    expect(parsed.sourceAudio).toEqual({ volume: 100, muted: false });
    expect(parsed.music).toEqual({ blocks: [], ducking: false });
    expect(parsed.logo).toEqual({
      enabled: true,
      position: null,
      opacity: null,
      scalePct: null,
      center: null,
    });
  });


  test("parse({}) defaults background to no scene records and layout to the default preferences", () => {
    const parsed = studioEditsSchema.parse({});
    expect(parsed.background).toEqual({ imageUrl: null, scenes: [] });
    expect(parsed.layout).toEqual({ preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: [] });
  });

  test("accepts a look per scene and an image URL, and rejects bad values", () => {
    const look = { id: "a", aspectRatio: "9:16", startSec: 0, endSec: 4, style: "color", blur: 30, color: "#112233", cornerPct: 0, paddingPct: 0 };
    expect(studioEditsSchema.parse({ background: { scenes: [look] } }).background.scenes[0]?.color).toBe("#112233");
    expect(studioEditsSchema.parse({ background: { imageUrl: "https://cdn.example/bg.png" } }).background.imageUrl).toBe("https://cdn.example/bg.png");
    for (const background of [
      { scenes: [{ ...look, style: "solid" }] },
      { scenes: [{ ...look, color: "112233" }] },
      { imageUrl: "file:///etc/passwd" },
      { imageUrl: "javascript:alert(1)" },
    ]) {
      expect(studioEditsSchema.safeParse({ background }).success).toBe(false);
    }
  });

  test("rejects the old clip-wide background", () => {
    const old = { style: "color", blur: 12, color: "#112233", imageUrl: null, tiles: { fit: { cornerPct: 10, paddingPct: 4 } } };
    expect(studioEditsSchema.safeParse({ background: old }).success).toBe(false);
  });

  test("drops removed and unknown top-level fields", () => {
    for (const legacy of [{ framing: { mode: "center" } }, { tracking: { mode: "auto" } }]) {
      const parsed = studioEditsSchema.parse(legacy) as Record<string, unknown>;
      expect(Object.keys(legacy).some((key) => key in parsed)).toBe(false);
    }
  });

  test("accepts explicit logo overrides within range and rejects out-of-range ones", () => {
    const parsed = studioEditsSchema.parse({
      logo: { enabled: false, position: "top-left", opacity: 50, scalePct: 25 },
    });
    expect(parsed.logo).toEqual({
      enabled: false,
      position: "top-left",
      opacity: 50,
      scalePct: 25,
      center: null,
    });
    expect(studioEditsSchema.parse({ logo: { center: { xPct: 0, yPct: 100 } } }).logo.center).toEqual({ xPct: 0, yPct: 100 });

    expect(() =>
      studioEditsSchema.parse({ logo: { opacity: 9 } }),
    ).toThrow();
    expect(() =>
      studioEditsSchema.parse({ logo: { center: { xPct: 101, yPct: 50 } } }),
    ).toThrow();
    expect(() =>
      studioEditsSchema.parse({ logo: { scalePct: 41 } }),
    ).toThrow();
    expect(() =>
      studioEditsSchema.parse({ logo: { position: "not-a-position" } }),
    ).toThrow();
  });

  test("accepts explicit sourceAudio and music block fade values within range", () => {
    const parsed = studioEditsSchema.parse({
      sourceAudio: { volume: 60, muted: true },
      music: {
        blocks: [
          {
            id: "m1",
            url: "https://cdn.example/track.mp3",
            startSec: 0,
            volume: 50,
            fadeInSec: 2,
            fadeOutSec: 3,
          },
        ],
      },
    });

    expect(parsed.sourceAudio).toEqual({ volume: 60, muted: true });
    expect(parsed.music.blocks[0]).toMatchObject({
      volume: 50,
      fadeInSec: 2,
      fadeOutSec: 3,
      endSec: null,
      sourceStartSec: 0,
    });
  });

  test("rejects non-http(s) music URL schemes", () => {
    expect(() =>
      studioEditsSchema.parse({
        music: { blocks: [{ id: "m1", url: "file:///tmp/track.mp3", startSec: 0 }] },
      }),
    ).toThrow();
    expect(() =>
      studioEditsSchema.parse({
        music: { blocks: [{ id: "m1", url: "ftp://example.com/track.mp3", startSec: 0 }] },
      }),
    ).toThrow();
  });

  test("an old single-bed music object parses to an empty lane (no legacy reader)", () => {
    const parsed = studioEditsSchema.parse({
      music: { url: "https://cdn.example/track.mp3", volume: 40, ducking: true },
    });
    expect(parsed.music).toEqual({ blocks: [], ducking: true });
  });

  test("rejects out-of-range sourceAudio volume and music fade values", () => {
    expect(() =>
      studioEditsSchema.parse({ sourceAudio: { volume: 101, muted: false } }),
    ).toThrow();
    expect(() =>
      studioEditsSchema.parse({
        music: {
          blocks: [{ id: "m1", url: "https://cdn.example/a.mp3", startSec: 0, fadeInSec: 6 }],
        },
      }),
    ).toThrow();
  });

});

describe("resolveMusicFadeWindows", () => {
  test("passes through when fades fit the clip", () => {
    expect(resolveMusicFadeWindows(1, 2, 30)).toEqual({
      fadeInSec: 1,
      fadeOutSec: 2,
      fadeOutStartSec: 28,
    });
  });

  test("clamps a single oversized fade to the clip duration", () => {
    const windows = resolveMusicFadeWindows(5, 0, 3);
    expect(windows.fadeInSec).toBe(3);
    expect(windows.fadeOutSec).toBe(0);
    expect(windows.fadeOutStartSec).toBe(3);
  });

  test("scales overlapping fades proportionally so windows never overlap", () => {
    const windows = resolveMusicFadeWindows(4, 4, 4);
    expect(windows.fadeInSec).toBe(2);
    expect(windows.fadeOutSec).toBe(2);
    expect(windows.fadeOutStartSec).toBe(2);
    expect(windows.fadeInSec + windows.fadeOutSec).toBeLessThanOrEqual(4);
  });

  test("handles zero-duration clips without dividing by zero", () => {
    expect(resolveMusicFadeWindows(2, 2, 0)).toEqual({
      fadeInSec: 0,
      fadeOutSec: 0,
      fadeOutStartSec: 0,
    });
  });
});

describe("applyStudioEditsPatchSchema (vizard-parity Phase C — apply-to-all)", () => {
  test("accepts a title-only patch", () => {
    const parsed = applyStudioEditsPatchSchema.parse({ title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } });
    expect(parsed.title.positionY).toBe(12);
  });

  test("the removed whole-clip transition is no longer a patch field", () => {
    expect(() => applyStudioEditsPatchSchema.parse({ transition: { type: "fade-black", durationSec: 0.5 } })).toThrow();
    expect(() => applyStudioEditsPatchSchema.parse({ transitions: { auto: { enabled: true, type: "wink" }, seams: [] } })).toThrow();
  });

  test("rejects a background patch: scene ranges do not carry across clips", () => {
    expect(() => applyStudioEditsPatchSchema.parse({ background: { imageUrl: null, scenes: [] } })).toThrow();
  });

  test("rejects a framing patch and a patch with a second field", () => {
    expect(() => applyStudioEditsPatchSchema.parse({ framing: { mode: "center" } })).toThrow();
    expect(() =>
      applyStudioEditsPatchSchema.parse({
        title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 },
        background: { imageUrl: null, scenes: [] },
      }),
    ).toThrow();
  });

  test("rejects an empty patch", () => {
    expect(() => applyStudioEditsPatchSchema.parse({})).toThrow();
  });

  test("rejects an unknown field (strict)", () => {
    expect(() =>
      applyStudioEditsPatchSchema.parse({
        music: { blocks: [], ducking: false },
      }),
    ).toThrow();
  });
});

const MUSIC_ASSET_ID = "3f3e3d3c-3b3a-4939-8837-363534333231";

function block(
  id: string,
  startSec: number,
  endSec: number | null,
  extra: Record<string, unknown> = {},
) {
  return { id, url: "https://cdn.example/track.mp3", startSec, endSec, ...extra };
}

describe("studioMusicSchema (Music Blocks) + studioSfxPlacementSchema (Music/SFX library)", () => {
  test("parse({}) defaults music to no blocks and ducking off, and sfx to []", () => {
    const parsed = studioEditsSchema.parse({});
    expect(parsed.music.blocks).toEqual([]);
    expect(parsed.music.ducking).toBe(false);
    expect(parsed.sfx).toEqual([]);
  });

  test("a block defaults its title, in-point, volume and fades", () => {
    const parsed = studioMusicBlockSchema.parse({
      id: "m1",
      assetId: MUSIC_ASSET_ID,
      startSec: 1,
    });
    expect(parsed).toEqual({
      id: "m1",
      assetId: MUSIC_ASSET_ID,
      url: null,
      title: null,
      startSec: 1,
      endSec: null,
      sourceStartSec: 0,
      volume: 35,
      fadeInSec: 0,
      fadeOutSec: 0,
    });
  });

  test("accepts blocks in order plus clip-wide ducking", () => {
    const parsed = studioEditsSchema.parse({
      music: {
        blocks: [block("a", 0, 5, { assetId: MUSIC_ASSET_ID }), block("b", 5, null)],
        ducking: true,
      },
    });
    expect(parsed.music.blocks).toHaveLength(2);
    expect(parsed.music.blocks[0]!.assetId).toBe(MUSIC_ASSET_ID);
    expect(parsed.music.ducking).toBe(true);
  });

  test("rejects a malformed block assetId", () => {
    expect(() =>
      studioEditsSchema.parse({
        music: { blocks: [{ id: "a", assetId: "not-a-uuid", startSec: 0 }] },
      }),
    ).toThrow();
  });

  test("a block needs an assetId or a url", () => {
    expect(() => studioMusicBlockSchema.parse({ id: "a", startSec: 0 })).toThrow();
    expect(
      studioMusicBlockSchema.safeParse({ id: "a", url: null, assetId: null, startSec: 0 })
        .success,
    ).toBe(false);
  });

  test("endSec must be greater than startSec", () => {
    expect(() => studioMusicBlockSchema.parse(block("a", 5, 5))).toThrow();
    expect(() => studioMusicBlockSchema.parse(block("a", 5, 4))).toThrow();
    expect(studioMusicBlockSchema.parse(block("a", 5, 5.5)).endSec).toBe(5.5);
  });

  test("rejects negative or non-finite times and out-of-range volume", () => {
    expect(() => studioMusicBlockSchema.parse(block("a", -1, null))).toThrow();
    expect(() =>
      studioMusicBlockSchema.parse(block("a", 0, null, { sourceStartSec: -1 })),
    ).toThrow();
    expect(() =>
      studioMusicBlockSchema.parse(block("a", Number.POSITIVE_INFINITY, null)),
    ).toThrow();
    expect(() =>
      studioMusicBlockSchema.parse(block("a", 0, null, { volume: 101 })),
    ).toThrow();
  });

  test("blocks must be in timeline order and cannot overlap", () => {
    expect(() =>
      studioMusicSchema.parse({ blocks: [block("a", 5, 8), block("b", 0, 3)] }),
    ).toThrow();
    expect(() =>
      studioMusicSchema.parse({ blocks: [block("a", 0, 6), block("b", 5, 8)] }),
    ).toThrow();
    // Touching blocks are fine.
    expect(
      studioMusicSchema.parse({ blocks: [block("a", 0, 5), block("b", 5, 8)] }).blocks,
    ).toHaveLength(2);
  });

  test("only the last block may have a null endSec", () => {
    expect(() =>
      studioMusicSchema.parse({ blocks: [block("a", 0, null), block("b", 5, 8)] }),
    ).toThrow();
    expect(
      studioMusicSchema.parse({ blocks: [block("a", 0, 5), block("b", 5, null)] }).blocks,
    ).toHaveLength(2);
  });

  test("block ids must be unique", () => {
    expect(() =>
      studioMusicSchema.parse({ blocks: [block("a", 0, 2), block("a", 3, 5)] }),
    ).toThrow();
  });

  test("caps the lane at STUDIO_EDIT_LIMITS.musicBlocks", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        block(`m${index}`, index * 2, index * 2 + 1),
      );
    expect(
      studioMusicSchema.parse({ blocks: many(STUDIO_EDIT_LIMITS.musicBlocks) }).blocks,
    ).toHaveLength(STUDIO_EDIT_LIMITS.musicBlocks);
    expect(() =>
      studioMusicSchema.parse({ blocks: many(STUDIO_EDIT_LIMITS.musicBlocks + 1) }),
    ).toThrow();
  });

  test("exposes a positive minimum block length", () => {
    expect(MUSIC_BLOCK_MIN_DURATION_SEC).toBeGreaterThan(0);
  });

  test("studioEditsEqual compares the logo's free centre", () => {
    const at = (center: unknown) => studioEditsSchema.parse({ logo: { center } });
    expect(studioEditsEqual(at({ xPct: 20, yPct: 30 }), at({ xPct: 20, yPct: 30 }))).toBe(true);
    expect(studioEditsEqual(at({ xPct: 20, yPct: 30 }), at({ xPct: 20, yPct: 31 }))).toBe(false);
    expect(studioEditsEqual(at({ xPct: 20, yPct: 30 }), at(null))).toBe(false);
    expect(studioEditsEqual(at(null), studioEditsSchema.parse({}))).toBe(true);
  });

  describe("studioEditsEqual over music blocks", () => {
    const withBlocks = (blocks: unknown[], ducking = false) =>
      studioEditsSchema.parse({ music: { blocks, ducking } });

    test("equal for separately allocated identical lanes", () => {
      const left = withBlocks([block("a", 0, 5), block("b", 5, null)]);
      const right = withBlocks([block("a", 0, 5), block("b", 5, null)]);
      expect(studioEditsEqual(left, right)).toBe(true);
    });

    test("detects a change in every block field and in ducking", () => {
      const base = withBlocks([block("a", 0, 5, { assetId: MUSIC_ASSET_ID })]);
      const variants: Record<string, unknown>[] = [
        { id: "z" },
        { assetId: null },
        { url: "https://cdn.example/other.mp3" },
        { title: "Other" },
        { startSec: 1 },
        { endSec: 6 },
        { endSec: null },
        { sourceStartSec: 2 },
        { volume: 50 },
        { fadeInSec: 1 },
        { fadeOutSec: 1 },
      ];
      for (const variant of variants) {
        const other = withBlocks([block("a", 0, 5, { assetId: MUSIC_ASSET_ID, ...variant })]);
        expect(studioEditsEqual(base, other)).toBe(false);
      }
      expect(studioEditsEqual(base, withBlocks(base.music.blocks, true))).toBe(false);
    });

    test("detects an added or removed block", () => {
      const one = withBlocks([block("a", 0, 5)]);
      const two = withBlocks([block("a", 0, 5), block("b", 5, null)]);
      expect(studioEditsEqual(one, two)).toBe(false);
      expect(studioEditsEqual(two, withBlocks([]))).toBe(false);
    });
  });

  test("accepts a well-formed sfx placement with default volume/title", () => {
    const parsed = studioSfxPlacementSchema.parse({
      id: "sfx-1",
      assetId: "3f3e3d3c-3b3a-4939-8837-363534333231",
      startSec: 4.5,
    });
    expect(parsed).toEqual({
      id: "sfx-1",
      assetId: "3f3e3d3c-3b3a-4939-8837-363534333231",
      title: null,
      startSec: 4.5,
      volume: 80,
    });
  });

  test("rejects an sfx placement with a non-uuid assetId, negative startSec, or out-of-range volume", () => {
    expect(() =>
      studioSfxPlacementSchema.parse({
        id: "sfx-1",
        assetId: "not-a-uuid",
        startSec: 0,
      }),
    ).toThrow();
    expect(() =>
      studioSfxPlacementSchema.parse({
        id: "sfx-1",
        assetId: "3f3e3d3c-3b3a-4939-8837-363534333231",
        startSec: -1,
      }),
    ).toThrow();
    expect(() =>
      studioSfxPlacementSchema.parse({
        id: "sfx-1",
        assetId: "3f3e3d3c-3b3a-4939-8837-363534333231",
        startSec: 0,
        volume: 101,
      }),
    ).toThrow();
  });

  test("studioEditsSchema.sfx caps at 20 placements", () => {
    const sfx = Array.from({ length: 21 }, (_, index) => ({
      id: `sfx-${index}`,
      assetId: "3f3e3d3c-3b3a-4939-8837-363534333231",
      startSec: index,
    }));
    expect(() => studioEditsSchema.parse({ sfx })).toThrow();
    expect(() =>
      studioEditsSchema.parse({ sfx: sfx.slice(0, 20) }),
    ).not.toThrow();
  });
});

describe("computeSpeechWindows (auto-ducking v1)", () => {
  test("returns [] for no words", () => {
    expect(computeSpeechWindows([], 30)).toEqual([]);
  });

  test("returns [] for a non-positive clip duration", () => {
    expect(computeSpeechWindows([{ startSec: 1, endSec: 2 }], 0)).toEqual([]);
  });

  test("pads a single word by padSec on both sides", () => {
    const windows = computeSpeechWindows([{ startSec: 5, endSec: 6 }], 30);
    expect(windows).toEqual([
      { startSec: 5 - DUCKING_DEFAULTS.padSec, endSec: 6 + DUCKING_DEFAULTS.padSec },
    ]);
  });

  test("merges words closer together than mergeGapSec into one window", () => {
    // Gap between word 1's end (2) and word 2's start (2.2) is 0.2s, well
    // under the default 0.45s mergeGapSec once padding is applied.
    const windows = computeSpeechWindows(
      [
        { startSec: 1, endSec: 2 },
        { startSec: 2.2, endSec: 3 },
      ],
      30,
    );
    expect(windows.length).toBe(1);
    expect(windows[0].startSec).toBeCloseTo(1 - DUCKING_DEFAULTS.padSec, 5);
    expect(windows[0].endSec).toBeCloseTo(3 + DUCKING_DEFAULTS.padSec, 5);
  });

  test("keeps far-apart words as separate windows", () => {
    const windows = computeSpeechWindows(
      [
        { startSec: 1, endSec: 2 },
        { startSec: 10, endSec: 11 },
      ],
      30,
    );
    expect(windows.length).toBe(2);
  });

  test("clamps padding at 0 and at the clip duration", () => {
    const windows = computeSpeechWindows(
      [{ startSec: 0.05, endSec: 29.95 }],
      30,
    );
    expect(windows).toEqual([{ startSec: 0, endSec: 30 }]);
  });
});

describe("duckingGainMultiplierAt (auto-ducking v1)", () => {
  const window = { startSec: 10, endSec: 12 };

  test("returns 1 for empty windows", () => {
    expect(duckingGainMultiplierAt(10, [])).toBe(1);
  });

  test("returns 1 well outside any window", () => {
    expect(duckingGainMultiplierAt(0, [window])).toBe(1);
  });

  test("returns duckedGainFraction fully inside a window", () => {
    expect(duckingGainMultiplierAt(11, [window])).toBe(
      DUCKING_DEFAULTS.duckedGainFraction,
    );
    expect(duckingGainMultiplierAt(10, [window])).toBe(
      DUCKING_DEFAULTS.duckedGainFraction,
    );
    expect(duckingGainMultiplierAt(12, [window])).toBe(
      DUCKING_DEFAULTS.duckedGainFraction,
    );
  });

  test("ramps down across the attack window before the window starts", () => {
    const attackStart = window.startSec - DUCKING_DEFAULTS.attackSec;
    expect(duckingGainMultiplierAt(attackStart, [window])).toBeCloseTo(1, 5);
    const mid = attackStart + DUCKING_DEFAULTS.attackSec / 2;
    const midValue = duckingGainMultiplierAt(mid, [window]);
    expect(midValue).toBeGreaterThan(DUCKING_DEFAULTS.duckedGainFraction);
    expect(midValue).toBeLessThan(1);
  });

  test("ramps up across the release window after the window ends", () => {
    const releaseEnd = window.endSec + DUCKING_DEFAULTS.releaseSec;
    expect(duckingGainMultiplierAt(releaseEnd, [window])).toBeCloseTo(1, 5);
    const mid = window.endSec + DUCKING_DEFAULTS.releaseSec / 2;
    const midValue = duckingGainMultiplierAt(mid, [window]);
    expect(midValue).toBeGreaterThan(DUCKING_DEFAULTS.duckedGainFraction);
    expect(midValue).toBeLessThan(1);
  });

  test("adjacent windows take the minimum multiplier in overlapping ramp regions", () => {
    // Second window starts before the first window's release ramp finishes,
    // so at a point in the overlap the correct answer is the quieter
    // (lower) of the two candidate multipliers, not either one alone.
    const first = { startSec: 0, endSec: 2 };
    const second = { startSec: 2.2, endSec: 4 };
    const t = 2.1; // inside first's release ramp AND second's attack ramp
    const expected = Math.min(
      duckingGainMultiplierAt(t, [first]),
      duckingGainMultiplierAt(t, [second]),
    );
    expect(duckingGainMultiplierAt(t, [first, second])).toBeCloseTo(
      expected,
      10,
    );
    expect(duckingGainMultiplierAt(t, [first, second])).toBeLessThanOrEqual(
      expected + 1e-9,
    );
  });
});

// M1+M2 (vizard-parity.md "Music/SFX library"): moved from the worker-only
// ducking.test.ts — capDuckingWindows and extractSpeechWordIntervals are now
// shared by the worker's render-time volume automation AND the studio
// preview's live gain node, so their tests live where the shared code does.
describe("capDuckingWindows", () => {
  test("is a no-op at or under the cap", () => {
    const windows: DuckingWindow[] = [
      { startSec: 0, endSec: 1 },
      { startSec: 2, endSec: 3 },
    ];
    expect(capDuckingWindows(windows)).toEqual(windows);
    expect(capDuckingWindows(windows, 2)).toEqual(windows);
  });

  test("merges the smallest-gap pair repeatedly until at most maxWindows remain", () => {
    // 10 windows, each 0.5s long, spaced with a mix of gaps — smallest gaps
    // (0.1s) sit between windows 2-3 and 5-6.
    const windows: DuckingWindow[] = [
      { startSec: 0, endSec: 0.5 },
      { startSec: 1, endSec: 1.5 }, // gap to next: 0.1 (smallest)
      { startSec: 1.6, endSec: 2.1 },
      { startSec: 3, endSec: 3.5 },
      { startSec: 4.5, endSec: 5 }, // gap to next: 0.1 (smallest, tied)
      { startSec: 5.1, endSec: 5.6 },
      { startSec: 7, endSec: 7.5 },
      { startSec: 9, endSec: 9.5 },
    ];
    const capped = capDuckingWindows(windows, 6);
    expect(capped.length).toBe(6);
    // Every original window's span must still be covered by SOME merged
    // window — merging must never drop a speech moment.
    for (const original of windows) {
      const covered = capped.some(
        (merged) =>
          merged.startSec <= original.startSec &&
          merged.endSec >= original.endSec,
      );
      expect(covered).toBe(true);
    }
  });

  test("caps a large window count down to MAX_DUCKING_WINDOWS by default", () => {
    const windows: DuckingWindow[] = Array.from({ length: 60 }, (_, i) => ({
      startSec: i * 2,
      endSec: i * 2 + 0.3,
    }));
    const capped = capDuckingWindows(windows);
    expect(capped.length).toBe(MAX_DUCKING_WINDOWS);
  });
});

describe("extractSpeechWordIntervals", () => {
  test("no timeMap: subtracts clipStartSec directly (byte-identical to caption remap's uncut path)", () => {
    const utterances = [makeUtterance([["hello", 100, 100.5], ["world", 100.5, 101]])];
    const intervals = extractSpeechWordIntervals(utterances, 100, null);
    expect(intervals).toEqual([
      { startSec: 0, endSec: 0.5 },
      { startSec: 0.5, endSec: 1 },
    ]);
  });

  test("falls back to utterance-level interval when a transcript has no per-word timings", () => {
    const utterance: TranscriptUtterance = {
      index: 0,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec: 100,
      endSec: 102,
      text: "hello world",
      confidence: 0.9,
      words: [],
    };
    const intervals = extractSpeechWordIntervals([utterance], 100, null);
    expect(intervals).toEqual([{ startSec: 0, endSec: 2 }]);
  });
});

// M1+M2 parity: both consumers (the worker's render-time volume automation
// and the studio preview's live gain node) are required to compose the SAME
// three functions in the SAME order — extract -> compute -> cap — with no
// consumer-specific fallback logic of its own. This fixture (word-less
// utterances) is the exact case that used to fork: the preview's old inline
// `utterances.flatMap(u => u.words)` produced zero intervals (and thus no
// ducking) for a word-less transcript, while the worker's copy of
// `extractSpeechWordIntervals` already had the utterance-level fallback and
// ducked normally. Composing the shared pipeline the same way from any call
// site must always produce identical windows.
describe("ducking pipeline parity (M1+M2 — extract -> compute -> cap shared by worker and preview)", () => {
  test("word-less utterances produce identical windows via the shared pipeline regardless of call site", () => {
    const utterances: TranscriptUtterance[] = [
      {
        index: 0,
        speaker: 0,
        speakerLabel: "Speaker 1",
        startSec: 2,
        endSec: 4,
        text: "hello world",
        confidence: 0.9,
        words: [],
      },
      {
        index: 1,
        speaker: 0,
        speakerLabel: "Speaker 1",
        startSec: 5,
        endSec: 7,
        text: "goodbye now",
        confidence: 0.9,
        words: [],
      },
    ];
    const clipStartSec = 0;
    const clipDurationSec = 10;

    const runPipeline = () =>
      capDuckingWindows(
        computeSpeechWindows(
          extractSpeechWordIntervals(utterances, clipStartSec, null),
          clipDurationSec,
        ),
      );

    const fromWorkerCallSite = runPipeline();
    const fromPreviewCallSite = runPipeline();

    expect(fromWorkerCallSite).toEqual(fromPreviewCallSite);
    // Sanity: word-less utterances actually produced non-empty ducking
    // windows (the bug this guards against: zero windows == no ducking).
    expect(fromWorkerCallSite.length).toBeGreaterThan(0);
  });
});

describe("applyStudioEditsToAllSchema (bulk apply request body)", () => {
  test("excludeClipId is optional", () => {
    const patch = { title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } };
    const parsed = applyStudioEditsToAllSchema.parse({
      patch,
    });
    expect(parsed.excludeClipId).toBeUndefined();
    expect(parsed.patches).toHaveLength(1);
    expect(parsed.patches[0]!.title.positionY).toBe(12);
  });

  test("accepts one grouped title request", () => {
    const parsed = applyStudioEditsToAllSchema.parse({ patches: [{ title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }] });
    expect(parsed.patches).toHaveLength(1);
  });

  test("rejects duplicate fields and mixed single/grouped requests", () => {
    expect(() =>
      applyStudioEditsToAllSchema.parse({
        patches: [{ title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }, { title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }],
      }),
    ).toThrow();
    expect(() =>
      applyStudioEditsToAllSchema.parse({
        patch: { title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } },
        patches: [{ title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }],
      }),
    ).toThrow();
  });

  test("accepts a well-formed excludeClipId", () => {
    const parsed = applyStudioEditsToAllSchema.parse({
      patch: { title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } },
      excludeClipId: "3f3e3d3c-3b3a-4939-8837-363534333231",
    });
    expect(parsed.excludeClipId).toBe("3f3e3d3c-3b3a-4939-8837-363534333231");
  });

  test("rejects a non-uuid excludeClipId", () => {
    expect(() =>
      applyStudioEditsToAllSchema.parse({
        patch: { title: { style: {}, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } },
        excludeClipId: "not-a-uuid",
      }),
    ).toThrow();
  });
});

describe("studioEdits.captionEmphasis", () => {
  test("is absent by default and keeps overrides by Word Key", () => {
    expect(studioEditsSchema.parse({}).captionEmphasis).toBeUndefined();
    const parsed = studioEditsSchema.parse({ captionEmphasis: { "1200": "hero", "1500": "pair", "1800": "plain" } });
    expect(parsed.captionEmphasis).toEqual({ "1200": "hero", "1500": "pair", "1800": "plain" });
  });

  test("rejects unknown values, keys that are not whole milliseconds, and more than 2,000 entries", () => {
    expect(studioEditsSchema.safeParse({ captionEmphasis: { "1200": "big" } }).success).toBe(false);
    expect(studioEditsSchema.safeParse({ captionEmphasis: { "1.2": "hero" } }).success).toBe(false);
    expect(studioEditsSchema.safeParse({ captionEmphasis: { "-5": "hero" } }).success).toBe(false);
    const entries = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [String(index), "plain"]));
    expect(studioEditsSchema.safeParse({ captionEmphasis: entries(2000) }).success).toBe(true);
    expect(studioEditsSchema.safeParse({ captionEmphasis: entries(2001) }).success).toBe(false);
  });

  test("studioEditsEqual compares it, treating absent and empty alike", () => {
    const base = studioEditsSchema.parse({});
    const hero = studioEditsSchema.parse({ captionEmphasis: { "1200": "hero" } });
    expect(studioEditsEqual(base, studioEditsSchema.parse({ captionEmphasis: {} }))).toBe(true);
    expect(studioEditsEqual(base, hero)).toBe(false);
    expect(studioEditsEqual(hero, studioEditsSchema.parse({ captionEmphasis: { "1200": "pair" } }))).toBe(false);
    expect(studioEditsEqual(hero, studioEditsSchema.parse({ captionEmphasis: { "1300": "hero" } }))).toBe(false);
    expect(studioEditsEqual(hero, studioEditsSchema.parse({ captionEmphasis: { "1200": "hero" } }))).toBe(true);
  });

  test("stays per clip: the apply-to-all patch cannot carry it", () => {
    expect(applyStudioEditsPatchSchema.safeParse({ captionEmphasis: { "1200": "hero" } }).success).toBe(false);
  });
});

describe("studioEdits.captionEmojis", () => {
  test("is absent by default and keeps emojis by Word Key", () => {
    expect(studioEditsSchema.parse({}).captionEmojis).toBeUndefined();
    const parsed = studioEditsSchema.parse({ captionEmojis: { "1200": { id: "fire" }, "1500": { id: "thumbs-up", tone: 2 } } });
    expect(parsed.captionEmojis).toEqual({ "1200": { id: "fire" }, "1500": { id: "thumbs-up", tone: 2 } });
    expect(studioEditsSchema.safeParse({ captionEmojis: { "1200": { id: "fire", tone: 9 } } }).success).toBe(false);
  });

  test("withCaptionEmojis sets and removes entries, stores empty as absent and refuses more than 500", () => {
    const base = studioEditsSchema.parse({});
    const one = withCaptionEmojis(base, { "1200": { id: "fire" } })!;
    expect(one.captionEmojis).toEqual({ "1200": { id: "fire" } });
    expect(base.captionEmojis).toBeUndefined();
    const cleared = withCaptionEmojis(one, { "1200": null })!;
    expect("captionEmojis" in cleared).toBe(false);
    const full = withCaptionEmojis(base, Object.fromEntries(Array.from({ length: 500 }, (_, index) => [String(index), { id: "fire" }])))!;
    expect(withCaptionEmojis(full, { "9000": { id: "fire" } })).toBeNull();
    expect(withCaptionEmojis(full, { "0": null, "9000": { id: "fire" } })).not.toBeNull();
  });

  test("studioEditsEqual compares id and tone, treating absent and empty alike", () => {
    const base = studioEditsSchema.parse({});
    const fire = studioEditsSchema.parse({ captionEmojis: { "1200": { id: "fire" } } });
    expect(studioEditsEqual(base, studioEditsSchema.parse({ captionEmojis: {} }))).toBe(true);
    expect(studioEditsEqual(base, fire)).toBe(false);
    expect(studioEditsEqual(fire, studioEditsSchema.parse({ captionEmojis: { "1200": { id: "fire" } } }))).toBe(true);
    expect(studioEditsEqual(fire, studioEditsSchema.parse({ captionEmojis: { "1200": { id: "rocket" } } }))).toBe(false);
    expect(studioEditsEqual(fire, studioEditsSchema.parse({ captionEmojis: { "1200": { id: "fire", tone: 1 } } }))).toBe(false);
    expect(studioEditsEqual(fire, studioEditsSchema.parse({ captionEmojis: { "1300": { id: "fire" } } }))).toBe(false);
  });

  test("stays per clip: the apply-to-all patch cannot carry it", () => {
    expect(applyStudioEditsPatchSchema.safeParse({ captionEmojis: { "1200": { id: "fire" } } }).success).toBe(false);
  });
});

describe("studioEdits.motionGraphics", () => {
  const graphic = (id: string, overrides: Record<string, unknown> = {}) => ({ id, templateId: "big-number-classic", startSec: 1, endSec: 4, ...overrides });

  test("an old document without the key parses to none, and the default edits hold none", () => {
    expect(studioEditsSchema.parse({}).motionGraphics).toEqual([]);
    expect(studioEditsSchema.parse(undefined).motionGraphics).toEqual([]);
  });

  test("parses graphics with their defaults, up to the limit, with unique ids", () => {
    expect(STUDIO_EDIT_LIMITS.motionGraphics).toBe(20);
    expect(studioEditsSchema.parse({ motionGraphics: [graphic("a")] }).motionGraphics[0]).toMatchObject({ id: "a", scale: 1, hideCaptions: false, fields: {} });
    const many = (count: number) => Array.from({ length: count }, (_, index) => graphic(`g${index}`));
    expect(studioEditsSchema.safeParse({ motionGraphics: many(20) }).success).toBe(true);
    expect(studioEditsSchema.safeParse({ motionGraphics: many(21) }).success).toBe(false);
    expect(studioEditsSchema.safeParse({ motionGraphics: [graphic("a"), graphic("a", { startSec: 6, endSec: 8 })] }).success).toBe(false);
    // Overlapping graphics are fine: they stack.
    expect(studioEditsSchema.safeParse({ motionGraphics: [graphic("a"), graphic("b")] }).success).toBe(true);
  });

  test("studioEditsEqual sees every change to a graphic", () => {
    const base = studioEditsSchema.parse({ motionGraphics: [graphic("a", { fields: { value: "1M" }, fonts: { title: "Anton" }, colours: { text: "#000000" } })] });
    expect(studioEditsEqual(base, studioEditsSchema.parse({ motionGraphics: [graphic("a", { fields: { value: "1M" }, fonts: { title: "Anton" }, colours: { text: "#000000" } })] }))).toBe(true);
    const changed = (patch: Record<string, unknown>) => ({ ...base, motionGraphics: [{ ...base.motionGraphics[0]!, ...patch }] });
    for (const patch of [
      { templateId: "reply-to-comment-classic" },
      { startSec: 2 },
      { endSec: 5 },
      { centerX: 40 },
      { centerY: 40 },
      { scale: 1.2 },
      { hideCaptions: true },
      { fields: { value: "2M" } },
      { fields: { value: "1M", label: "x" } },
      { fonts: { title: "Inter" } },
      { fonts: { title: "Anton", body: "Inter" } },
      { colours: { text: "#FFFFFF" } },
      { images: { avatar: { kind: "visual_asset", id: "33333333-3333-4333-8333-333333333333", fingerprint: "a".repeat(64) } } },
    ]) expect([patch, studioEditsEqual(base, changed(patch))]).toEqual([patch, false]);
    expect(studioEditsEqual(base, { ...base, motionGraphics: [] })).toBe(false);
  });
});

describe("studioEdits.mediaOverlays", () => {
  const asset = { kind: "visual_asset" as const, id: "6f2a0d6e-3c1b-4f7a-9a51-2b8c4d0e9f10", fingerprint: "a".repeat(32) };
  const overlay = (overrides: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(),
    asset,
    startSec: 1,
    endSec: 3,
    ...overrides,
  });
  const issuesOf = (value: unknown) => {
    const parsed = studioEditsSchema.safeParse(value);
    return parsed.success ? [] : parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  };

  test("exports the limits; a document without overlays parses to []; a bare overlay gets the defaults", () => {
    expect(MEDIA_OVERLAY_LIMITS).toEqual({
      count: 20, simultaneous: 4, minDurationSec: 0.5, imageDefaultDurationSec: 2, scaleMin: 0.05, scaleMax: 2, cropMinFraction: 0.05,
      maxSourceStartSec: 86400,
    });
    expect(studioEditsSchema.parse(undefined).mediaOverlays).toEqual([]);
    expect(studioEditsSchema.parse({}).mediaOverlays).toEqual([]);
    const parsed = studioMediaOverlaySchema.parse(overlay());
    expect(parsed).toMatchObject({
      sourceStartSec: 0, centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0, crop: { x: 0, y: 0, width: 1, height: 1 },
    });
  });

  test("refuses each bad overlay with a path and a message", () => {
    const cases: Array<[string, unknown, string, string]> = [
      ["end at start", { mediaOverlays: [overlay({ endSec: 1 })] }, "mediaOverlays.0.endSec", "endSec must be greater than startSec"],
      ["end before start", { mediaOverlays: [overlay({ endSec: 0.5 })] }, "mediaOverlays.0.endSec", "endSec must be greater than startSec"],
      ["shorter than 0.5 s", { mediaOverlays: [overlay({ endSec: 1.49 })] }, "mediaOverlays.0.endSec", "a media overlay must last at least 0.5 seconds"],
      ["crop past the right edge", { mediaOverlays: [overlay({ crop: { x: 0.5, y: 0, width: 0.6, height: 1 } })] }, "mediaOverlays.0.crop.width", "the crop cannot pass the right edge of the picture"],
      ["crop past the bottom edge", { mediaOverlays: [overlay({ crop: { x: 0, y: 0.3, width: 1, height: 0.75 } })] }, "mediaOverlays.0.crop.height", "the crop cannot pass the bottom edge of the picture"],
      ["crop width under 0.05", { mediaOverlays: [overlay({ crop: { x: 0, y: 0, width: 0.04, height: 1 } })] }, "mediaOverlays.0.crop.width", ""],
      ["crop height under 0.05", { mediaOverlays: [overlay({ crop: { x: 0, y: 0, width: 1, height: 0.049 } })] }, "mediaOverlays.0.crop.height", ""],
      ["rotation -180", { mediaOverlays: [overlay({ rotationDeg: -180 })] }, "mediaOverlays.0.rotationDeg", ""],
      ["rotation over 180", { mediaOverlays: [overlay({ rotationDeg: 180.5 })] }, "mediaOverlays.0.rotationDeg", ""],
      ["scale under 0.05", { mediaOverlays: [overlay({ scale: 0.04 })] }, "mediaOverlays.0.scale", ""],
      ["scale over 2", { mediaOverlays: [overlay({ scale: 2.01 })] }, "mediaOverlays.0.scale", ""],
      ["an unknown key", { mediaOverlays: [overlay({ opacity: 1 })] }, "mediaOverlays.0", ""],
      ["an unknown crop key", { mediaOverlays: [overlay({ crop: { x: 0, y: 0, width: 1, height: 1, z: 0 } })] }, "mediaOverlays.0.crop", ""],
    ];
    for (const [label, value, path, message] of cases) {
      const issues = issuesOf(value);
      expect({ label, issues: issues.length > 0 }).toEqual({ label, issues: true });
      const issue = issues.find((candidate) => candidate.path === path);
      expect({ label, path: issue?.path }).toEqual({ label, path });
      expect(issue!.message.length).toBeGreaterThan(0);
      if (message) expect({ label, message: issue!.message }).toEqual({ label, message });
    }
  });

  test("measures the 0.5 s minimum in whole milliseconds and caps sourceStartSec", () => {
    // 0.563 - 0.063 is 0.49999999999999994 in floating point; the rebase keeps this range, so the schema must too.
    expect(issuesOf({ mediaOverlays: [overlay({ startSec: 0.063, endSec: 0.563 })] })).toEqual([]);
    expect(mediaOverlayLastsLongEnough(0.063, 0.563)).toBe(true);
    expect(mediaOverlayLastsLongEnough(1, 1.499)).toBe(false);
    // The endpoints need no millisecond grid: one duration comparison with a float tolerance.
    expect(issuesOf({ mediaOverlays: [overlay({ startSec: 0.0005, endSec: 0.5005 })] })).toEqual([]);
    expect(mediaOverlayLastsLongEnough(0.0005, 0.5005)).toBe(true);
    expect(mediaOverlayLastsLongEnough(0.00049, 0.4995)).toBe(false);
    expect(issuesOf({ mediaOverlays: [overlay({ startSec: 0.00049, endSec: 0.4995 })] }).map((issue) => issue.path))
      .toEqual(["mediaOverlays.0.endSec"]);
    expect(issuesOf({ mediaOverlays: [overlay({ sourceStartSec: MEDIA_OVERLAY_LIMITS.maxSourceStartSec })] })).toEqual([]);
    expect(issuesOf({ mediaOverlays: [overlay({ sourceStartSec: MEDIA_OVERLAY_LIMITS.maxSourceStartSec + 0.001 })] }).map((issue) => issue.path))
      .toEqual(["mediaOverlays.0.sourceStartSec"]);
  });

  test("refuses duplicate ids, more than 20 overlays, and more than 4 at one instant", () => {
    const one = overlay();
    expect(issuesOf({ mediaOverlays: [one, { ...one }] })).toContainEqual({ path: "mediaOverlays", message: "media overlay ids must be unique" });

    const twentyOne = Array.from({ length: 21 }, (_, index) => overlay({ startSec: index * 2, endSec: index * 2 + 1 }));
    expect(issuesOf({ mediaOverlays: twentyOne.slice(0, 20) })).toEqual([]);
    expect(issuesOf({ mediaOverlays: twentyOne }).map((issue) => issue.path)).toContain("mediaOverlays");

    const stacked = (count: number) => Array.from({ length: count }, () => overlay({ startSec: 0, endSec: 5 }));
    expect(issuesOf({ mediaOverlays: stacked(4) })).toEqual([]);
    expect(issuesOf({ mediaOverlays: stacked(5) })).toContainEqual({ path: "mediaOverlays", message: "no more than 4 media overlays may show at once" });
    // Touching ends do not overlap: four over [0, 5) and a fifth from 5.
    expect(issuesOf({ mediaOverlays: [...stacked(4), overlay({ startSec: 5, endSec: 6 })] })).toEqual([]);
    // A fifth that starts inside the others' range does overlap.
    expect(issuesOf({ mediaOverlays: [...stacked(4), overlay({ startSec: 4.9, endSec: 6 })] }).map((issue) => issue.message))
      .toContain("no more than 4 media overlays may show at once");
  });

  test("accepts crop edges that meet the picture edge within float slack", () => {
    expect(issuesOf({ mediaOverlays: [overlay({ crop: { x: 0.7, y: 0.9, width: 0.3, height: 0.1 } })] })).toEqual([]);
    expect(issuesOf({ mediaOverlays: [overlay({ crop: { x: 0.95, y: 0.95, width: 0.05, height: 0.05 } })] })).toEqual([]);
    expect(issuesOf({ mediaOverlays: [overlay({ rotationDeg: 180, scale: 2 })] })).toEqual([]);
    expect(issuesOf({ mediaOverlays: [overlay({ rotationDeg: -179.9, scale: 0.05 })] })).toEqual([]);
  });

  test("studioEditsEqual compares every overlay field, in order", () => {
    const first = overlay();
    const second = overlay({ startSec: 4, endSec: 6 });
    const edits = (overlays: unknown[]) => studioEditsSchema.parse({ mediaOverlays: overlays });
    const base = edits([first, second]);
    expect(studioEditsEqual(base, edits([first, second]))).toBe(true);
    expect(studioEditsEqual(base, edits([second, first]))).toBe(false);
    expect(studioEditsEqual(base, edits([first]))).toBe(false);
    const changes: Record<string, unknown>[] = [
      { rotationDeg: 15 },
      { crop: { x: 0.1, y: 0, width: 0.9, height: 1 } },
      { scale: 0.5 },
      { centerXPct: 40 },
      { centerYPct: 60 },
      { startSec: 1.5 },
      { endSec: 2.5 },
      { sourceStartSec: 3 },
      { asset: { ...asset, id: crypto.randomUUID() } },
      { asset: { ...asset, fingerprint: "b".repeat(32) } },
    ];
    for (const change of changes) {
      expect({ change, equal: studioEditsEqual(base, edits([{ ...first, ...change }, second])) }).toEqual({ change, equal: false });
    }
  });
});

describe("studioEdits.transitions and studioEdits.animations", () => {
  const blockId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const animationBlock = (n: number, startSec: number, endSec: number) => ({
    id: blockId(n),
    type: "zoom-in" as const,
    startSec,
    endSec,
  });
  const seam = (sourceMs: number, type = "wink") => ({ sourceMs, type });

  test("default to Auto off, no seam records and no blocks", () => {
    for (const parsed of [studioEditsSchema.parse(undefined), studioEditsSchema.parse({})]) {
      expect(parsed.transitions).toEqual({ auto: { enabled: false, type: "flash-black" }, seams: [] });
      expect(parsed.animations).toEqual({ autoZoom: { enabled: false, style: "slow-push" }, blocks: [] });
    }
  });

  test("a stored whole-clip transition is ignored, not kept", () => {
    const parsed = studioEditsSchema.parse({ transition: { type: "fade", durationSec: 0.4 } });
    expect("transition" in parsed).toBe(false);
  });

  test("seam records fill the default duration and must be strictly increasing", () => {
    const parsed = studioEditsSchema.parse({ transitions: { auto: { enabled: true, type: "wink" }, seams: [seam(1000), seam(2000, "none")] } });
    expect(parsed.transitions.seams[0]!.durationSec).toBe(0.5);
    expect(studioEditsSchema.safeParse({ transitions: { auto: { enabled: false, type: "wink" }, seams: [seam(2000), seam(1000)] } }).success).toBe(false);
    expect(studioEditsSchema.safeParse({ transitions: { auto: { enabled: false, type: "wink" }, seams: [seam(1000), seam(1000)] } }).success).toBe(false);
  });

  test("seam records are capped at 128", () => {
    const seams = (count: number) => Array.from({ length: count }, (_, index) => seam(index * 1000));
    expect(studioEditsSchema.safeParse({ transitions: { auto: { enabled: false, type: "wink" }, seams: seams(128) } }).success).toBe(true);
    expect(studioEditsSchema.safeParse({ transitions: { auto: { enabled: false, type: "wink" }, seams: seams(129) } }).success).toBe(false);
  });

  test("blocks are at least 0.2 s long, ordered, unique and never overlap", () => {
    const parse = (blocks: unknown[]) =>
      studioEditsSchema.safeParse({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks } }).success;
    expect(parse([animationBlock(1, 0, 0.2), animationBlock(2, 0.2, 1)])).toBe(true);
    expect(parse([animationBlock(1, 0, 0.19)])).toBe(false);
    expect(parse([animationBlock(1, 2, 3), animationBlock(2, 0, 1)])).toBe(false);
    expect(parse([animationBlock(1, 0, 1), animationBlock(2, 0.9, 2)])).toBe(false);
    expect(parse([animationBlock(1, 0, 1), animationBlock(1, 1, 2)])).toBe(false);
  });

  test("blocks are capped at 40", () => {
    const blocks = (count: number) => Array.from({ length: count }, (_, index) => animationBlock(index + 1, index * 2, index * 2 + 1));
    const parse = (count: number) =>
      studioEditsSchema.safeParse({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: blocks(count) } }).success;
    expect(parse(40)).toBe(true);
    expect(parse(41)).toBe(false);
  });

  test("studioEditsEqual compares every seam and block field", () => {
    const base = studioEditsSchema.parse({
      transitions: { auto: { enabled: true, type: "wink" }, seams: [seam(1000)] },
      animations: { autoZoom: { enabled: true, style: "punch-in" }, blocks: [animationBlock(1, 0, 1)] },
    });
    const same = studioEditsSchema.parse(structuredClone(base));
    expect(studioEditsEqual(base, same)).toBe(true);
    const changes = [
      { transitions: { ...base.transitions, auto: { enabled: false, type: "wink" } } },
      { transitions: { ...base.transitions, auto: { enabled: true, type: "blur" } } },
      { transitions: { ...base.transitions, seams: [] } },
      { transitions: { ...base.transitions, seams: [{ ...base.transitions.seams[0]!, sourceMs: 1001 }] } },
      { transitions: { ...base.transitions, seams: [{ ...base.transitions.seams[0]!, type: "blur" }] } },
      { transitions: { ...base.transitions, seams: [{ ...base.transitions.seams[0]!, durationSec: 0.6 }] } },
      { animations: { ...base.animations, autoZoom: { enabled: false, style: "punch-in" } } },
      { animations: { ...base.animations, autoZoom: { enabled: true, style: "slow-push" } } },
      { animations: { ...base.animations, blocks: [] } },
      { animations: { ...base.animations, blocks: [{ ...base.animations.blocks[0]!, id: blockId(2) }] } },
      { animations: { ...base.animations, blocks: [{ ...base.animations.blocks[0]!, type: "fade-in" as const }] } },
      { animations: { ...base.animations, blocks: [{ ...base.animations.blocks[0]!, endSec: 2 }] } },
      { animations: { ...base.animations, blocks: [{ ...base.animations.blocks[0]!, auto: true }] } },
    ];
    for (const change of changes) expect(studioEditsEqual(base, { ...base, ...change })).toBe(false);
  });
});
