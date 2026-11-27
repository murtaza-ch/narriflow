"use client";

import type { NamedCaptionPreset } from "@narriflow/validators";
import { CaptionCardClip } from "./caption-card-clip";
import { PRESET_CARD_FRAME, hasRecordedCardClip } from "./caption-card-clips";
import { CaptionPresetPreview } from "./caption-preset-preview";

/**
 * A catalog look's card sample, framed as the card renderer records it: the recorded clip when there is one (Dynamic
 * and Scene Styles), otherwise the sample drawn live. Both play only while on screen.
 */
export function CaptionPresetCardMedia({ namedPreset, imageSizes }: { namedPreset: NamedCaptionPreset; imageSizes: string }) {
  return hasRecordedCardClip(namedPreset) ? (
    <CaptionCardClip presetId={namedPreset.id} />
  ) : (
    <CaptionPresetPreview
      namedPreset={namedPreset}
      aspectRatio={PRESET_CARD_FRAME.aspectRatio}
      backdropFocusYPct={PRESET_CARD_FRAME.backdropFocusYPct}
      captionTopPct={PRESET_CARD_FRAME.captionTopPct}
      boost={PRESET_CARD_FRAME.boost}
      imageSizes={imageSizes}
    />
  );
}
