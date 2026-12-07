import type { SceneMotion } from "@narriflow/validators";

export const MOTION_TARGET_FIXTURES = [
  { id: "vertical", width: 1080, height: 1920 },
  { id: "square", width: 1080, height: 1080 },
  { id: "landscape", width: 1920, height: 1080 },
] as const;

const entrances: readonly SceneMotion["entrance"][] = [
  "none",
  "fade",
  "scale-in",
  "pan-left",
  "pan-right",
  "pan-up",
  "pan-down",
  "ken-burns-in",
];

const exits: readonly SceneMotion["exit"][] = [
  "none",
  "fade",
  "scale-out",
  "pan-left",
  "pan-right",
  "pan-up",
  "pan-down",
  "ken-burns-out",
];

/** Shared deterministic Scene Block motion cases consumed by planner, browser, and FFmpeg tests. */
export const MOTION_ADAPTER_FIXTURES = {
  media: [
    ...entrances.map((entrance, index) => ({
      id: `entrance:${entrance}`,
      entrance,
      exit: "none" as const,
      durationSec: 0.5,
      activeRange: index === 0 ? { startSec: 1, endSec: 1.2 } : { startSec: 1, endSec: 4 },
      target: MOTION_TARGET_FIXTURES[index % MOTION_TARGET_FIXTURES.length]!,
    })),
    ...exits.map((exit, index) => ({
      id: `exit:${exit}`,
      entrance: "none" as const,
      exit,
      durationSec: 0.5,
      activeRange: index === 0 ? { startSec: 2, endSec: 2.2 } : { startSec: 2, endSec: 5 },
      target: MOTION_TARGET_FIXTURES[index % MOTION_TARGET_FIXTURES.length]!,
    })),
  ] satisfies ReadonlyArray<{
    id: string;
    entrance: SceneMotion["entrance"];
    exit: SceneMotion["exit"];
    durationSec: number;
    activeRange: { startSec: number; endSec: number };
    target: { id: string; width: number; height: number };
  }>,
} as const;
