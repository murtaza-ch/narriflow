import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import type { ClipCompositionPlanInput } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";

const source = { identity: "source:media-overlay-parity", kind: "video" as const, width: 1920, height: 1080 };

const image = { kind: "visual_asset" as const, id: "a0000000-0000-4000-8000-000000000001", fingerprint: "1".repeat(64) };
const video = { kind: "visual_asset" as const, id: "a0000000-0000-4000-8000-000000000002", fingerprint: "2".repeat(64) };
const gif = { kind: "visual_asset" as const, id: "a0000000-0000-4000-8000-000000000003", fingerprint: "3".repeat(64) };

const document = editorDocumentSchema.parse({
  version: 1,
  clipStartSec: 0,
  clipEndSec: 10,
  captionPreset: captionPresetSchema.parse({}),
  transcriptSlice: [],
  brollUrl: null,
  deletedRanges: [],
  // One Scene Block at base 4 s runs through all three overlays.
  sceneBlocks: [{
    schemaVersion: 1,
    id: "b0000000-0000-4000-8000-000000000001",
    anchorSec: 4,
    durationSec: 1,
    content: { kind: "color", color: "#101010" },
    motion: { entrance: "none", exit: "none" },
    templateSnapshot: null,
  }],
  studioEdits: studioEditsSchema.parse({
    mediaOverlays: [
      {
        // A still, rotated 30° and cropped.
        id: "c0000000-0000-4000-8000-000000000001",
        asset: image,
        startSec: 1,
        endSec: 7,
        centerXPct: 40,
        centerYPct: 60,
        scale: 0.8,
        rotationDeg: 30,
        crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 },
      },
      {
        // A video with an in-point.
        id: "c0000000-0000-4000-8000-000000000002",
        asset: video,
        startSec: 2,
        endSec: 8,
        sourceStartSec: 3.5,
        centerXPct: 50,
        centerYPct: 30,
        scale: 0.5,
      },
      {
        // An animated image with its own phase, starting off the 30 fps grid (1.09 s = frame 32.7).
        id: "c0000000-0000-4000-8000-000000000003",
        asset: gif,
        startSec: 1.09,
        endSec: 6.5,
        sourceStartSec: 0.37,
        centerXPct: 70,
        centerYPct: 75,
        scale: 0.4,
      },
    ],
  }),
});

/**
 * The shared Media Overlay case the planner, the FFmpeg export and the Studio preview all assert
 * against: a rotated and cropped still, a video with an in-point, and an animated image with a
 * non-zero phase starting off the frame grid, all three crossing one inserted Scene Block.
 */
export const MEDIA_OVERLAY_PARITY_FIXTURE = {
  document,
  source,
  evidence: { layout: layoutEvidenceFixture({ sourceIdentity: source.identity, document, source }) },
  assets: {
    backgroundImage: { state: "missing" },
    mediaOverlays: {
      [`${image.id}:${image.fingerprint}`]: { state: "available", ref: "visual_asset:parity-image", kind: "image", width: 1600, height: 1200, durationSec: null },
      [`${video.id}:${video.fingerprint}`]: { state: "available", ref: "visual_asset:parity-video", kind: "video", width: 1280, height: 720, durationSec: 20 },
      [`${gif.id}:${gif.fingerprint}`]: { state: "available", ref: "visual_asset:parity-gif", kind: "animated-image", width: 480, height: 270, durationSec: 1.2 },
    },
  },
  targets: [
    { id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 },
    { id: "square", aspectRatio: "1:1", width: 1080, height: 1080 },
    { id: "landscape", aspectRatio: "16:9", width: 1920, height: 1080 },
  ],
} as const satisfies ClipCompositionPlanInput;
