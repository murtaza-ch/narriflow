import {
  BRAND_DEFAULT_CAPTION_PRESET_ID,
  buildGenerationContentPack,
  captionPresetIdSchema,
  contentPackSchema,
  sourceLanguageCodeFromFormValue,
  speechCleanupSettingsSchema,
  type CaptionPresetId,
  type ContentPack,
  type GenerationMode,
} from "@narriflow/validators";

const defaultContentPack = buildGenerationContentPack();

function readNullableNumber(formData: FormData, key: string): number | null {
  const raw = formData.get(key);
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null;
}

function readMode(formData: FormData): GenerationMode {
  return formData.get("mode") === "caption_only" ? "caption_only" : "clip";
}

function readBoolean(formData: FormData, key: string, fallback: boolean) {
  const raw = formData.get(key);
  if (raw === null) return fallback;
  return raw === "on" || raw === "true";
}

/** `speechCleanup` is one hidden field holding the setting as JSON. Missing or invalid is off. */
function readSpeechCleanup(formData: FormData) {
  const raw = formData.get("speechCleanup");
  if (typeof raw !== "string" || raw === "") return { mode: "off" as const };
  try {
    const parsed = speechCleanupSettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { mode: "off" as const };
  } catch {
    return { mode: "off" as const };
  }
}

function readCaptionPreset(formData: FormData): CaptionPresetId {
  const raw = String(
    formData.get("captionPreset") ?? BRAND_DEFAULT_CAPTION_PRESET_ID,
  );
  const parsed = captionPresetIdSchema.safeParse(raw);
  return parsed.success ? parsed.data : BRAND_DEFAULT_CAPTION_PRESET_ID;
}

export function readContentPackFromForm(formData: FormData): ContentPack {
  const clipLengthRanges = formData.getAll("clipLengthRanges");

  return contentPackSchema.parse({
    ...defaultContentPack,
    // No value is Auto, as the limit's "Auto" submits nothing.
    maxClips: formData.get("maxClips") ? Number(formData.get("maxClips")) : null,
    clipLengthRanges: clipLengthRanges.length > 0 ? clipLengthRanges : defaultContentPack.clipLengthRanges,
    captionPreset: readCaptionPreset(formData),
    mode: readMode(formData),
    autoHook: readBoolean(formData, "autoHook", true),
    speechCleanup: readSpeechCleanup(formData),
    addEmojis: readBoolean(formData, "addEmojis", false),
    specificMoments: String(formData.get("specificMoments") ?? "").slice(
      0,
      500,
    ),
    processingStartSec: readNullableNumber(formData, "processingStartSec"),
    processingEndSec: readNullableNumber(formData, "processingEndSec"),
    defaultAspectRatio:
      formData.get("defaultAspectRatio") ??
      defaultContentPack.defaultAspectRatio,
  });
}

export function readLanguageCodeFromForm(
  formData: FormData,
): ReturnType<typeof sourceLanguageCodeFromFormValue> {
  return sourceLanguageCodeFromFormValue(formData.get("languageCode"));
}
