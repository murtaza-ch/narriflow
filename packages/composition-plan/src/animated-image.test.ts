import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type FrameOptions, GifWriter } from "omggif";
import {
  ANIMATED_IMAGE_LIMITS,
  AnimatedImageError,
  type AnimatedImageErrorCode,
  type AnimatedImageInfo,
  animatedFrameIndexAt,
  animatedFrameSchedule,
  animatedMediaUs,
  assertAnimatedImageLimits,
  compositionUsFromSeconds,
  openAnimatedImage,
  outputFrameTimeUs,
} from "./animated-image";

interface FixtureFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: number[];
  options?: FrameOptions;
}

const RED = 0xff0000;
const GREEN = 0x00ff00;
const BLUE = 0x0000ff;
const WHITE = 0xffffff;
const BLACK = 0x000000;

function gif(
  width: number,
  height: number,
  frames: FixtureFrame[],
  palette: number[] = [RED, GREEN, BLUE, WHITE],
): Uint8Array {
  const buffer = new Uint8Array(4096 + width * height * frames.length * 2);
  const writer = new GifWriter(buffer, width, height, { palette, loop: 0 });
  for (const frame of frames) {
    writer.addFrame(frame.x, frame.y, frame.width, frame.height, frame.pixels, frame.options);
  }
  return buffer.slice(0, writer.end());
}

/** The 4 × 1 fixture of `experiments/gif-decoder-fixture.cjs`. */
function disposalFixture(): Uint8Array {
  const local = [0x123456, BLACK];
  return gif(4, 1, [
    { x: 0, y: 0, width: 4, height: 1, pixels: [0, 1, 2, 3], options: { delay: 10, disposal: 1 } },
    {
      x: 1,
      y: 0,
      width: 2,
      height: 1,
      pixels: [0, 1],
      options: { palette: local, transparent: 0, delay: 0, disposal: 2 },
    },
    { x: 0, y: 0, width: 1, height: 1, pixels: [2], options: { delay: 1, disposal: 3 } },
    {
      x: 3,
      y: 0,
      width: 1,
      height: 1,
      pixels: [1],
      options: { palette: local, delay: 2, disposal: 0 },
    },
  ]);
}

/** A larger animation, so cuts land inside its blocks. */
function largeFixture(): Uint8Array {
  const frames: FixtureFrame[] = [];
  for (let index = 0; index < 3; index += 1) {
    frames.push({
      x: 0,
      y: 0,
      width: 16,
      height: 16,
      pixels: Array.from({ length: 256 }, (_, pixel) => (pixel * 7 + index) % 4),
      options: { delay: 5 },
    });
  }
  return gif(16, 16, frames);
}

const COLOURS: Record<string, string> = {
  "255,0,0": "R",
  "0,255,0": "G",
  "0,0,255": "B",
  "255,255,255": "W",
  "0,0,0": "K",
};

function letters(pixels: Uint8ClampedArray): string {
  let out = "";
  for (let offset = 0; offset < pixels.length; offset += 4) {
    out +=
      pixels[offset + 3] === 0
        ? "T"
        : (COLOURS[`${pixels[offset]},${pixels[offset + 1]},${pixels[offset + 2]}`] ?? "?");
  }
  return out;
}

function errorCode(run: () => unknown): AnimatedImageErrorCode | "none" {
  try {
    run();
  } catch (error) {
    if (error instanceof AnimatedImageError) return error.code;
    throw error;
  }
  return "none";
}

describe("openAnimatedImage", () => {
  test("composites the disposal fixture the way browsers do", () => {
    const image = openAnimatedImage(disposalFixture());
    expect(image.info).toEqual({
      width: 4,
      height: 1,
      frameCount: 4,
      startsMs: [0, 100, 200, 300],
      durationMs: 320,
    });
    expect([0, 1, 2, 3].map((index) => letters(image.frame(index)))).toEqual([
      "RGBW",
      "RGKW",
      "BTTW",
      "RTTK",
    ]);
  });

  test("seeking backwards replays and gives the same pictures", () => {
    const inOrder = openAnimatedImage(disposalFixture());
    const expected = [0, 1, 2, 3].map((index) => inOrder.frame(index));
    const seeking = openAnimatedImage(disposalFixture());
    expect(seeking.frame(3)).toEqual(expected[3]!);
    expect(seeking.frame(1)).toEqual(expected[1]!);
    expect(seeking.frame(3)).toEqual(expected[3]!);
  });

  test("each call returns a buffer the caller owns", () => {
    const image = openAnimatedImage(disposalFixture());
    const first = image.frame(2);
    const second = image.frame(2);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    first.fill(77);
    expect(letters(image.frame(2))).toBe("BTTW");
    expect(letters(second)).toBe("BTTW");
  });

  test("rejects a frame index outside the file", () => {
    const image = openAnimatedImage(disposalFixture());
    expect(() => image.frame(4)).toThrow(RangeError);
    expect(() => image.frame(-1)).toThrow(RangeError);
    expect(() => image.frame(1.5)).toThrow(RangeError);
  });

  test("non-GIF, empty and truncated bytes are malformed", () => {
    const whole = largeFixture();
    expect(errorCode(() => openAnimatedImage(whole))).toBe("none");
    expect(errorCode(() => openAnimatedImage(new TextEncoder().encode("not a gif at all")))).toBe(
      "malformed",
    );
    expect(errorCode(() => openAnimatedImage(new Uint8Array(0)))).toBe("malformed");
    expect(errorCode(() => openAnimatedImage(whole.slice(0, whole.length >> 1)))).toBe(
      "malformed",
    );
    expect(errorCode(() => openAnimatedImage(whole.slice(0, whole.length - 20)))).toBe(
      "malformed",
    );
  });

  test("a frame that extends past the logical screen is malformed", () => {
    const bytes = gif(4, 1, [
      { x: 2, y: 0, width: 3, height: 1, pixels: [0, 1, 2], options: { delay: 10 } },
    ]);
    expect(errorCode(() => openAnimatedImage(bytes))).toBe("malformed");
  });

  test("a tiny file declaring a 65535 × 65535 screen opens and is refused without allocating it", () => {
    const frame = { x: 0, y: 0, width: 2, height: 1, pixels: [0, 1], options: { delay: 10 } };
    const bytes = gif(2, 1, [frame, frame]);
    bytes.set([0xff, 0xff, 0xff, 0xff], 6);
    const Native = globalThis.Uint8ClampedArray;
    let largest = 0;
    globalThis.Uint8ClampedArray = new Proxy(Native, {
      construct(target, args) {
        if (typeof args[0] === "number") largest = Math.max(largest, args[0]);
        return Reflect.construct(target, args);
      },
    });
    try {
      const image = openAnimatedImage(bytes);
      expect(image.info).toMatchObject({ width: 65535, height: 65535, frameCount: 2 });
      expect(errorCode(() => assertAnimatedImageLimits(image.info))).toBe("too_large");
    } finally {
      globalThis.Uint8ClampedArray = Native;
    }
    expect(largest).toBe(0);
  });

  test("a frame with no colour table is malformed", () => {
    const withPalette = gif(4, 1, [{ x: 0, y: 0, width: 4, height: 1, pixels: [0, 1, 2, 3] }]);
    const paletteBytes = 3 << ((withPalette[10]! & 0x7) + 1);
    const header = withPalette.slice(0, 13);
    header[10] = header[10]! & 0x7f;
    const bytes = new Uint8Array([...header, ...withPalette.slice(13 + paletteBytes)]);
    expect(errorCode(() => openAnimatedImage(bytes))).toBe("malformed");
  });

  test("frames without a Graphic Control Extension last 10 cs", () => {
    const frame = { x: 0, y: 0, width: 4, height: 1, pixels: [0, 1, 2, 3] };
    const image = openAnimatedImage(gif(4, 1, [frame, frame, frame]));
    expect(image.info.startsMs).toEqual([0, 100, 200]);
    expect(image.info.durationMs).toBe(300);
  });

  test("delay 0 on every frame gives 100 ms per frame", () => {
    const frame = {
      x: 0,
      y: 0,
      width: 4,
      height: 1,
      pixels: [0, 1, 2, 3],
      options: { delay: 0, disposal: 1 },
    };
    const image = openAnimatedImage(gif(4, 1, [frame, frame]));
    expect(image.info.startsMs).toEqual([0, 100]);
    expect(image.info.durationMs).toBe(200);
  });

  test("a frame without its own extension does not inherit the previous one", () => {
    const image = openAnimatedImage(
      gif(4, 1, [
        {
          x: 0,
          y: 0,
          width: 4,
          height: 1,
          pixels: [0, 1, 2, 3],
          options: { delay: 50, transparent: 0, disposal: 2 },
        },
        { x: 0, y: 0, width: 4, height: 1, pixels: [0, 0, 1, 1] },
      ]),
    );
    expect(image.info.startsMs).toEqual([0, 500]);
    expect(image.info.durationMs).toBe(600);
    expect(letters(image.frame(0))).toBe("TGBW");
    expect(letters(image.frame(1))).toBe("RRGG");
  });

  test("disposal 3 on the first frame restores to transparent", () => {
    const image = openAnimatedImage(
      gif(4, 1, [
        { x: 0, y: 0, width: 4, height: 1, pixels: [0, 1, 2, 3], options: { delay: 10, disposal: 3 } },
        { x: 1, y: 0, width: 1, height: 1, pixels: [3], options: { delay: 10 } },
      ]),
    );
    expect(letters(image.frame(0))).toBe("RGBW");
    expect(letters(image.frame(1))).toBe("TWTT");
  });

  test("disposal values above 3 keep the canvas, like 1", () => {
    const bytes = gif(4, 1, [
      { x: 0, y: 0, width: 4, height: 1, pixels: [0, 1, 2, 3], options: { delay: 10, disposal: 2 } },
      { x: 1, y: 0, width: 1, height: 1, pixels: [3], options: { delay: 10 } },
    ]);
    const control = bytes.findIndex(
      (byte, index) => byte === 0x21 && bytes[index + 1] === 0xf9 && bytes[index + 2] === 0x04,
    );
    bytes[control + 3] = (bytes[control + 3]! & ~0x1c) | (5 << 2);
    expect(letters(openAnimatedImage(bytes).frame(1))).toBe("RWBW");
  });

  test("the source uses no host APIs", () => {
    const source = readFileSync(new URL("./animated-image.ts", import.meta.url), "utf8");
    for (const name of ["Buffer", "ImageData", "document", "window", "process", "console"]) {
      expect(source).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
  });
});

describe("animatedFrameIndexAt", () => {
  const info = openAnimatedImage(disposalFixture()).info;

  test("a boundary belongs to the later frame and the loop wraps", () => {
    expect(animatedFrameIndexAt(info, 0)).toBe(0);
    expect(animatedFrameIndexAt(info, 99_999)).toBe(0);
    expect(animatedFrameIndexAt(info, 100_000)).toBe(1);
    expect(animatedFrameIndexAt(info, 300_000)).toBe(3);
    expect(animatedFrameIndexAt(info, 320_000)).toBe(0);
    expect(animatedFrameIndexAt(info, -1)).toBe(3);
    expect(animatedFrameIndexAt(info, 10 * 320_000 + 150_000)).toBe(
      animatedFrameIndexAt(info, 150_000),
    );
    expect(animatedFrameIndexAt(info, 150_000)).toBe(1);
  });

  test("refuses a time that is not whole microseconds", () => {
    expect(() => animatedFrameIndexAt(info, 0.5)).toThrow(RangeError);
  });
});

/** The frames and loop of `experiments/gif-frame-schedule.cjs`: 0–100 ms, 100–200 ms, 200–230 ms. */
const SCHEDULE_INFO: AnimatedImageInfo = {
  width: 16,
  height: 16,
  frameCount: 3,
  startsMs: [0, 100, 200],
  durationMs: 230,
};

function rate(numerator: number, denominator = 1) {
  return { numerator, denominator };
}

describe("animatedFrameSchedule", () => {
  // Expected lists from the experiment's arithmetic, which FFmpeg matched with 0 wrong frames.
  const cases = [
    {
      name: "30 fps, 90 ms phase, start on the grid",
      range: { activeStartSec: 1, activeEndSec: 2.5, sourceStartSec: 0.09, frameRate: rate(30) },
      firstOutputFrame: 30,
      frames: "011120001112000111000111200011120001112000111",
    },
    {
      name: "30 fps, start and end off the grid",
      range: {
        activeStartSec: 1.017,
        activeEndSec: 2.483,
        sourceStartSec: 0.09,
        frameRate: rate(30),
      },
      firstOutputFrame: 31,
      frames: "11120001112000111200011120001112000111200011",
    },
    {
      name: "30000/1001",
      range: {
        activeStartSec: 1.017,
        activeEndSec: 2.5,
        sourceStartSec: 0.09,
        frameRate: rate(30000, 1001),
      },
      firstOutputFrame: 31,
      frames: "11120001112000111200011120001112000111200011",
    },
    {
      name: "25 fps",
      range: { activeStartSec: 0.5, activeEndSec: 2.98, sourceStartSec: 0, frameRate: rate(25) },
      firstOutputFrame: 13,
      frames: "00111200111000112000112001112001110001120001120011120011100011",
    },
    {
      name: "60 fps",
      range: {
        activeStartSec: 0.3333,
        activeEndSec: 2,
        sourceStartSec: 0.21,
        frameRate: rate(60),
      },
      firstOutputFrame: 20,
      frames:
        "2200000011111120000001111112200000011111122000000111111220000001111112200000011111120000001111112200",
    },
    {
      name: "24000/1001",
      range: {
        activeStartSec: 0,
        activeEndSec: 3,
        sourceStartSec: 0.2299,
        frameRate: rate(24000, 1001),
      },
      firstOutputFrame: 0,
      frames: "200112001112001120011120011200111200112000112001120001120011200011200112",
    },
  ];

  for (const entry of cases) {
    test(`reproduces the experiment: ${entry.name}`, () => {
      const schedule = animatedFrameSchedule(SCHEDULE_INFO, entry.range);
      expect(schedule.firstOutputFrame).toBe(entry.firstOutputFrame);
      expect(schedule.frameIndexes.join("")).toBe(entry.frames);
    });
  }

  test("a start on an output frame is included and an end on one is excluded", () => {
    const schedule = animatedFrameSchedule(SCHEDULE_INFO, {
      activeStartSec: 1,
      activeEndSec: 2,
      sourceStartSec: 0,
      frameRate: rate(30),
    });
    expect(schedule.firstOutputFrame).toBe(30);
    expect(schedule.frameIndexes).toHaveLength(30);
  });

  test("a range between two frame instants is empty", () => {
    const schedule = animatedFrameSchedule(SCHEDULE_INFO, {
      activeStartSec: 1.01,
      activeEndSec: 1.02,
      sourceStartSec: 0,
      frameRate: rate(30),
    });
    expect(schedule.frameIndexes).toEqual([]);
  });
});

describe("preview and export share one clock", () => {
  const RATES = [
    rate(24000, 1001),
    rate(24),
    rate(25),
    rate(30000, 1001),
    rate(30),
    rate(50),
    rate(60000, 1001),
    rate(60),
  ];
  const PHASES = [
    { sourceStartSec: 0, activeStartSec: 0 },
    { sourceStartSec: 0.033333, activeStartSec: 0 },
    { sourceStartSec: 0.033333, activeStartSec: 1.7 },
    // A slice resumed after a Scene Block carries its own source start.
    { sourceStartSec: 2.418717, activeStartSec: 4.5 },
  ];

  test("the export's frame time and the preview's playhead give the same media time", () => {
    for (const frameRate of RATES) {
      for (let m = 0; m <= 3600; m += 1) {
        const playheadSec = (m * frameRate.denominator) / frameRate.numerator;
        for (const phase of PHASES) {
          const exported = animatedMediaUs({
            ...phase,
            compositionUs: outputFrameTimeUs(frameRate, m),
          });
          const previewed = animatedMediaUs({
            ...phase,
            compositionUs: compositionUsFromSeconds(playheadSec),
          });
          if (exported !== previewed) {
            throw new Error(`${frameRate.numerator}/${frameRate.denominator} m=${m}`);
          }
        }
      }
    }
  });

  test("Sol's counterexample shows the frame that starts at 100 ms in both", () => {
    const info: AnimatedImageInfo = {
      width: 1,
      height: 1,
      frameCount: 2,
      startsMs: [0, 100],
      durationMs: 200,
    };
    const phase = { sourceStartSec: 0.033333, activeStartSec: 0 };
    const exported = animatedMediaUs({ ...phase, compositionUs: outputFrameTimeUs(rate(30), 2) });
    const previewed = animatedMediaUs({ ...phase, compositionUs: compositionUsFromSeconds(2 / 30) });
    expect(exported).toBe(100_000);
    expect(previewed).toBe(100_000);
    expect(animatedFrameIndexAt(info, exported)).toBe(1);
    const schedule = animatedFrameSchedule(info, {
      ...phase,
      activeEndSec: 0.1,
      frameRate: rate(30),
    });
    expect(schedule.frameIndexes).toEqual([0, 0, 1]);
  });

  test("no output frame of an hour lands on half a microsecond", () => {
    for (const { numerator, denominator } of RATES) {
      const frames = Math.ceil((3600 * numerator) / denominator);
      for (let m = 0; m <= frames; m += 1) {
        if ((2 * m * denominator * 1e6) % (2 * numerator) === numerator) {
          throw new Error(`${numerator}/${denominator} m=${m}`);
        }
      }
    }
  });

  test("an hour at 60000/1001 stays in safe integers", () => {
    const m = Math.ceil((3600 * 60000) / 1001);
    expect(Number.isSafeInteger(m * 1001 * 1_000_000)).toBe(true);
    expect(Number.isSafeInteger(2 * m * 1001 * 1_000_000 + 60000)).toBe(true);
    expect(outputFrameTimeUs(rate(60000, 1001), m)).toBe(3_600_013_083);
  });
});

describe("assertAnimatedImageLimits", () => {
  const base: AnimatedImageInfo = {
    width: 100,
    height: 100,
    frameCount: 10,
    startsMs: [],
    durationMs: 1000,
  };
  const limits = ANIMATED_IMAGE_LIMITS;
  const code = (change: Partial<AnimatedImageInfo>) =>
    errorCode(() => assertAnimatedImageLimits({ ...base, ...change }));

  test("passes at each limit exactly", () => {
    expect(code({})).toBe("none");
    expect(code({ width: limits.maxSidePx, height: limits.maxSidePx, frameCount: 2 })).toBe("none");
    expect(code({ frameCount: limits.maxFrames })).toBe("none");
    expect(code({ durationMs: limits.minLoopMs })).toBe("none");
    expect(code({ durationMs: limits.maxLoopMs })).toBe("none");
    expect(code({ width: 2000, height: 2000, frameCount: 16 })).toBe("none");
  });

  test("throws each limit just past it", () => {
    expect(code({ width: 2049 })).toBe("too_large");
    expect(code({ height: 2049 })).toBe("too_large");
    expect(code({ frameCount: 1001 })).toBe("too_many_frames");
    expect(code({ durationMs: 99 })).toBe("loop_out_of_range");
    expect(code({ durationMs: 60_001 })).toBe("loop_out_of_range");
    expect(code({ width: 2000, height: 2000, frameCount: 17 })).toBe("too_heavy");
  });

  test("reports the first broken limit in the order of the code list", () => {
    expect(code({ width: 2049, frameCount: 1001, durationMs: 1 })).toBe("too_large");
    expect(code({ frameCount: 1001, durationMs: 1 })).toBe("too_many_frames");
  });

  test("does not reject a one-frame GIF", () => {
    expect(code({ frameCount: 1 })).toBe("none");
  });
});
