import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  applyCaptionPresetLook,
  captionPresetSchema,
  getCaptionPresetById,
  EDITOR_DOCUMENT_VERSION,
  brandTemplateSnapshotSchema,
  editorDocumentSchema,
  studioEditsSchema,
} from "@narriflow/validators";

import { applyCampaignStyleChange } from "./campaign-operation.service";

const document = editorDocumentSchema.parse({
  version: EDITOR_DOCUMENT_VERSION,
  clipStartSec: 0,
  clipEndSec: 20,
  captionPreset: {
    ...DEFAULT_CAPTION_PRESET,
    fontName: "Inter",
    fontSize: 58,
    positionX: 42,
    positionY: 74,
  },
  transcriptSlice: [],
  studioEdits: studioEditsSchema.parse({
    logo: {
      enabled: false,
      position: "top-left",
      opacity: 40,
      scalePct: 9,
      center: { xPct: 20, yPct: 30 },
    },
    textLayers: [{ id: "keep", text: "Keep this layer" }],
  }),
  brollUrl: null,
  deletedRanges: [],
});

const style = brandTemplateSnapshotSchema.parse({
  templateId: "20000000-0000-4000-8000-000000000002",
  captionPreset: {
    ...DEFAULT_CAPTION_PRESET,
    fontName: "Archivo Black",
    fontSize: 36,
    position: "top",
    positionX: 50,
    positionY: 12,
    primaryColor: "#F8FAFC",
    highlightColor: "#5B6CFF",
  },
  logoStorageKey: "workspaces/demo/logo.png",
  logoPosition: "bot-right",
  logoOpacity: 80,
  logoScalePct: 15,
  primaryColor: "#F8FAFC",
  secondaryColor: "#111522",
  accentColor: "#5B6CFF",
});

describe("selection-scoped campaign style", () => {
  test("uses Studio caption rules while preserving clip-local layout", () => {
    const next = applyCampaignStyleChange(document, style, false);

    expect(next.captionPreset).toMatchObject({
      fontName: "Archivo Black",
      primaryColor: "#F8FAFC",
      highlightColor: "#5B6CFF",
      fontSize: 58,
      positionX: 42,
      positionY: 74,
    });
    expect(next.studioEdits.logo).toEqual(document.studioEdits.logo);
    expect(next.studioEdits.textLayers).toEqual(document.studioEdits.textLayers);
  });

  test("resets only logo presentation for the frozen project profile and is idempotent", () => {
    const first = applyCampaignStyleChange(document, style, true);
    const second = applyCampaignStyleChange(first, style, true);

    expect(first.studioEdits.logo).toEqual({
      enabled: true,
      position: null,
      opacity: null,
      scalePct: null,
      center: null,
    });
    expect(first.studioEdits.textLayers).toEqual(document.studioEdits.textLayers);
    expect(second).toBe(first);
  });

  test("a logo-only brand's style keeps captions and only resets the logo to the Project's", () => {
    const logoOnly = brandTemplateSnapshotSchema.parse({ ...style, templateId: null, captionPreset: DEFAULT_CAPTION_PRESET });
    const applied = applyCampaignStyleChange(document, logoOnly, true);
    expect(applied.captionPreset).toEqual(document.captionPreset);
    expect(applied.studioEdits.logo).toEqual({ enabled: true, position: null, opacity: null, scalePct: null, center: null });
    // Apply Style never touches per-clip logo overrides.
    expect(applyCampaignStyleChange(document, style, false).studioEdits.logo).toEqual(document.studioEdits.logo);
  });

  test("a template over a customised Scene look keeps none of its look and still parses", () => {
    const signal = { ...applyCaptionPresetLook(document.captionPreset, getCaptionPresetById("signal")!), sceneShadow: "glow" as const, sceneHidden: ["rule"] };
    const sceneDocument = editorDocumentSchema.parse({ ...document, captionPreset: signal });
    const headline = brandTemplateSnapshotSchema.parse({ ...style, captionPreset: getCaptionPresetById("headline")!.preset });
    const applied = applyCampaignStyleChange(sceneDocument, headline, false).captionPreset;
    expect(captionPresetSchema.safeParse(applied).success).toBe(true);
    // A Scene size is in its template's units, so Headline takes its own (80).
    expect(applied).toMatchObject({ dynamic: "headline", positionX: 42, positionY: 74, fontSize: 80 });
    for (const key of ["scene", "presetId", "sceneShadow", "sceneHidden"] as const) expect(applied[key]).toBeUndefined();
  });
});
