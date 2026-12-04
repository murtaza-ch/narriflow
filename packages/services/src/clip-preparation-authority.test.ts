import { describe, expect, test } from "bun:test";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import { clipPreparationInputSchema, type ClipPreparationInput, type ClipPreparationResult } from "@narriflow/validators/clip-preparation";
import { validateClipPreparationManifest } from "./clip-preparation";
import { preparationBindingHolds, preparationPublication, type PreparationBindingFacts } from "./clip-preparation-authority";

const ids = { preparation: "02fd9a96-e78d-455f-a676-3b3909a1589a", project: "36b818df-487f-4429-ab59-53be156ab532", clip: "5b0e2f6a-4a3d-4a53-8f55-1d3f6b0f7a11", artifact: "1926d146-807b-4e55-8ef6-0ac87f95bea2" };
const bindingHash = "a".repeat(64), engineHash = "e".repeat(64);
const source = { storageKey: "projects/p/source.mp4", etag: '"src"', byteLength: 1000, sha256: "5".repeat(64) };

/** The clip plays 10..20 of a 30 s source, so the preview proxy covers 6..24. */
const admitted: ClipPreparationInput = clipPreparationInputSchema.parse({
  version: 1, kind: "prepare_clip", preparationId: ids.preparation, projectId: ids.project, clipId: ids.clip, sourceRevision: 3, editorRevision: 7,
  toolchainFingerprint: "b".repeat(64), engineHash, bindingHash, source,
  sourceProbe: { durationSec: 30, audio: null, video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
    facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 30, sizeBytes: 1000, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] } },
  document: { ...documents.cases["solo-auto-vertical"].document, clipStartSec: 10, clipEndSec: 20, transcriptSlice: [] },
  speech: [], wholeSource: false, llmModel: "fixture",
});
/** What a jsonb column hands back: same values, other key order. */
const stored = () => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(admitted).reverse()))) as unknown;

const facts = (over: Partial<PreparationBindingFacts> = {}): PreparationBindingFacts => ({
  job: { id: ids.preparation, projectId: ids.project, clipId: ids.clip, sourceRevision: 3, bindingHash, engineHash },
  stored: stored(), engineHash,
  project: { sourceRevision: 3, ingestReady: true, workspaceActive: true, source: { ...source } },
  clipInProject: true, runStatuses: ["waiting"], ...over,
});
const project = (over: Partial<NonNullable<PreparationBindingFacts["project"]>>) => ({ ...facts().project!, ...over });

describe("preparationBindingHolds", () => {
  test("a clean binding returns the stored input; an edit alone is not a fact it reads", () => {
    expect(preparationBindingHolds(facts())).toEqual(admitted);
    // A run waiting, queued or running (a completed one too) keeps the preparation wanted.
    for (const status of ["queued", "waiting", "running", "completed"]) expect(preparationBindingHolds(facts({ runStatuses: [status] }))).not.toBeNull();
    // One live run among cancelled and failed ones is enough.
    expect(preparationBindingHolds(facts({ runStatuses: ["cancelled", "failed", "waiting"] }))).not.toBeNull();
  });

  test.each<[string, Partial<PreparationBindingFacts>]>([
    ["a cancelled run", { runStatuses: ["cancelled"] }],
    ["a failed run", { runStatuses: ["failed"] }],
    ["every run ended", { runStatuses: ["cancelled", "failed"] }],
    ["no linked run", { runStatuses: [] }],
    ["a changed source revision", { project: project({ sourceRevision: 4 }) }],
    ["a replaced source object (etag)", { project: project({ source: { ...source, etag: '"other"' } }) }],
    ["a replaced source object (key)", { project: project({ source: { ...source, storageKey: "projects/p/new.mp4" } }) }],
    ["a replaced source object (size)", { project: project({ source: { ...source, byteLength: 1001 } }) }],
    ["a replaced source object (sha256)", { project: project({ source: { ...source, sha256: "6".repeat(64) } }) }],
    ["an unavailable source", { project: project({ source: null }) }],
    ["a source that is not ready", { project: project({ ingestReady: false }) }],
    ["a paused workspace", { project: project({ workspaceActive: false }) }],
    ["an inaccessible project", { project: null }],
    ["a deleted clip", { clipInProject: false }],
    ["a changed engine (service)", { engineHash: "f".repeat(64) }],
    ["a changed engine (job row)", { job: { ...facts().job, engineHash: "f".repeat(64) } }],
    ["a null stored input", { stored: null }],
    ["a malformed stored input", { stored: { ...(stored() as object), version: 2 } }],
    ["a mismatched binding hash", { job: { ...facts().job, bindingHash: "9".repeat(64) } }],
    ["a mismatched preparation id", { job: { ...facts().job, id: "0b5a1c3e-0a53-4a0e-8d50-a3d0a1c2e3f4" } }],
    ["a stored input for another clip", { job: { ...facts().job, clipId: "7b0e2f6a-4a3d-4a53-8f55-1d3f6b0f7a99" } }],
    ["a job pinned to another source revision", { job: { ...facts().job, sourceRevision: 2 } }],
  ])("%s supersedes", (_name, over) => {
    expect(preparationBindingHolds(facts(over))).toBeNull();
  });
});

describe("a document edit while the analysis runs", () => {
  const manifest = (): ClipPreparationResult => ({
    version: 1, preparationId: ids.preparation, bindingHash,
    preview: { artifactId: ids.artifact, startSec: 6, durationSec: 18 }, peaks: { state: "unavailable", reason: "no_audio" },
    layout: layoutEvidenceFixture({ sourceIdentity: compositionAssetRef("source", ids.project), document: admitted.document, range: { startSec: 6, endSec: 24 } }),
  });
  const clip = (over: Partial<{ editorRevision: number; wholeSource: boolean; llmModel: string; layoutEvidence: unknown }> = {}) =>
    ({ editorRevision: 7, wholeSource: false, llmModel: "fixture", layoutEvidence: null, ...over });

  test("admitted input → edited clip → binding holds → manifest validates → evidence publishes, preview does not", () => {
    // The person extends the tail to 22 s: revision 8, a different document, the same source.
    const edited = { ...admitted.document, clipEndSec: 22 };
    const input = preparationBindingHolds(facts());
    expect(input).not.toBeNull();
    const result = validateClipPreparationManifest(input!, manifest());
    expect(preparationPublication(clip({ editorRevision: 8 }), input!, result, edited)).toEqual({ evidence: true, preview: false });
  });

  test("an unedited clip publishes both, whatever key order the stored document came back in", () => {
    const input = preparationBindingHolds(facts())!;
    const live = JSON.parse(JSON.stringify(admitted.document)) as typeof admitted.document;
    expect(preparationPublication(clip(), input, manifest(), live)).toEqual({ evidence: true, preview: true });
  });

  test("the preview needs the exact revision, model, whole-source flag and document", () => {
    const input = preparationBindingHolds(facts())!, live = admitted.document;
    expect(preparationPublication(clip({ editorRevision: 8 }), input, manifest(), live).preview).toBe(false);
    expect(preparationPublication(clip({ llmModel: "other" }), input, manifest(), live).preview).toBe(false);
    expect(preparationPublication(clip({ wholeSource: true }), input, manifest(), live).preview).toBe(false);
    expect(preparationPublication(clip(), input, manifest(), { ...live, clipStartSec: 11 }).preview).toBe(false);
  });

  /** The same JSON value with every object's keys in reverse order, at every depth (a jsonb round trip may do this). */
  const reorderKeys = (value: unknown): unknown => Array.isArray(value) ? value.map(reorderKeys)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, reorderKeys(entry)])) : value;

  test("a live document with its nested keys reordered is the same document: the preview publishes", () => {
    const input = preparationBindingHolds(facts())!;
    const live = reorderKeys(admitted.document) as typeof admitted.document;
    expect(Object.keys(live.studioEdits.layout.preferences)).not.toEqual(Object.keys(admitted.document.studioEdits.layout.preferences));
    expect(JSON.stringify(live)).not.toBe(JSON.stringify(admitted.document));
    expect(preparationPublication(clip(), input, manifest(), live)).toEqual({ evidence: true, preview: true });
  });

  test("a nested value or array order that differs is another document: no preview, evidence still publishes", () => {
    const input = preparationBindingHolds(facts())!, live = admitted.document;
    const preferences = live.studioEdits.layout.preferences;
    const withPreferences = (aspect: "9:16", change: Partial<(typeof preferences)["9:16"]>) =>
      ({ ...live, studioEdits: { ...live.studioEdits, layout: { ...live.studioEdits.layout, preferences: { ...preferences, [aspect]: { ...preferences[aspect], ...change } } } } }) as typeof live;
    // A nested scalar differs.
    expect(preparationPublication(clip(), input, manifest(), withPreferences("9:16", { fitCrop: "9:16" as never }))).toEqual({ evidence: true, preview: false });
    // The same elements in another array order differ.
    expect(preferences["9:16"].layouts.length).toBeGreaterThan(1);
    expect(preparationPublication(clip(), input, manifest(), withPreferences("9:16", { layouts: [...preferences["9:16"].layouts].reverse() }))).toEqual({ evidence: true, preview: false });
  });

  test("an undecodable live document publishes nothing; null evidence never clears and a failure never replaces measured evidence", () => {
    const input = preparationBindingHolds(facts())!;
    expect(preparationPublication(clip(), input, manifest(), null)).toEqual({ evidence: false, preview: false });
    expect(preparationPublication(clip(), input, { layout: null }, admitted.document).evidence).toBe(false);
    const failure = { ...manifest().layout!, state: "failed", reason: "analysis_unavailable" } as unknown as ClipPreparationResult["layout"];
    expect(preparationPublication(clip({ layoutEvidence: manifest().layout }), input, { layout: failure }, admitted.document).evidence).toBe(false);
  });

  test("evidence for a window it does not touch is not published", () => {
    const input = preparationBindingHolds(facts())!;
    expect(preparationPublication(clip(), input, manifest(), { ...admitted.document, clipStartSec: 26, clipEndSec: 29 }).evidence).toBe(false);
  });
});
