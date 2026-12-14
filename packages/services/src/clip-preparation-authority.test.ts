import { describe, expect, test } from "bun:test";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import { editorDocumentSchema, layoutEvidenceCoverage, type TranscriptUtterance } from "@narriflow/validators";
import { clipPreparationInputSchema, type ClipPreparationInput, type ClipPreparationResult } from "@narriflow/validators/clip-preparation";
import { executionDispatchIdentity } from "./execution-dispatch";
import { validateClipPreparationManifest } from "./clip-preparation";
import {
  linkedPreparationAdmission, preparationBindingHash, preparationKey, preparationLiveInput, preparationPublication, preparationServes, preparationUnusable,
  rebuildPreparationInput, selectPreparationAdoption, speechOfUtterances, stalePreparationWakeKind,
  type PreparationCandidateStore, type PreparationGroupNeed, type PreparationLiveFacts, type PreparationRowKey,
} from "./clip-preparation-authority";
import { clipPreparationBinding } from "./clip-preparation-input";
import { preparationAudiogramColor, preparationContains, preparationNeed, preparationWindow, previewWindowOf, storedProxyWindow, type MsWindow } from "./clip-preparation-window";

const ids = { preparation: "02fd9a96-e78d-455f-a676-3b3909a1589a", project: "36b818df-487f-4429-ab59-53be156ab532", clip: "5b0e2f6a-4a3d-4a53-8f55-1d3f6b0f7a11", artifact: "1926d146-807b-4e55-8ef6-0ac87f95bea2" };
const source = { storageKey: "projects/p/source.mp4", etag: '"src"', byteLength: 1000, sha256: "5".repeat(64) };
const video = { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null };
const probe = (over: Record<string, unknown> = {}) => ({ durationSec: 30, audio: null, video,
  facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 30, sizeBytes: 1000, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] }, ...over }) as PreparationLiveFacts["sourceProbe"];
const said = (index: number, startSec: number, endSec: number, text = "w"): TranscriptUtterance =>
  ({ index, speaker: 0, speakerLabel: "A", startSec, endSec, text, confidence: 1, words: [] });
const facts = ({ utterances = [said(0, 8, 12), said(1, 23, 26)], ...over }: Partial<PreparationLiveFacts> & { utterances?: TranscriptUtterance[] } = {}): PreparationLiveFacts => ({
  projectId: ids.project, clipId: ids.clip, sourceRevision: 3, source, sourceProbe: probe(), speech: speechOfUtterances(utterances),
  toolchainFingerprint: "b".repeat(64), engineHash: "e".repeat(64), ...over });
const baseDocument = documents.cases["solo-auto-vertical"].document;
const document = (over: Record<string, unknown> = {}) => editorDocumentSchema.parse({ ...baseDocument, clipStartSec: 10, clipEndSec: 20, transcriptSlice: [], ...over });

/** A row as the database holds it for a key built under `live`. */
async function row(live: PreparationLiveFacts, window: MsWindow, over: Partial<PreparationRowKey & { status: string }> = {}) {
  const audiogramColor = over.audiogramColor ?? null, id = over.id ?? ids.preparation;
  const bindingHash = await preparationBindingHash(live, window, audiogramColor);
  return { id, projectId: ids.project, clipId: ids.clip, deploymentEpoch: 1, sourceRevision: 3, engineHash: live.engineHash, bindingHash,
    windowStartMs: window.startMs, windowEndMs: window.endMs, audiogramColor, status: "queued", ...over };
}
const need = (over: Record<string, unknown> = {}, llmModel = "fixture") => preparationNeed(document(over), llmModel);
const group = (over: Record<string, unknown> = {}, llmModel = "fixture"): PreparationGroupNeed =>
  ({ projectId: ids.project, clipId: ids.clip, deploymentEpoch: 1, document: document(over), llmModel });

describe("the preparation key", () => {
  test("two documents that differ in everything but their window share one binding hash (the headline case)", async () => {
    const d1 = document(), d2 = document({ clipStartSec: 10, clipEndSec: 20, deletedRanges: [{ startSec: 12, endSec: 13 }], sceneBlocks: [],
      captionPreset: { ...d1.captionPreset, highlightColor: "#ff0000" }, studioEdits: { ...d1.studioEdits } });
    expect(JSON.stringify(d2)).not.toBe(JSON.stringify(d1));
    const live = facts();
    const windows = [d1, d2].map(doc => preparationWindow(preparationNeed(doc, "fixture"), 30));
    expect(windows[0]).toEqual(windows[1]!);
    expect(await preparationBindingHash(live, windows[0]!, null)).toBe(await preparationBindingHash(live, windows[1]!, null));
  });

  test("every key component changes the binding hash", async () => {
    const window = { startMs: 6000, endMs: 24_000 }, hash = (over: Parameters<typeof facts>[0], w = window, color: string | null = null) => preparationBindingHash(facts(over), w, color);
    const base = await hash({});
    const changed = await Promise.all([
      hash({ clipId: "7b0e2f6a-4a3d-4a53-8f55-1d3f6b0f7a99" }), hash({ projectId: "46b818df-487f-4429-ab59-53be156ab532" }), hash({ sourceRevision: 4 }),
      hash({ source: { ...source, storageKey: "projects/p/other.mp4" } }), hash({ source: { ...source, etag: '"other"' } }), hash({ source: { ...source, byteLength: 1001 } }), hash({ source: { ...source, sha256: "6".repeat(64) } }),
      hash({ sourceProbe: probe({ durationSec: 31 }) }), hash({ engineHash: "f".repeat(64) }), hash({ toolchainFingerprint: "c".repeat(64) }),
      hash({}, { startMs: 5999, endMs: 24_000 }), hash({}, { startMs: 6000, endMs: 24_001 }),
      // Speech inside the padded window changes the key; speech wholly outside does not.
      hash({ utterances: [said(0, 8, 12, "changed"), said(1, 23, 26)] }),
      hash({}, window, "#ffffff"),
    ]);
    expect(new Set([base, ...changed]).size).toBe(changed.length + 1);
    expect(await hash({ utterances: [said(0, 8, 12), said(1, 23, 26), said(2, 27, 29, "outside the window")] })).toBe(base);
  });

  test("the hash is stable under nested key reorder and ignores the preparation id", async () => {
    const live = facts(), window = { startMs: 6000, endMs: 24_000 };
    const key = (await preparationKey(live, window, null))!;
    const reorder = (value: unknown): unknown => Array.isArray(value) ? value.map(reorder)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reorder(v)])) : value;
    const a = await clipPreparationBinding({ ...key, preparationId: ids.preparation }), b = await clipPreparationBinding({ ...(reorder(key) as typeof key), preparationId: "0b5a1c3e-0a53-4a0e-8d50-a3d0a1c2e3f4" });
    expect(b).toBe(a);
    expect(a).toBe(await preparationBindingHash(live, window, null));
  });

  test("the audio-only colour refine holds both ways", async () => {
    const window = { startMs: 6000, endMs: 24_000 };
    const withVideo = { ...(await preparationKey(facts(), window, null))!, preparationId: ids.preparation, bindingHash: "a".repeat(64) };
    const audioOnlyLive = facts({ sourceProbe: probe({ video: null }) });
    const audioOnly = async (color: string | null) => ({ ...(await preparationKey(audioOnlyLive, window, color))!, preparationId: ids.preparation, bindingHash: "a".repeat(64) });
    expect(clipPreparationInputSchema.safeParse(withVideo).success).toBe(true);
    expect(clipPreparationInputSchema.safeParse({ ...withVideo, audiogramColor: "#ffffff" }).success).toBe(false);
    expect(clipPreparationInputSchema.safeParse(await audioOnly("#ffffff")).success).toBe(true);
    expect(clipPreparationInputSchema.safeParse(await audioOnly(null)).success).toBe(false);
    expect(preparationAudiogramColor(document(), { video })).toBeNull();
    expect(preparationAudiogramColor(document(), { video: null })).toBe(document().captionPreset.highlightColor);
  });
});

describe("the windows", () => {
  const utterances = [said(0, 8, 10.4, "a"), said(1, 10.6, 11.5, "b"), said(2, 11.8, 14, "c")];
  test("a caption text edit leaves need and window unchanged; a boundary-moving edit changes them", () => {
    const slice = (text: string) => ({ transcriptSlice: [{ ...utterances[0]!, text }, utterances[1]!, utterances[2]!], clipStartSec: 10, clipEndSec: 20 });
    expect(need(slice("one"))).toEqual(need(slice("two")));
    expect(preparationWindow(need(slice("one")), 30)).toEqual(preparationWindow(need(slice("two")), 30));
    expect(need({ clipStartSec: 10, clipEndSec: 21 })).not.toEqual(need({ clipStartSec: 10, clipEndSec: 20 }));
    expect(preparationWindow(need({ clipStartSec: 10, clipEndSec: 21 }), 30)).not.toEqual(preparationWindow(need({ clipStartSec: 10, clipEndSec: 20 }), 30));
  });

  test("the window contains its need at the 0 and duration clamps, even 0.5 ms past the duration", () => {
    for (const [startMs, endMs, duration] of [[0, 8000, 30], [100, 8000, 30], [22_000, 30_000, 30], [22_000, 30_000.4, 30], [0, 30_000, 30], [3000, 5000, null], [0, 600_000, 600]] as const) {
      const wanted = { startMs, endMs: Math.round(endMs) };
      expect(preparationContains(preparationWindow(wanted, duration), wanted)).toBe(true);
    }
    // 0.4 ms past the duration rounds to the same millisecond as the duration.
    expect(preparationWindow({ startMs: 22_000, endMs: 30_000 }, 29.9996)).toMatchObject({ endMs: 30_000 });
  });

  test("strict containment: exact, inside, 1 ms early and 1 ms late; the 50 ms evidence tolerance does not apply", () => {
    const window = { startMs: 6000, endMs: 34_000 };
    expect(preparationContains(window, { startMs: 6000, endMs: 34_000 })).toBe(true);
    expect(preparationContains(window, { startMs: 6001, endMs: 33_999 })).toBe(true);
    expect(preparationContains(window, { startMs: 5999, endMs: 34_000 })).toBe(false);
    expect(preparationContains(window, { startMs: 6000, endMs: 34_001 })).toBe(false);
    // Sol's pair: the layout-evidence rule still calls 6..34 evidence "full" for a 5.96..34.04 window; the proxy rule rejects it.
    const evidence = layoutEvidenceFixture({ sourceIdentity: compositionAssetRef("source", ids.project), document: document(), range: { startSec: 6, endSec: 34 } });
    expect(layoutEvidenceCoverage(evidence, { startSec: 5.96, endSec: 34.04 })).toBe("full");
    expect(preparationContains(window, { startMs: 5960, endMs: 34_040 })).toBe(false);
  });

  test("head and tail cases read the playable interval [start, start + duration] of the stored proxy", () => {
    const proxy = storedProxyWindow({ startSec: 6, durationSec: 28 });
    expect(proxy).toEqual({ startMs: 6000, endMs: 34_000 });
    expect(preparationContains(proxy, { startMs: 6000, endMs: 20_000 })).toBe(true);
    expect(preparationContains(proxy, { startMs: 5999, endMs: 20_000 })).toBe(false);
    expect(preparationContains(proxy, { startMs: 20_000, endMs: 34_001 })).toBe(false);
    expect(previewWindowOf({ startMs: 6000, endMs: 34_000 })).toEqual({ startSec: 6, endSec: 34, durationSec: 28 });
  });
});

describe("serves and the live input", () => {
  const window = { startMs: 6000, endMs: 24_000 };
  test("a row serves a group it strictly contains under an unchanged live key", async () => {
    const live = facts(), queued = await row(live, window);
    expect(await preparationServes(queued, group(), live)).toBe(true);
    // The window is strict: a longer trim is not served.
    expect(await preparationServes(queued, group({ clipEndSec: 24.001 }), live)).toBe(false);
    expect(await preparationServes(queued, group({ clipStartSec: 5.999 }), live)).toBe(false);
  });

  test.each<[string, (live: PreparationLiveFacts) => PreparationLiveFacts]>([
    ["a replaced source object", live => ({ ...live, source: { ...live.source, etag: '"other"' } })],
    ["a new source revision", live => ({ ...live, sourceRevision: 4 })],
    ["a changed probe", live => ({ ...live, sourceProbe: probe({ durationSec: 31 }) })],
    ["new speech in the window", live => ({ ...live, speech: speechOfUtterances([said(0, 8, 12, "replaced"), said(1, 23, 26)]) })],
    ["another engine", live => ({ ...live, engineHash: "f".repeat(64) })],
  ])("%s breaks the live key: not served, unusable once completed", async (_name, change) => {
    const live = facts(), queued = await row(live, window), broken = change(live);
    expect(await preparationServes(queued, group(), broken)).toBe(false);
    expect(await rebuildPreparationInput(queued, broken)).toBeNull();
    expect(await preparationUnusable({ ...queued, status: "completed" }, broken)).toBe(true);
    expect(await preparationUnusable({ ...queued, status: "queued" }, broken)).toBe(false);
  });

  test("lineage and colour: another clip, another epoch or another audiogram colour is not served", async () => {
    const live = facts({ sourceProbe: probe({ video: null }) }), queued = await row(live, window, { audiogramColor: "#ffffff" });
    const red = { ...group(), document: document({ captionPreset: { ...document().captionPreset, highlightColor: "#ff0000" } }) };
    expect(await preparationServes(queued, { ...group(), document: document({ captionPreset: { ...document().captionPreset, highlightColor: "#ffffff" } }) }, live)).toBe(true);
    expect(await preparationServes(queued, red, live)).toBe(false);
    expect(await preparationServes(queued, { ...group(), clipId: "7b0e2f6a-4a3d-4a53-8f55-1d3f6b0f7a99" }, live)).toBe(false);
    expect(await preparationServes(queued, { ...group(), deploymentEpoch: 2 }, live)).toBe(false);
  });

  test("failed and superseded rows are unusable whatever the live key; a completed row is unusable without live facts", async () => {
    const live = facts(), queued = await row(live, window);
    for (const status of ["failed", "superseded"]) expect(await preparationUnusable({ ...queued, status }, live)).toBe(true);
    expect(await preparationUnusable({ ...queued, status: "completed" }, live)).toBe(false);
    expect(await preparationUnusable({ ...queued, status: "completed" }, null)).toBe(true);
  });

  test("a document edit is not an input: every supersession cause returns null, the rest rebuilds the sealed input", async () => {
    const live = facts(), job = await row(live, window);
    const project = (over: Partial<NonNullable<Parameters<typeof preparationLiveInput>[0]["project"]>> = {}) => ({ ingestReady: true, workspaceActive: true, live, ...over });
    const run = (over: Partial<Parameters<typeof preparationLiveInput>[0]> = {}) => preparationLiveInput({ job, project: project(), clipInProject: true, runStatuses: ["waiting"], ...over });
    const input = await run();
    expect(input).not.toBeNull();
    // The rebuilt input is byte-identical to the one sealed at admission.
    const sealed = { ...(await preparationKey(live, window, null))!, preparationId: job.id };
    expect(input).toEqual({ ...sealed, bindingHash: job.bindingHash });
    for (const status of ["queued", "waiting", "running", "completed"]) expect(await run({ runStatuses: [status] })).not.toBeNull();
    expect(await run({ runStatuses: ["cancelled", "failed", "waiting"] })).not.toBeNull();
    for (const over of [{ runStatuses: ["cancelled"] }, { runStatuses: ["failed"] }, { runStatuses: [] }, { clipInProject: false }, { project: null },
      { project: project({ ingestReady: false }) }, { project: project({ workspaceActive: false }) }, { project: project({ live: null }) },
      { project: project({ live: facts({ sourceRevision: 4 }) }) }, { project: project({ live: facts({ engineHash: "f".repeat(64) }) }) },
      { project: project({ live: facts({ utterances: [said(0, 9, 12), said(1, 23, 26)] }) }) },
      { project: project({ live: facts({ sourceProbe: probe({ durationSec: 29 }) }) }) }]) expect(await run(over as never)).toBeNull();
  });
});

describe("candidate search", () => {
  const live = facts(), wanted = { startMs: 8000, endMs: 22_000 }, exactWindow = { startMs: 6000, endMs: 24_000 };
  /** A fake store applying the real `where` semantics: each read filters, then limits. */
  const store = (rows: Array<Awaited<ReturnType<typeof row>> & { proxyCurrent?: boolean; analysisUnavailable?: boolean }>, calls: string[] = []): PreparationCandidateStore<(typeof rows)[number]> => ({
    completed: async () => { calls.push("completed"); return rows.filter(r => r.status === "completed" && r.proxyCurrent && !r.analysisUnavailable).slice(0, 2); },
    exact: async hash => { calls.push("exact"); return rows.find(r => ["queued", "running"].includes(r.status) && r.bindingHash === hash) ?? null; },
    covering: async window => { calls.push("covering"); return rows.filter(r => ["queued", "running"].includes(r.status) && r.windowStartMs <= window.startMs && r.windowEndMs >= window.endMs).slice(0, 8); },
  });
  const serves = (candidate: PreparationRowKey) => preparationServes(candidate, { ...group(), document: document({ clipStartSec: 8, clipEndSec: 22 }) }, live);
  const search = async (rows: Parameters<typeof store>[0], logged: unknown[] = []) => selectPreparationAdoption({ store: store(rows), need: wanted, exactBindingHash: (await preparationBindingHash(live, exactWindow, null))!,
    serves, onBrokenInvariant: found => logged.push(found) });
  const make = (index: number, over: Record<string, unknown> = {}) => row(live, exactWindow, { id: crypto.randomUUID(), ...over }).then(value => ({ ...value, ...over, index })) as Promise<Awaited<ReturnType<typeof row>> & { proxyCurrent?: boolean; analysisUnavailable?: boolean }>;

  test("eight completed rows of the key with stale proxies or failed analysis, plus a ninth in-flight exact row: the in-flight row is adopted, nothing is inserted", async () => {
    const rejected = await Promise.all(Array.from({ length: 8 }, (_, index) => make(index, { status: "completed", proxyCurrent: index % 2 !== 0, analysisUnavailable: index % 2 === 1 })));
    const inFlight = await make(8, { status: "running" });
    const result = await search([...rejected, inFlight]);
    expect(result).toEqual({ kind: "adopt", row: inFlight, via: "exact" });
  });

  test("the same eight plus a ninth completed row whose proxy is current: that row is adopted", async () => {
    const rejected = await Promise.all(Array.from({ length: 8 }, (_, index) => make(index, { status: "completed", proxyCurrent: false })));
    const current = await make(8, { status: "completed", proxyCurrent: true });
    expect(await search([...rejected, current])).toEqual({ kind: "adopt", row: current, via: "completed" });
  });

  test("a covering in-flight row of another window is adopted; with none and no exact row in flight, insert", async () => {
    const wide = await row(live, { startMs: 4000, endMs: 26_000 }, { id: crypto.randomUUID() });
    expect(await search([wide])).toEqual({ kind: "adopt", row: wide, via: "covering" });
    expect(await search([])).toEqual({ kind: "insert" });
    // A covering row that does not serve (its live key broke) is skipped.
    const stale = await row(facts({ sourceRevision: 4 }), { startMs: 4000, endMs: 26_000 }, { id: crypto.randomUUID(), sourceRevision: 3 });
    expect(await search([{ ...stale, bindingHash: "9".repeat(64) }])).toEqual({ kind: "insert" });
  });

  test("an exact-key row in flight never yields an insert, even when the bounded covering read would miss it", async () => {
    const decoys = await Promise.all(Array.from({ length: 8 }, (_, index) => row(live, { startMs: 1000 + index, endMs: 28_000 }, { id: crypto.randomUUID(), bindingHash: `${index}`.repeat(64) })));
    const exact = await make(9, { status: "queued" });
    // The decoys fill the covering page with rows that do not serve.
    const result = await search([...decoys, exact]);
    expect(result).toMatchObject({ kind: "adopt", via: "exact" });
    expect(result.kind === "adopt" && result.row.id).toBe(exact.id);
  });

  test("two rows sharing the current proxy: no match from the completed read, the error is reported, the exact read still decides", async () => {
    const logged: unknown[] = [];
    const first = await make(0, { status: "completed", proxyCurrent: true }), second = await make(1, { status: "completed", proxyCurrent: true });
    expect(await search([first, second], logged)).toEqual({ kind: "insert" });
    expect(logged).toHaveLength(1);
  });
});

describe("linked rows", () => {
  const unreachable = () => { throw new Error("serves must not be evaluated"); };
  const live = facts();
  const linked = (status: string) => ({ status, windowStartMs: 6000, windowEndMs: 24_000 });
  test.each(["failed", "superseded"])("a %s linked row fails before `serves` is evaluated", async status => {
    let called = 0;
    expect(await linkedPreparationAdmission(linked(status), live, async () => { called++; return true; })).toEqual({ kind: "failed", code: "clip_preparation_failed" });
    expect(called).toBe(0);
    await expect(linkedPreparationAdmission(linked(status), live, unreachable as never)).resolves.toMatchObject({ kind: "failed" });
  });

  test("a usable row is admitted; an in-flight row whose key broke waits with the stale wake; a completed one is stale", async () => {
    expect(await linkedPreparationAdmission(linked("queued"), live, async () => true)).toEqual({ kind: "admit" });
    expect(await linkedPreparationAdmission(linked("completed"), live, async () => true)).toEqual({ kind: "admit" });
    for (const status of ["queued", "running"]) expect(await linkedPreparationAdmission(linked(status), live, async () => false)).toEqual({ kind: "wait_with_stale_wake" });
    expect(await linkedPreparationAdmission(linked("completed"), live, async () => false)).toEqual({ kind: "failed", code: "clip_preparation_stale" });
  });
});

describe("the dedicated stale wake", () => {
  /** A fake dispatch store with the real identity and the real `dueAt` conflict rule. */
  function dispatchStore() {
    const rows = new Map<string, { dueAt: number; wakeKind: string | null; id: string }>();
    return { rows, async append(input: { deploymentEpoch: number; kind: "operation_driver"; subject: { kind: "clip_preparation"; id: string }; generation: number; dueAt: Date; wakeKind: string | null }) {
      const { deliveryKey } = await executionDispatchIdentity(input);
      const existing = rows.get(deliveryKey);
      if (existing && (existing.dueAt !== input.dueAt.getTime() || existing.wakeKind !== input.wakeKind)) throw new Error("dispatch_conflict");
      if (!existing) rows.set(deliveryKey, { dueAt: input.dueAt.getTime(), wakeKind: input.wakeKind, id: crypto.randomUUID() });
      return rows.get(deliveryKey)!.id;
    } };
  }

  test("P is queued with no attempt and no watchdog; three admissions append one registration and one wake, the wake supersedes P and the group fails next", async () => {
    const window = { startMs: 6000, endMs: 24_000 }, createdAt = new Date("2026-12-05T10:00:00.000Z");
    const original = facts(), job = await row(original, window, { status: "queued" });
    let live = original, status = "queued";
    const store = dispatchStore(), statuses: string[] = [];
    const admit = async () => {
      const decision = await linkedPreparationAdmission({ ...job, status }, live, () => preparationServes(job, group(), live));
      if (decision.kind !== "wait_with_stale_wake") return decision;
      const subject = { kind: "clip_preparation" as const, id: job.id }, common = { deploymentEpoch: 1, kind: "operation_driver" as const, subject, generation: 1 };
      const registration = await store.append({ ...common, dueAt: createdAt, wakeKind: null });
      const wake = await store.append({ ...common, dueAt: createdAt, wakeKind: stalePreparationWakeKind(await preparationBindingHash(live, window, null)) });
      return { ...decision, registration, wake };
    };
    // The speech inside P's window is replaced after admission.
    live = facts({ utterances: [said(0, 8, 12, "replaced"), said(1, 23, 26)] });
    const first = await admit(), second = await admit(), third = await admit();
    expect([first, second, third].map(call => call.kind)).toEqual(Array(3).fill("wait_with_stale_wake"));
    expect(store.rows.size).toBe(2);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    const wakeRow = [...store.rows.values()].find(value => value.wakeKind !== null)!;
    expect(wakeRow.wakeKind).toMatch(/^stale_[a-f0-9]{32}$/);
    expect(wakeRow.wakeKind!.length).toBeLessThanOrEqual(40);
    expect(wakeRow.dueAt).toBe(createdAt.getTime());

    // The delivered wake runs the completion authority: the broken key supersedes P, and the group's next admission fails.
    const input = await preparationLiveInput({ job, project: { ingestReady: true, workspaceActive: true, live }, clipInProject: true, runStatuses: ["waiting"] });
    expect(input).toBeNull();
    status = "superseded"; statuses.push(status);
    expect(await admit()).toEqual({ kind: "failed", code: "clip_preparation_failed" });
  });

  test("the key recovers before the wake runs: P stays; a later, different breakage appends a new wake identity", async () => {
    const window = { startMs: 6000, endMs: 24_000 }, original = facts(), job = await row(original, window);
    const kind = async (live: PreparationLiveFacts) => stalePreparationWakeKind(await preparationBindingHash(live, window, null));
    const broken = facts({ utterances: [said(0, 8, 12, "one"), said(1, 23, 26)] }), anotherBreak = facts({ utterances: [said(0, 8, 12, "two"), said(1, 23, 26)] });
    expect(await kind(broken)).not.toBe(await kind(anotherBreak));
    expect(await kind(broken)).toBe(await kind(broken));
    // Recovered: the live key is the row's again, so the wake finds a wanted preparation and leaves it queued.
    expect(await preparationLiveInput({ job, project: { ingestReady: true, workspaceActive: true, live: original }, clipInProject: true, runStatuses: ["waiting"] })).not.toBeNull();
    const identity = (wakeKind: string) => executionDispatchIdentity({ deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "clip_preparation", id: job.id }, generation: 1, wakeKind });
    expect((await identity(await kind(broken))).deliveryKey).not.toBe((await identity(await kind(anotherBreak))).deliveryKey);
    // One workflow instance for the preparation, so the scheduler's wake path reaches the (possibly errored) original and then registers an independent continuation.
    expect((await identity(await kind(broken))).instanceId).toBe((await identity(await kind(anotherBreak))).instanceId);
  });
});

describe("publication", () => {
  const manifestFor = (start: number, end: number): ClipPreparationResult => ({
    version: 1, preparationId: ids.preparation, bindingHash: "a".repeat(64),
    preview: { artifactId: ids.artifact, startSec: start, durationSec: end - start }, peaks: { state: "unavailable", reason: "no_audio" },
    layout: layoutEvidenceFixture({ sourceIdentity: compositionAssetRef("source", ids.project), document: document(), range: { startSec: start, endSec: end } }),
  });
  const clip = (over: Partial<{ llmModel: string; layoutEvidence: unknown }> = {}) => ({ llmModel: "fixture", layoutEvidence: null, ...over });
  const input = (window: MsWindow, audiogramColor: string | null = null) => ({ window, audiogramColor });

  test("the preview publishes for an inner trim, not for 1 ms past an edge", () => {
    const result = manifestFor(6, 24), prepared = input({ startMs: 6000, endMs: 24_000 });
    expect(preparationPublication(clip(), prepared, result, document({ clipStartSec: 10, clipEndSec: 20 }))).toEqual({ evidence: true, preview: true });
    expect(preparationPublication(clip(), prepared, result, document({ clipStartSec: 6, clipEndSec: 24 })).preview).toBe(true);
    expect(preparationPublication(clip(), prepared, result, document({ clipStartSec: 5.999, clipEndSec: 20 })).preview).toBe(false);
    expect(preparationPublication(clip(), prepared, result, document({ clipStartSec: 10, clipEndSec: 24.001 })).preview).toBe(false);
  });

  test("an audio-only colour mismatch blocks the preview, not the evidence", () => {
    const result = manifestFor(6, 24), red = { ...document().captionPreset, highlightColor: "#ff0000" };
    expect(preparationPublication(clip(), input({ startMs: 6000, endMs: 24_000 }, "#ffffff"), result, document({ captionPreset: { ...red, highlightColor: "#ffffff" } })).preview).toBe(true);
    expect(preparationPublication(clip(), input({ startMs: 6000, endMs: 24_000 }, "#ffffff"), result, document({ captionPreset: red })).preview).toBe(false);
  });

  test("evidence cases are unchanged: null never clears, a failure never replaces measured evidence, an untouched window is not published, an undecodable document publishes nothing", () => {
    const result = manifestFor(6, 24), prepared = input({ startMs: 6000, endMs: 24_000 });
    expect(preparationPublication(clip(), prepared, result, null)).toEqual({ evidence: false, preview: false });
    expect(preparationPublication(clip(), prepared, { layout: null }, document()).evidence).toBe(false);
    const failure = { ...result.layout!, state: "failed", reason: "analysis_unavailable" } as unknown as ClipPreparationResult["layout"];
    expect(preparationPublication(clip({ layoutEvidence: result.layout }), prepared, { layout: failure }, document()).evidence).toBe(false);
    expect(preparationPublication(clip(), prepared, result, document({ clipStartSec: 26, clipEndSec: 29 })).evidence).toBe(false);
  });

  test("ticket 26's tie rule: equal coverage replaces only by a strictly wider range", () => {
    const stored = manifestFor(6, 24).layout, same = manifestFor(6, 24), wider = manifestFor(4, 26), prepared = input({ startMs: 4000, endMs: 26_000 });
    expect(preparationPublication(clip({ layoutEvidence: stored }), prepared, same, document()).evidence).toBe(false);
    expect(preparationPublication(clip({ layoutEvidence: stored }), prepared, wider, document()).evidence).toBe(true);
  });

  test("a manifest is still validated against the sealed window", async () => {
    const live = facts(), window = { startMs: 6000, endMs: 24_000 };
    const sealed = { ...(await preparationKey(live, window, null))!, preparationId: ids.preparation, bindingHash: await preparationBindingHash(live, window, null) } as ClipPreparationInput;
    expect(() => validateClipPreparationManifest(sealed, { ...manifestFor(6, 24), bindingHash: sealed.bindingHash })).not.toThrow();
    expect(() => validateClipPreparationManifest(sealed, { ...manifestFor(8, 24), bindingHash: sealed.bindingHash })).toThrow("clip_preparation_input_invalid");
  });
});

describe("restore", () => {
  test("a restored row keeps the old row's window and colour, under its new id", async () => {
    const live = facts({ sourceProbe: probe({ video: null }) }), window = { startMs: 4000, endMs: 26_000 };
    const old = await row(live, window, { audiogramColor: "#ffffff", status: "completed" });
    // The restore id is another id: the binding does not depend on it.
    const restored = { ...old, id: "0b5a1c3e-0a53-4a0e-8d50-a3d0a1c2e3f4", deploymentEpoch: 2 };
    const input = await rebuildPreparationInput(restored, live);
    expect(input).toMatchObject({ preparationId: restored.id, window, audiogramColor: "#ffffff", bindingHash: old.bindingHash });
    // A smaller window derived from the group would be another row: it is never built.
    expect(await rebuildPreparationInput({ ...restored, windowStartMs: 8000 }, live)).toBeNull();
  });
});
