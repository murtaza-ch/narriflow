import { expect, test } from "bun:test";
import { CAPTION_POSITION_Y_DEFAULTS, captionSceneDefaultPositionY, getCaptionPresetById } from "@narriflow/validators";
import { captionAnchorPct } from "./clip-composition-plan";

test("a left-aligned Dynamic Style anchors on its left guide, not the centre", () => {
  expect(captionAnchorPct(getCaptionPresetById("marker")!.preset)).toEqual({ xPct: 8, yPct: CAPTION_POSITION_Y_DEFAULTS.bottom });
});

test("a Scene Style without a stored Y sits on its template's own line", () => {
  const lyrics = getCaptionPresetById("lyrics")!.preset;
  expect(lyrics.positionY).toBeUndefined();
  expect(captionAnchorPct(lyrics)).toEqual({ xPct: 50, yPct: captionSceneDefaultPositionY("lyrics") });
});

test("a stored position wins over every default", () => {
  expect(captionAnchorPct({ ...getCaptionPresetById("marker")!.preset, positionX: 30, positionY: 40 })).toEqual({ xPct: 30, yPct: 40 });
});
