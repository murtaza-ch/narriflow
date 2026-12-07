import { isApiError } from "@narriflow/api-client";
import type { BrandMutations } from "@narriflow/api-client/brand";
import {
  SYSTEM_SCENE_FONT_FAMILIES,
  visualAssetContentTypeSchema,
  visualAssetUploadSchema,
  type SceneTemplateDefinition,
  type SceneTemplateRole,
} from "@narriflow/validators";
import { toaster } from "@narriflow/ui/components/toaster";
import { mediaUsagePhrase } from "@/lib/media-usage";
import { failureMessage, isKitLockedFailure, notifyBrandFailure } from "./brand-api";

export type SceneMediaKind = "image" | "video";
type SceneContent = SceneTemplateDefinition["content"];

export const SCENE_ROLE_LABEL: Record<SceneTemplateRole, string> = { intro: "Intro", inline: "Inline", outro: "Outro" };

/** What a scene of each kind may upload: the visual asset types the validator admits, split by kind. */
export const SCENE_MEDIA_TYPES: Record<SceneMediaKind, readonly string[]> = {
  image: ["image/png", "image/jpeg", "image/webp"],
  video: ["video/mp4", "video/quicktime"],
};
export const SCENE_MEDIA_ACCEPT: Record<SceneMediaKind, string> = {
  image: ".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp",
  video: ".mp4,.mov,video/mp4,video/quicktime",
};
const MAX_UPLOAD_BYTES = visualAssetUploadSchema.shape.sizeBytes.maxValue ?? 2 * 1024 ** 3;
const MAX_UPLOAD_GB = Math.round(MAX_UPLOAD_BYTES / 1024 ** 3);

/** Text, image and colour scenes last 1–30 s; a video plays at most its selected range. */
export const SCENE_DURATION = { min: 1, max: 30 } as const;
/** The longest part of a video a scene plays, so a long upload still makes a short intro. */
export const VIDEO_SCENE_MAX_SEC = 30;

/** Why this file can't become an image or video scene; null when it can. */
export function sceneUploadProblem(file: { type: string; size: number }, kind: SceneMediaKind): string | null {
  if (!SCENE_MEDIA_TYPES[kind].includes(file.type)) return kind === "image" ? "Choose a PNG, JPEG or WebP image." : "Choose an MP4 or MOV video.";
  if (!visualAssetUploadSchema.safeParse({ contentType: file.type, sizeBytes: file.size }).success) return `This file is over ${MAX_UPLOAD_GB} GB.`;
  return null;
}

/** The shortest video a scene can play: the definition's minimum length. */
const VIDEO_SCENE_MIN_SEC = 0.1;

/** Why this brand asset can't become a scene; null when it can. */
export function sceneAssetProblem(asset: SceneAsset): string | null {
  if (asset.kind === "video" && asset.durationSec !== null && asset.durationSec < VIDEO_SCENE_MIN_SEC) return "This video is too short to play as a scene. Choose a longer one.";
  return null;
}

/** A brand asset a scene can show. */
export interface SceneAsset {
  id: string;
  title: string;
  kind: string;
  fingerprint: string;
  accessUrl: string | null;
  durationSec: number | null;
  missing: boolean;
  /** "uploaded" is a person's own file (needs the upload entitlement to be newly picked); generated media does not. */
  provenance?: string | null;
}

type TextSceneContent = Extract<SceneContent, { kind: "text" }>;
/** An image, a video, or (from older scenes, kept as is) a plain colour. */
export type MediaSceneContent = Exclude<SceneContent, { kind: "text" }>;
export type SceneKind = SceneContent["kind"];

/**
 * The scene being written. Switching between Text card, Image and Video keeps
 * each one's work: the card's words stay while an image is tried, and back.
 */
export interface SceneDraft {
  name: string;
  role: SceneTemplateRole;
  durationSec: number;
  makeDefault: boolean;
  kind: SceneKind;
  text: TextSceneContent;
  /** The chosen image or video; null until one is picked. */
  media: MediaSceneContent | null;
  /** The saved definition an edit opened; its motion and length stay unless edited. */
  stored?: SceneTemplateDefinition | null;
}

const NEW_SCENE_MOTION: SceneTemplateDefinition["motion"] = { entrance: "fade", exit: "fade", durationSec: 0.5 };

/** The stored video length still applies while the draft plays the same file from the same point. */
function storedVideoLength(draft: SceneDraft, content: SceneContent | null): number | null {
  const stored = draft.stored?.content;
  if (content?.kind !== "video" || stored?.kind !== "video") return null;
  return stored.asset.id === content.asset.id && stored.sourceStartSec === content.sourceStartSec ? draft.stored!.durationSec : null;
}

/** What the draft shows now; null while Image or Video has nothing picked. */
export function draftContent(draft: SceneDraft): SceneContent | null {
  if (draft.kind === "text") return draft.text;
  return draft.media?.kind === draft.kind ? draft.media : null;
}

/** The brand asset the draft's image or video shows, when it is one of the brand's. */
export function pickedSceneAsset(draft: SceneDraft, assets: readonly SceneAsset[]): SceneAsset | null {
  const media = draft.media;
  if (!media || media.kind === "color") return null;
  return assets.find((asset) => asset.id === media.asset.id) ?? null;
}

/**
 * How long the draft may last and what it lasts now: a video stops at its own
 * length (capped at 30 s), everything else runs 1–30 s. A saved video scene
 * keeps the length it was saved with while it plays the same part of the file.
 */
export function sceneDurationRange(draft: SceneDraft, assets: readonly SceneAsset[]): { min: number; max: number; value: number } {
  const content = draftContent(draft);
  let max: number = SCENE_DURATION.max;
  let min: number = SCENE_DURATION.min;
  if (content?.kind === "video") {
    // The file's own end when the brand lists it, else the range the scene already plays.
    const end = pickedSceneAsset(draft, assets)?.durationSec ?? content.sourceEndSec;
    max = Math.max(VIDEO_SCENE_MIN_SEC, Math.min(VIDEO_SCENE_MAX_SEC, Math.floor((end - content.sourceStartSec) * 10) / 10));
    const stored = storedVideoLength(draft, content);
    if (stored !== null) {
      max = Math.max(max, stored);
      min = Math.min(min, stored);
    }
  }
  min = Math.min(min, max);
  return { min, max, value: Math.min(Math.max(draft.durationSec, min), max) };
}

/** The text card a new scene starts as, in the brand's colours and its first usable font. */
export function textContent(colors: { primaryColor: string; secondaryColor: string }, font: { id: string; family: string; fingerprint: string } | null, text = "Opening title"): TextSceneContent {
  return {
    kind: "text",
    text,
    fontFamily: font?.family ?? SYSTEM_SCENE_FONT_FAMILIES[0],
    fontAsset: font ? { kind: "brand_font", id: font.id, fingerprint: font.fingerprint } : null,
    color: colors.primaryColor.toUpperCase(),
    backgroundColor: colors.secondaryColor.toUpperCase(),
  };
}

/** An image or video scene of one brand asset; a video plays from its start. Fit and sound carry over from the last pick. */
export function mediaContent(asset: SceneAsset, backgroundColor: string, prior: MediaSceneContent | null = null): MediaSceneContent {
  const reference = { kind: "visual_asset" as const, id: asset.id, fingerprint: asset.fingerprint };
  const fit = prior && prior.kind !== "color" ? prior.fit : "cover";
  if (asset.kind === "video") {
    const end = Math.min(VIDEO_SCENE_MAX_SEC, asset.durationSec ?? 1);
    return { kind: "video", asset: reference, sourceStartSec: 0, sourceEndSec: end, fit, backgroundColor, muted: prior?.kind === "video" ? prior.muted : false, volume: 100 };
  }
  return { kind: "image", asset: reference, fit, backgroundColor };
}

/** The draft an existing scene opens as. */
export function draftOfScene(scene: { name: string; role: SceneTemplateRole; isDefault: boolean; definition: SceneTemplateDefinition }, fallbackText: TextSceneContent): SceneDraft {
  const content = scene.definition.content;
  return {
    name: scene.name,
    role: scene.role,
    durationSec: scene.definition.durationSec,
    makeDefault: scene.isDefault,
    kind: content.kind,
    text: content.kind === "text" ? content : fallbackText,
    media: content.kind === "text" ? null : content,
    stored: scene.definition,
  };
}

/**
 * The definition a draft saves. A video's selected range is exactly what it
 * plays (its start plus the duration), so the range never runs past the file.
 * A length the person sets is the slider's tenth of a second; a stored length
 * they left alone is saved exactly as stored, with a video's stored end, so
 * another edit never trims it.
 */
export function sceneDefinition(draft: SceneDraft, assets: readonly SceneAsset[]): SceneTemplateDefinition {
  const content = draftContent(draft);
  if (!content) throw new Error("Choose an image or a video first.");
  const length = sceneDurationRange(draft, assets).value;
  const stored = draft.stored;
  const keptLength = stored && draft.durationSec === stored.durationSec && length === stored.durationSec;
  const durationSec = keptLength ? stored.durationSec : Math.round(length * 10) / 10;
  const keptVideoEnd = keptLength && stored.content.kind === "video" && storedVideoLength(draft, content) !== null ? stored.content.sourceEndSec : null;
  const saved: SceneContent =
    content.kind === "video"
      ? { ...content, sourceEndSec: keptVideoEnd ?? Math.round((content.sourceStartSec + durationSec) * 1000) / 1000 }
      : content.kind === "text"
        ? { ...content, text: content.text.trim() }
        : content;
  return { schemaVersion: 1, durationSec, content: saved, motion: draft.stored?.motion ?? NEW_SCENE_MOTION };
}

/** Equal as JSON values, whatever the key order. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null || Array.isArray(left) !== Array.isArray(right)) return false;
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => sameValue(a[key], b[key]));
}

/** What an edit changes: only the fields that differ from the saved scene. */
export function sceneUpdate(
  draft: SceneDraft,
  scene: { name: string; role: SceneTemplateRole; definition: SceneTemplateDefinition },
  assets: readonly SceneAsset[],
): { name?: string; role?: SceneTemplateRole; definition?: SceneTemplateDefinition } {
  const name = draft.name.trim();
  const definition = sceneDefinition({ ...draft, stored: draft.stored ?? scene.definition }, assets);
  return {
    ...(name !== scene.name ? { name } : {}),
    ...(draft.role !== scene.role ? { role: draft.role } : {}),
    ...(sameValue(definition, scene.definition) ? {} : { definition }),
  };
}

/**
 * What an edit says about the role's default: only a switch the person
 * changed, so a rename can't take the default back from a scene another tab
 * made the default. A new role is a slot the scene doesn't hold yet, so a
 * checked switch asks for it (the server takes it out of the old slot).
 * Clearing a default works on every plan; setting one needs defaults. An
 * inline scene is never a default.
 */
export function sceneDefaultUpdate(
  draft: Pick<SceneDraft, "role" | "makeDefault">,
  scene: { role: SceneTemplateRole; isDefault: boolean },
  canManageDefaults: boolean,
): { makeDefault?: boolean } {
  if (draft.role === "inline") return scene.isDefault ? { makeDefault: false } : {};
  const holdsSlot = draft.role === scene.role && scene.isDefault;
  if (draft.makeDefault === holdsSlot || (draft.makeDefault && !canManageDefaults)) return {};
  return { makeDefault: draft.makeDefault };
}

/** A draft is savable with a name and something to show. */
export function sceneDraftReady(draft: SceneDraft): boolean {
  const content = draftContent(draft);
  if (!draft.name.trim() || !content) return false;
  return content.kind !== "text" || content.text.trim().length > 0;
}

/** "Text card · 3 s", the line under a scene's name. */
export function sceneSummary(definition: SceneTemplateDefinition): string {
  const kind = { text: "Text card", image: "Image", video: "Video", color: "Colour" }[definition.content.kind];
  return `${kind} · ${formatSeconds(definition.durationSec)}`;
}

export function formatSeconds(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)} s`;
}

/** A refused scene or asset write, in words that say what to do. */
export function sceneFailureMessage(error: unknown, fallback = "Please try again."): string {
  if (isApiError(error)) {
    switch (error.code) {
      case "scene_template_asset_range_invalid":
        return "This video is shorter than the part the scene plays. Shorten the scene or choose another video.";
      case "scene_template_asset_invalid":
        return "That image or video was deleted or changed. Choose it again.";
      case "scene_template_font_invalid":
        return "The brand font this card uses changed. Pick the font again in Fonts, then save.";
      case "scene_template_revision_conflict":
        return "This scene changed in another tab. Reopen it and try again.";
      case "asset_library_asset_in_use": {
        const where = mediaUsagePhrase(error.details);
        return where
          ? `It's used in ${where}. Remove it there first, then delete it.`
          : "It's used in a clip or a scene. Remove it there first, then delete it.";
      }
    }
  }
  return failureMessage(error, fallback);
}

/**
 * A scene write's refusal as a toast. A kit that became locked since the page loaded is the lock's own message and a
 * fresh read (`onLocked`); anything else says what the scene write was refused for.
 */
export function reportSceneFailure(error: unknown, title: string, onLocked: () => void, fallback?: string) {
  if (isKitLockedFailure(error)) notifyBrandFailure(error, title, onLocked);
  else toaster.create({ type: "error", title, description: sceneFailureMessage(error, fallback) });
}

async function sha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type ValidationJob = Awaited<ReturnType<BrandMutations["finalizeVisualUpload"]>>;

/** Uploads a file straight to storage and opens its validation job. Errors carry user-facing copy. */
export async function uploadSceneMedia(file: File, kind: SceneMediaKind, mutations: Pick<BrandMutations, "presignVisualUpload" | "finalizeVisualUpload">): Promise<ValidationJob> {
  const problem = sceneUploadProblem(file, kind);
  if (problem) throw new Error(problem);
  const contentType = visualAssetContentTypeSchema.parse(file.type);
  const fingerprint = await sha256(file);
  const presigned = await mutations.presignVisualUpload({ contentType, sizeBytes: file.size });
  const uploaded = await fetch(presigned.uploadUrl, { method: "PUT", headers: { "Content-Type": presigned.contentType }, body: file });
  if (!uploaded.ok) throw new Error("The file could not be uploaded. Try again.");
  const title = (file.name.replace(/\.[^.]+$/, "").trim() || (kind === "image" ? "Image" : "Video")).slice(0, 120);
  return mutations.finalizeVisualUpload({ key: presigned.key, contentType, sizeBytes: file.size, fingerprint, title, provenance: "uploaded" });
}

/** How long the picker waits for a validation before saying it's still running. */
const VALIDATION_WAIT_MS = 5 * 60_000;
const VALIDATION_POLL_MS = 1_500;

/**
 * Waits for an upload's validation and returns the validated asset (its id
 * and fingerprint). Only a validated asset can join a scene.
 */
export async function awaitValidatedAsset(
  job: ValidationJob,
  read: (jobId: string) => Promise<ValidationJob>,
  { signal, sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now }: { signal?: AbortSignal; sleep?: (ms: number) => Promise<unknown>; now?: () => number } = {},
): Promise<{ assetId: string; fingerprint: string }> {
  const until = now() + VALIDATION_WAIT_MS;
  let current = job;
  while (current.status === "pending") {
    if (now() >= until) throw new Error("The file is still being checked. Reopen this in a few minutes to use it.");
    await sleep(VALIDATION_POLL_MS);
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    current = await read(current.jobId);
  }
  const result = current.result as { assetId?: unknown; fingerprint?: unknown } | null;
  if (current.status !== "ready" || typeof result?.assetId !== "string" || typeof result.fingerprint !== "string") {
    throw new Error("This file couldn't be read as an image or video. Choose another file.");
  }
  return { assetId: result.assetId, fingerprint: result.fingerprint };
}
