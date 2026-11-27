"use client";

import { useState } from "react";
import type { NamedCaptionPreset } from "@narriflow/validators";
import { CaptionCardClip } from "./caption-card-clip";
import { PRESET_CARD_FRAME, hasRecordedCardClip } from "./caption-card-clips";
import { CaptionPresetPreview } from "./caption-preset-preview";

/** Recorded clips that failed to load this session: their cards draw live from then on. */
const unavailableClips = new Set<string>();

/**
 * A catalog look's card sample, framed as the card renderer records it: the recorded clip when there is one (Dynamic
 * and Scene Styles), otherwise the sample drawn live. A recorded clip whose file is missing or fails to load falls
 * back to the live sample too, so a card is never blank. Both play only while on screen.
 */
export function CaptionPresetCardMedia({ namedPreset, imageSizes }: { namedPreset: NamedCaptionPreset; imageSizes: string }) {
  const [failed, setFailed] = useState(() => unavailableClips.has(namedPreset.id));
  const onUnavailable = () => {
    unavailableClips.add(namedPreset.id);
    setFailed(true);
  };
  return hasRecordedCardClip(namedPreset) && !failed ? (
    <CaptionCardClip presetId={namedPreset.id} onUnavailable={onUnavailable} />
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
