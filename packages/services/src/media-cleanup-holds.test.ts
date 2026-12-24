import { describe, expect, test } from "bun:test";
import type { ExecutionArtifact, MediaCleanupObligation } from "@prisma/client";
import { executionInputRetainUntil } from "./execution-input-retention";
import { selectionExecutionObjectRetainUntil } from "./execution-object-cleanup";
import { ASSET_LIBRARY_DELETE_GRACE_MS, holdRevisitAt, mediaCleanupObjectRetainUntil, SUPERSEDED_RENDER_PARK_MS } from "./media-cleanup-holds";
import { PROJECT_HELD_REVISIT_MS, SUPERSEDED_RENDER_GRACE_MS } from "./media-cleanup-contract";
import { publicationObjectIsHeld } from "./publication-cleanup";
import { renderGroupExportIdentity } from "./render-group-contract";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const now = new Date("2026-12-06T00:00:00.000Z");
const past = new Date(now.getTime() - DAY);
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const KEY = "execution/1/ingest/source.mp4";

type ProjectRow = { purgeStartedAt: Date | null; expiresAt: Date | null; sourceStorageKey?: string | null };
const live: ProjectRow = { purgeStartedAt: null, expiresAt: null };
const expiredNotPurging: ProjectRow = { purgeStartedAt: null, expiresAt: past };
const purging: ProjectRow = { purgeStartedAt: past, expiresAt: past };

/** Honors `select`, so a hold that starts reading `expiresAt` again would see it. */
function projectTable(row: ProjectRow | null) {
  return { findUnique: async ({ select }: { select: Record<string, true> }) => row && Object.fromEntries(Object.keys(select).map((key) => [key, row[key as keyof ProjectRow]])) };
}

function intent(over: Partial<MediaCleanupObligation> = {}) {
  return { objectKey: KEY, cleanupClass: "assigned_artifact", projectId: null, clipId: null, ...over } as MediaCleanupObligation;
}

/** A committed artifact whose grant and operation drains have passed. */
function assignedTx(subjectKind: string, extra: Record<string, unknown> = {}, project: ProjectRow | null = live, role = "other") {
  const artifact = { id: "artifact-1", storageKey: KEY, role, attemptToken: "token", committedAt: past, grantExpiresAt: past, attempt: { operationDeadlineAt: past } } as unknown as ExecutionArtifact;
  return {
    visualAsset: { findUnique: async () => null },
    audioAsset: { findUnique: async () => null },
    brandFont: { findUnique: async () => null },
    executionArtifact: { findUnique: async () => artifact },
    executionAttempt: { findUniqueOrThrow: async () => ({ dispatch: { subjectKind, subjectId: OTHER_ID } }) },
    ingestJob: { findUnique: async () => ({ projectId: PROJECT }) },
    project: projectTable(project),
    ...extra,
  } as never;
}

describe("hold kinds", () => {
  test("a Project-held object is asked again in 30 days, other holds in one day", () => {
    expect(PROJECT_HELD_REVISIT_MS).toBe(30 * DAY);
    expect(holdRevisitAt("project", now).getTime() - now.getTime()).toBe(30 * DAY);
    expect(holdRevisitAt("other", now).getTime() - now.getTime()).toBe(DAY);
  });

  test("a live Project's ingest artifact parks for 30 days", async () => {
    expect(await mediaCleanupObjectRetainUntil(assignedTx("ingest_job"), intent(), now)).toEqual(new Date(now.getTime() + 30 * DAY));
  });

  test("an expired Project that has not started its purge is still live", async () => {
    expect(await mediaCleanupObjectRetainUntil(assignedTx("ingest_job", {}, expiredNotPurging), intent(), now)).toEqual(new Date(now.getTime() + 30 * DAY));
  });

  test("a purging or missing Project releases the object", async () => {
    expect(await mediaCleanupObjectRetainUntil(assignedTx("ingest_job", {}, purging), intent(), now)).toBeNull();
    expect(await mediaCleanupObjectRetainUntil(assignedTx("ingest_job", {}, null), intent(), now)).toBeNull();
  });

  test("probe and library holds keep the one-day check", async () => {
    const probe = assignedTx("outbound_probe", { outboundProbe: { findFirst: async () => ({ workspaceId: OTHER_ID }) }, workspace: { findUnique: async () => ({ status: "active" }) } }, live, "probe");
    expect(await mediaCleanupObjectRetainUntil(probe, intent(), now)).toEqual(new Date(now.getTime() + DAY));
    const library = assignedTx("ingest_job", { visualAsset: { findUnique: async () => ({ deletedAt: null }) } });
    expect(await mediaCleanupObjectRetainUntil(library, intent(), now)).toEqual(new Date(now.getTime() + DAY));
  });

  test("an unfinished generation job keeps the one-day check; a Clip's file parks for 30 days", async () => {
    const generating = {
      visualAsset: { findUnique: async () => null }, audioAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null }, executionArtifact: { findUnique: async () => null },
      executionAttempt: { findFirst: async () => ({ dispatch: { subjectId: OTHER_ID } }) },
      generatedMediaJob: { findUnique: async () => ({ usageStatus: "reserved", outcomeUnknown: false, status: "completed" }) },
    } as never;
    expect(await mediaCleanupObjectRetainUntil(generating, intent({ cleanupClass: "generated_asset", objectKey: "private/gen.png" }), now)).toEqual(new Date(now.getTime() + DAY));
    const clipFile = {
      visualAsset: { findUnique: async () => null }, audioAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null }, executionArtifact: { findUnique: async () => null },
      project: projectTable(live), clip: { findUnique: async () => ({ previewStorageKey: KEY }) },
    } as never;
    expect(await mediaCleanupObjectRetainUntil(clipFile, intent({ cleanupClass: "preview_proxy", projectId: PROJECT, clipId: OTHER_ID }), now)).toEqual(new Date(now.getTime() + 30 * DAY));
  });
});

describe("an Editor Package's ZIP", () => {
  const DRAIN = 3 * HOUR;
  /** `variant` is the row that names the ZIP, or null once its package was replaced, swept or deleted. */
  const held = (variant: { packageExpiresAt: Date | null } | null, project: ProjectRow | null = live) => mediaCleanupObjectRetainUntil(assignedTx("render_group", {
    renderGroup: { findUnique: async () => ({ clipId: OTHER_ID, status: "completed", workflowRun: { projectId: PROJECT, status: "completed" } }) },
    clip: { findFirst: async () => ({ id: OTHER_ID }) },
    clipExportVariant: { findFirst: async ({ where }: { where: unknown }) => {
      expect(where).toEqual({ storageKey: KEY, export: { clipId: OTHER_ID } });
      return variant && { export: variant };
    } },
  }, project, "editor_package"), intent(), now);

  test("is held to the exact end of its last possible download, then released", async () => {
    const soon = new Date(now.getTime() + HOUR);
    expect(await held({ packageExpiresAt: soon })).toEqual(new Date(soon.getTime() + DRAIN));
    // Expired, inside the drain.
    expect(await held({ packageExpiresAt: new Date(now.getTime() - DRAIN + 1) })).toEqual(new Date(now.getTime() + 1));
    expect(await held({ packageExpiresAt: new Date(now.getTime() - DRAIN) })).toBeNull();
  });

  test("is looked at daily until its expiry is written, and is free when nothing names it or its Project is going", async () => {
    expect(await held({ packageExpiresAt: null })).toEqual(new Date(now.getTime() + DAY));
    expect(await held(null)).toBeNull();
    expect(await held({ packageExpiresAt: new Date(now.getTime() + HOUR) }, purging)).toBeNull();
  });
});

describe("Project liveness for execution inputs", () => {
  const GROUP = "33333333-3333-4333-8333-333333333333";
  const INPUT = "44444444-4444-4444-8444-444444444444";
  const inputKey = `projects/${PROJECT}/render-groups/${GROUP}/${INPUT}.json`;
  const database = (project: ProjectRow | null) => ({
    renderGroup: { findUnique: async () => ({ inputStorageKey: inputKey, operationDeadlineAt: past, clipId: OTHER_ID, workflowRun: { projectId: PROJECT } }) },
    project: projectTable(project),
    clip: { findFirst: async () => ({ id: OTHER_ID }) },
    $queryRaw: async () => [{ now }],
  }) as never;

  test("a live or expired-but-not-purging Project parks the capsule for 30 days", async () => {
    expect(await executionInputRetainUntil(database(live), inputKey)).toEqual(new Date(now.getTime() + 30 * DAY));
    expect(await executionInputRetainUntil(database(expiredNotPurging), inputKey)).toEqual(new Date(now.getTime() + 30 * DAY));
  });

  test("a purging Project releases it once its drain has passed", async () => {
    expect(await executionInputRetainUntil(database(purging), inputKey)).toBeNull();
  });

  test("selection objects follow the same rule", async () => {
    const RUN = "55555555-5555-4555-8555-555555555555";
    const key = `projects/${PROJECT}/selection/${RUN}/${INPUT}/${"a".repeat(64)}.json`;
    const selection = (project: ProjectRow | null) => ({
      clipSelectionWindow: { findFirst: async () => ({ operationDeadlineAt: past, projectId: PROJECT }) },
      project: projectTable(project),
      $queryRaw: async () => [{ now }],
    }) as never;
    expect(await selectionExecutionObjectRetainUntil(selection(live), key)).toEqual(new Date(now.getTime() + 30 * DAY));
    expect(await selectionExecutionObjectRetainUntil(selection(expiredNotPurging), key)).toEqual(new Date(now.getTime() + 30 * DAY));
    expect(await selectionExecutionObjectRetainUntil(selection(purging), key)).toBeNull();
  });
});

describe("publication holds", () => {
  const POST = "66666666-6666-4666-8666-666666666666";
  const CLAIM = "77777777-7777-4777-8777-777777777777";
  const key = `execution-inputs/1/publication/${POST}/1/${CLAIM}.json`;
  const database = (project: ProjectRow) => ({
    publicationClaim: { findUnique: async () => ({ attempt: { socialPostId: POST }, workState: { inputPlan: { storageKey: key } } }) },
    socialPost: { findUnique: async () => ({ status: "publishing", project }) },
  }) as never;

  test("an unresolved publication holds until its Project's purge starts", async () => {
    expect(await publicationObjectIsHeld(database(live), key)).toBe(true);
    expect(await publicationObjectIsHeld(database(expiredNotPurging), key)).toBe(true);
    expect(await publicationObjectIsHeld(database(purging), key)).toBe(false);
  });
});

describe("Asset Library object lifetime", () => {
  const HOUR = 3_600_000;
  const LIVE_KEY = "workspaces/w1/library/live.png";
  const DELETED_KEY = "workspaces/w1/library/deleted.png";
  const THUMB_KEY = "workspaces/w1/library/thumb.webp";
  const AUDIO_KEY = "workspaces/w1/library/song.mp3";
  const FONT_KEY = "workspaces/w1/library/font.woff2";
  const BINARY_KEY = "execution/1/validation/binary.png";
  const UPLOAD_INPUT_KEY = "workspaces/w1/uploads/input.png";
  const WORKSPACE = "99999999-9999-4999-8999-999999999999";

  type Row = { deletedAt: Date | null; userId?: string | null; workspaceId?: string | null };
  interface Store {
    visual?: Record<string, Row>;
    visualThumb?: Record<string, Row>;
    audio?: Record<string, Row>;
    font?: Record<string, { userId?: string | null; workspaceId?: string | null }>;
    closed?: boolean;
    /** Committed artifacts by key: role, and the subject kind of the job that assigned it. */
    artifacts?: Record<string, { role: string; subjectKind: string }>;
    /** The generation job that assigned a `generated_media` artifact; settled (completed, usage finalized) by default. */
    generation?: { usageStatus: string; outcomeUnknown: boolean; status: string };
    project?: ProjectRow | null;
  }
  const at = (ms: number) => new Date(now.getTime() + ms);
  const deletedAgo = (ms: number): Row => ({ deletedAt: at(-ms), workspaceId: WORKSPACE });
  const liveRow: Row = { deletedAt: null, workspaceId: WORKSPACE };

  /** A store that answers by key, so a hold that asks the wrong table or column gets nothing. */
  function store(over: Store) {
    const lookup = <T>(table: Record<string, T> | undefined) => async ({ where }: { where: Record<string, string> }) => table?.[Object.values(where)[0]!] ?? null;
    return {
      visualAsset: { findUnique: async (args: { where: Record<string, string> }) => ("storageKey" in args.where ? lookup(over.visual) : lookup(over.visualThumb))(args) },
      audioAsset: { findUnique: lookup(over.audio) },
      brandFont: { findUnique: lookup(over.font) },
      workspace: { findFirst: async () => (over.closed ? { id: WORKSPACE } : null), findUnique: async () => ({ status: over.closed ? "closed" : "active" }) },
      executionArtifact: { findUnique: async ({ where }: { where: { storageKey: string } }) => {
        const artifact = over.artifacts?.[where.storageKey];
        return artifact ? { id: `artifact-${where.storageKey}`, storageKey: where.storageKey, role: artifact.role, attemptToken: artifact.subjectKind, committedAt: past, grantExpiresAt: past, attempt: { operationDeadlineAt: past } } : null;
      } },
      executionAttempt: { findUniqueOrThrow: async ({ where }: { where: { attemptToken: string } }) => ({ dispatch: { subjectKind: where.attemptToken, subjectId: OTHER_ID } }) },
      generatedMediaJob: { findUnique: async ({ select }: { select: Record<string, true> }) => {
        const row = { projectId: PROJECT, usageStatus: "finalized", outcomeUnknown: false, status: "completed", ...over.generation };
        return Object.fromEntries(Object.keys(select).map((key) => [key, row[key as keyof typeof row]]));
      } },
      thumbnailFrameOperation: { findUnique: async () => ({ projectId: PROJECT }) },
      project: projectTable(over.project === undefined ? live : over.project),
    } as never;
  }
  const retainUntil = (tx: never, objectKey: string, over: Partial<MediaCleanupObligation> = {}, when = now) =>
    mediaCleanupObjectRetainUntil(tx, intent({ objectKey, cleanupClass: "owner_object", ...over }), when);
  const assigned = { cleanupClass: "assigned_artifact" } as const;

  test("the grace is 24 hours", () => {
    expect(ASSET_LIBRARY_DELETE_GRACE_MS).toBe(24 * HOUR);
  });

  test("a live visual, its thumbnail and a live user audio file hold with the daily check and no deadline", async () => {
    const tx = store({ visual: { [LIVE_KEY]: liveRow }, visualThumb: { [THUMB_KEY]: liveRow }, audio: { [AUDIO_KEY]: { ...liveRow, userId: OTHER_ID } } });
    for (const key of [LIVE_KEY, THUMB_KEY, AUDIO_KEY]) {
      expect(await retainUntil(tx, key)).toEqual(at(DAY));
      expect(await retainUntil(tx, key, {}, at(400 * DAY))).toEqual(at(401 * DAY));
    }
  });

  test("a soft-deleted visual, thumbnail or user audio file holds until deletedAt + 24 h, then not", async () => {
    const row = deletedAgo(HOUR);
    const tx = store({ visual: { [DELETED_KEY]: row }, visualThumb: { [THUMB_KEY]: row }, audio: { [AUDIO_KEY]: { ...row, userId: OTHER_ID } } });
    for (const key of [DELETED_KEY, THUMB_KEY, AUDIO_KEY]) {
      expect(await retainUntil(tx, key)).toEqual(at(23 * HOUR));
      expect(await retainUntil(tx, key, {}, at(23 * HOUR))).toBeNull();
      expect(await retainUntil(tx, key, {}, at(23 * HOUR + 1000))).toBeNull();
    }
  });

  test("curated audio belongs to the catalog and is never held here", async () => {
    expect(await retainUntil(store({ audio: { [AUDIO_KEY]: { deletedAt: null, userId: null, workspaceId: null } } }), AUDIO_KEY)).toBeNull();
  });

  test("a font row holds whether or not it is deleted", async () => {
    expect(await retainUntil(store({ font: { [FONT_KEY]: { workspaceId: WORKSPACE } } }), FONT_KEY)).toEqual(at(DAY));
  });

  test("the longest hold wins when more than one row names a key", async () => {
    const older = deletedAgo(20 * HOUR);
    const newer = deletedAgo(HOUR);
    expect(await retainUntil(store({ visual: { [LIVE_KEY]: older }, audio: { [LIVE_KEY]: { ...newer, userId: OTHER_ID } } }), LIVE_KEY)).toEqual(at(23 * HOUR));
    expect(await retainUntil(store({ visual: { [LIVE_KEY]: newer }, visualThumb: { [LIVE_KEY]: liveRow } }), LIVE_KEY)).toEqual(at(DAY));
    expect(await retainUntil(store({ visual: { [LIVE_KEY]: liveRow }, font: { [LIVE_KEY]: { workspaceId: WORKSPACE } }, audio: { [LIVE_KEY]: { ...older, userId: OTHER_ID } } }), LIVE_KEY)).toEqual(at(DAY));
  });

  test("a closed Workspace's rows hold nothing, in every branch, live or deleted", async () => {
    const tx = store({
      closed: true,
      visual: { [LIVE_KEY]: liveRow, [DELETED_KEY]: deletedAgo(HOUR) }, visualThumb: { [THUMB_KEY]: liveRow },
      audio: { [AUDIO_KEY]: { ...liveRow, userId: OTHER_ID } }, font: { [FONT_KEY]: { workspaceId: WORKSPACE } },
    });
    for (const key of [LIVE_KEY, DELETED_KEY, THUMB_KEY, AUDIO_KEY, FONT_KEY]) expect(await retainUntil(tx, key)).toBeNull();
  });

  test("a user-owned row with no Workspace id follows that user's personal Workspace", async () => {
    const asked: unknown[] = [];
    const tx = store({ visual: { [LIVE_KEY]: { deletedAt: null, userId: OTHER_ID, workspaceId: null } }, closed: true }) as unknown as { workspace: { findFirst: (args: unknown) => Promise<unknown> } };
    const original = tx.workspace.findFirst;
    tx.workspace.findFirst = async (args) => { asked.push(args); return original(args); };
    expect(await retainUntil(tx as never, LIVE_KEY)).toBeNull();
    expect(asked[0]).toMatchObject({ where: { personalOwnerUserId: OTHER_ID, status: "closed" } });
  });

  test("an old assignment obligation and a fresh delete obligation are both retained for 24 h, then both released", async () => {
    const tx = store({ visual: { [BINARY_KEY]: deletedAgo(HOUR) }, artifacts: { [BINARY_KEY]: { role: "validated_asset", subjectKind: "generated_media" } } });
    const obligations = [{ cleanupClass: "assigned_artifact", origin: "assigned_execution_artifact" }, { cleanupClass: "owner_object", origin: "asset_library_delete" }] as const;
    for (const obligation of obligations) {
      expect(await retainUntil(tx, BINARY_KEY, obligation)).toEqual(at(23 * HOUR));
      expect(await retainUntil(tx, BINARY_KEY, obligation, at(24 * HOUR - HOUR + 1000))).toBeNull();
    }
  });

  test("a file deleted and uploaded again within the grace has two keys that do not affect each other", async () => {
    const tx = store({ visual: { [DELETED_KEY]: deletedAgo(HOUR), [LIVE_KEY]: liveRow } });
    expect(await retainUntil(tx, DELETED_KEY)).toEqual(at(23 * HOUR));
    expect(await retainUntil(tx, LIVE_KEY)).toEqual(at(DAY));
    expect(await retainUntil(tx, DELETED_KEY, {}, at(23 * HOUR + 1000))).toBeNull();
    expect(await retainUntil(tx, LIVE_KEY, {}, at(23 * HOUR + 1000))).toEqual(at(23 * HOUR + 1000 + DAY));
  });

  test("a promoted generated row holds its object as a live library file, and an unadopted generated binary is released", async () => {
    const tx = store({ visual: { [LIVE_KEY]: liveRow }, artifacts: { [LIVE_KEY]: { role: "validated_asset", subjectKind: "generated_media" }, [BINARY_KEY]: { role: "validated_asset", subjectKind: "generated_media" } } });
    expect(await retainUntil(tx, LIVE_KEY, assigned)).toEqual(at(DAY));
    expect(await retainUntil(tx, BINARY_KEY, assigned)).toBeNull();
  });

  test("a thumbnail key follows the 24 h rule after its row is deleted", async () => {
    const live = store({ visualThumb: { [THUMB_KEY]: liveRow }, artifacts: { [THUMB_KEY]: { role: "thumbnail", subjectKind: "thumbnail_frame" } } });
    expect(await retainUntil(live, THUMB_KEY, assigned)).toEqual(at(DAY));
    const deleted = store({ visualThumb: { [THUMB_KEY]: deletedAgo(HOUR) }, artifacts: { [THUMB_KEY]: { role: "thumbnail", subjectKind: "thumbnail_frame" } } });
    expect(await retainUntil(deleted, THUMB_KEY, assigned)).toEqual(at(23 * HOUR));
    expect(await retainUntil(deleted, THUMB_KEY, assigned, at(23 * HOUR + 1000))).toBeNull();
  });

  test("a settled generation's unadopted binary is released once due, not after 30 days", async () => {
    const tx = store({ artifacts: { [BINARY_KEY]: { role: "validated_asset", subjectKind: "generated_media" } } });
    expect(await retainUntil(tx, BINARY_KEY, assigned)).toBeNull();
  });

  test("a job that resolved to an existing live file releases its own outputs and the existing file keeps its keys", async () => {
    const tx = store({
      visual: { [LIVE_KEY]: liveRow }, visualThumb: { [`${LIVE_KEY}.thumb`]: liveRow },
      artifacts: { [BINARY_KEY]: { role: "validated_asset", subjectKind: "generated_media" }, [THUMB_KEY]: { role: "thumbnail", subjectKind: "thumbnail_frame" } },
    });
    expect(await retainUntil(tx, BINARY_KEY, assigned)).toBeNull();
    expect(await retainUntil(tx, THUMB_KEY, assigned)).toBeNull();
    expect(await retainUntil(tx, LIVE_KEY, assigned)).toEqual(at(DAY));
    expect(await retainUntil(tx, `${LIVE_KEY}.thumb`, assigned)).toEqual(at(DAY));
  });

  describe("generated images and extracted frames are library files, not Project files", () => {
    const GENERATED_KEY = "execution/1/generated/image.png";
    const FRAME_KEY = "execution/1/thumbnail/frame.jpg";
    const GENERATED_PROBE_KEY = "execution/1/generated/probe.json";
    const FRAME_PROBE_KEY = "execution/1/thumbnail/probe.json";
    const outputs = {
      [GENERATED_KEY]: { role: "validated_asset", subjectKind: "generated_media" }, [GENERATED_PROBE_KEY]: { role: "probe", subjectKind: "generated_media" },
      [FRAME_KEY]: { role: "thumbnail", subjectKind: "thumbnail_frame" }, [FRAME_PROBE_KEY]: { role: "probe", subjectKind: "thumbnail_frame" },
    };
    const deleteObligation = { cleanupClass: "owner_object", origin: "asset_library_delete" } as const;

    test("a promoted generated image deleted while its Project is live: both obligations held for the grace, then released", async () => {
      // Generated, then an upload of the same bytes promoted the row, then the library file was deleted an hour ago.
      const tx = store({ visual: { [GENERATED_KEY]: deletedAgo(HOUR) }, artifacts: outputs });
      for (const obligation of [assigned, deleteObligation]) {
        expect(await retainUntil(tx, GENERATED_KEY, obligation)).toEqual(at(23 * HOUR));
        expect(await retainUntil(tx, GENERATED_KEY, obligation, at(23 * HOUR + 1000))).toBeNull();
      }
    });

    test("a deleted extracted frame goes at its deadline while its Project is live", async () => {
      const tx = store({ visual: { [FRAME_KEY]: deletedAgo(HOUR) }, artifacts: outputs });
      for (const obligation of [assigned, deleteObligation]) {
        expect(await retainUntil(tx, FRAME_KEY, obligation)).toEqual(at(23 * HOUR));
        expect(await retainUntil(tx, FRAME_KEY, obligation, at(23 * HOUR + 1000))).toBeNull();
      }
    });

    test("a deduplicated generated or extracted binary (the publication reused another row) is released once due", async () => {
      const tx = store({ visual: { [LIVE_KEY]: liveRow }, artifacts: outputs });
      expect(await retainUntil(tx, GENERATED_KEY, assigned)).toBeNull();
      expect(await retainUntil(tx, FRAME_KEY, assigned)).toBeNull();
      expect(await retainUntil(tx, LIVE_KEY, assigned)).toEqual(at(DAY));
    });

    test("a live library row that names the key keeps it held, with the daily check, whatever the Project", async () => {
      for (const project of [live, purging, null]) {
        const tx = store({ visual: { [GENERATED_KEY]: liveRow, [FRAME_KEY]: liveRow }, artifacts: outputs, project });
        expect(await retainUntil(tx, GENERATED_KEY, assigned)).toEqual(at(DAY));
        expect(await retainUntil(tx, FRAME_KEY, assigned)).toEqual(at(DAY));
      }
    });

    test("an unsettled generation holds its binary for reconciliation, with the daily check; settled, it does not", async () => {
      for (const generation of [{ usageStatus: "reserved", outcomeUnknown: false, status: "completed" }, { usageStatus: "finalized", outcomeUnknown: true, status: "failed" }, { usageStatus: "finalized", outcomeUnknown: false, status: "waiting" }]) {
        expect(await retainUntil(store({ artifacts: outputs, generation }), GENERATED_KEY, assigned)).toEqual(at(DAY));
      }
      expect(await retainUntil(store({ artifacts: outputs, generation: { usageStatus: "released", outcomeUnknown: false, status: "failed" } }), GENERATED_KEY, assigned)).toBeNull();
      expect(await retainUntil(store({ artifacts: outputs, generation: { usageStatus: "reserved", outcomeUnknown: false, status: "running" }, project: purging }), GENERATED_KEY, assigned)).toBeNull();
    });

    test("the jobs' probes keep their Project hold", async () => {
      const tx = store({ artifacts: outputs });
      expect(await retainUntil(tx, GENERATED_PROBE_KEY, assigned)).toEqual(at(30 * DAY));
      expect(await retainUntil(tx, FRAME_PROBE_KEY, assigned)).toEqual(at(30 * DAY));
      const gone = store({ artifacts: outputs, project: purging });
      expect(await retainUntil(gone, GENERATED_PROBE_KEY, assigned)).toBeNull();
      expect(await retainUntil(gone, FRAME_PROBE_KEY, assigned)).toBeNull();
    });

    test("an output still inside its grant or operation drain is held to the drain's end", async () => {
      const drain = at(HOUR);
      const tx = store({ artifacts: outputs }) as unknown as { executionArtifact: { findUnique: (args: { where: { storageKey: string } }) => Promise<Record<string, unknown> | null> } };
      const committed = tx.executionArtifact.findUnique;
      tx.executionArtifact.findUnique = async (args) => ({ ...(await committed(args)), attempt: { operationDeadlineAt: drain } });
      expect(await retainUntil(tx as never, GENERATED_KEY, assigned)).toEqual(new Date(drain.getTime() + 120_000));
      expect(await retainUntil(tx as never, FRAME_KEY, assigned)).toEqual(new Date(drain.getTime() + 120_000));
    });
  });

  test("an upload input obligation is released at its notBefore while the validation job row still exists", async () => {
    const tx = store({});
    expect(await retainUntil(tx, UPLOAD_INPUT_KEY, { origin: "asset_upload_input", cleanupClass: "upload_source" })).toBeNull();
  });
});

describe("a superseded render file is released after a 24-hour grace; every other render or preparation output stays held", () => {
  const CLIP = "88888888-8888-4888-8888-888888888888";
  const GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const PREP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const VARIANT_KEY = "execution/1/t/o/variant";
  const OUTCOME_KEY = "execution/1/t/o/outcome";
  const NEWER_KEY = "execution/1/t2/o/newer";
  const PREVIEW_KEY = "execution/1/p/o/preview.mp4";
  const PEAKS_KEY = "execution/1/p/o/preview.peaks.json";
  const MANIFEST_KEY = "execution/1/p/o/manifest";
  const withSource: ProjectRow = { ...live, sourceStorageKey: "projects/p/source.mp4" };
  const sourceRetired: ProjectRow = { ...live, sourceStorageKey: null };

  type Render = { clipId: string; exportVariantId: string | null; status: string; storageKey: string | null };
  interface World {
    /** `exportId` makes it an export's group; `exportDeleted` says a person deleted that export. */
    group?: { status?: string; run?: string; exportId?: string; exportDeleted?: boolean };
    project?: ProjectRow | null;
    /** Every ClipRender of the Clip. By default the ordinary row holds a newer file. */
    renders?: Render[];
    exportVariants?: string[];
    frozen?: string[];
    clipPreview?: string | null;
  }
  const artifacts: Record<string, { role: string; subjectKind: string; subjectId: string }> = {
    [VARIANT_KEY]: { role: "render_variant", subjectKind: "render_group", subjectId: GROUP },
    [OUTCOME_KEY]: { role: "render_outcome", subjectKind: "render_group", subjectId: GROUP },
    [PREVIEW_KEY]: { role: "clip_preview", subjectKind: "clip_preparation", subjectId: PREP },
    [PEAKS_KEY]: { role: "preview_peaks", subjectKind: "clip_preparation", subjectId: PREP },
    [MANIFEST_KEY]: { role: "layout_evidence", subjectKind: "clip_preparation", subjectId: PREP },
  };
  const ordinary = (status: string, storageKey: string | null): Render => ({ clipId: CLIP, exportVariantId: null, status, storageKey });

  /** Answers each lookup by the columns it filters on, so a hold that asks the wrong row or Clip gets nothing. */
  function world(over: World = {}) {
    const renders = over.renders ?? [ordinary("completed", NEWER_KEY)];
    const exportIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId: over.group?.exportId ?? null, editorRevision: 1, resolution: "1080p", watermark: false });
    const group = { id: GROUP, clipId: CLIP, exportIdentity, status: over.group?.status ?? "completed", workflowRun: { projectId: PROJECT, status: over.group?.run ?? "completed" } };
    const clip = { id: CLIP, projectId: PROJECT, previewStorageKey: over.clipPreview === undefined ? "execution/1/p2/o/newer.mp4" : over.clipPreview };
    const named = (keys: string[] | undefined, key: string, clipId: string) => (keys ?? []).includes(key) && clipId === CLIP ? { id: "row" } : null;
    return {
      visualAsset: { findUnique: async () => null }, audioAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null },
      executionArtifact: { findUnique: async ({ where }: { where: { storageKey: string } }) => {
        const found = artifacts[where.storageKey];
        return found ? { id: `artifact-${where.storageKey}`, storageKey: where.storageKey, role: found.role, attemptToken: where.storageKey, committedAt: past, grantExpiresAt: past, attempt: { operationDeadlineAt: past } } : null;
      } },
      executionAttempt: { findUniqueOrThrow: async ({ where }: { where: { attemptToken: string } }) => ({ dispatch: artifacts[where.attemptToken] }) },
      project: projectTable(over.project === undefined ? withSource : over.project),
      clip: {
        findFirst: async ({ where }: { where: { id: string; projectId: string } }) => (where.id === clip.id && where.projectId === clip.projectId ? clip : null),
        findUnique: async ({ where }: { where: { id: string } }) => (where.id === clip.id ? clip : null),
      },
      renderGroup: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === GROUP ? group : null) },
      clipPreparation: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === PREP ? { projectId: PROJECT, clipId: CLIP } : null) },
      clipRender: { findFirst: async ({ where }: { where: Partial<Render> }) =>
        renders.find((row) => Object.entries(where).every(([column, value]) => row[column as keyof Render] === value)) ? { id: "render" } : null },
      clipExportVariant: { findFirst: async ({ where }: { where: { storageKey: string; export: { clipId: string } } }) => named(over.exportVariants, where.storageKey, where.export.clipId) },
      frozenPublicationState: { findFirst: async ({ where }: { where: { storageKey: string; clipExport: { clipId: string } } }) => named(over.frozen, where.storageKey, where.clipExport.clipId) },
      clipExport: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === over.group?.exportId && !over.group.exportDeleted ? { id: where.id } : null) },
      clipDub: { findFirst: async () => null },
    } as never;
  }
  const PROJECT_HOLD = new Date(now.getTime() + 30 * DAY);
  const DAILY = new Date(now.getTime() + DAY);
  const GRACE = { until: new Date(now.getTime() + SUPERSEDED_RENDER_PARK_MS), code: "object_superseded" };
  /** A row parked `ago` before now with `failureCode`; a first look is a row never parked. */
  const parked = (ago: number, failureCode = "object_superseded") => ({ failureCode, updatedAt: new Date(now.getTime() - ago) });
  const retain = (over: World, objectKey: string, row: Partial<MediaCleanupObligation> = {}) => mediaCleanupObjectRetainUntil(world(over), intent({ objectKey, ...row }), now);

  test("the grace is 24 hours, and the park runs a minute past it", () => {
    expect(SUPERSEDED_RENDER_GRACE_MS).toBe(DAY);
    expect(SUPERSEDED_RENDER_PARK_MS).toBe(DAY + 60_000);
  });

  test("the Clip's current render, an export variant and a frozen publication each hold the file", async () => {
    expect(await retain({ renders: [ordinary("completed", VARIANT_KEY)] }, VARIANT_KEY)).toEqual(PROJECT_HOLD);
    expect(await retain({ renders: [ordinary("completed", NEWER_KEY), { ...ordinary("completed", VARIANT_KEY), exportVariantId: OTHER_ID }] }, VARIANT_KEY)).toEqual(PROJECT_HOLD);
    expect(await retain({ exportVariants: [VARIANT_KEY] }, VARIANT_KEY)).toEqual(PROJECT_HOLD);
    expect(await retain({ frozen: [VARIANT_KEY] }, VARIANT_KEY)).toEqual(PROJECT_HOLD);
    // A row of another Clip never counts: the lookups are scoped to this Clip.
    expect(await retain({ renders: [{ ...ordinary("completed", VARIANT_KEY), clipId: OTHER_ID }, ordinary("completed", NEWER_KEY)] }, VARIANT_KEY)).toEqual(GRACE);
  });

  test("an unsettled group or run holds with the daily check", async () => {
    for (const group of [{ status: "queued" }, { status: "running" }, { run: "running" }, { run: "waiting" }, { run: "queued" }]) {
      expect(await retain({ group }, VARIANT_KEY)).toEqual(DAILY);
      expect(await retain({ group }, VARIANT_KEY, parked(2 * DAY))).toEqual(DAILY);
    }
  });

  test("a superseded variant at its first look gets the grace, never a release", async () => {
    for (const status of ["completed", "partial", "failed", "superseded"]) expect(await retain({ group: { status } }, VARIANT_KEY)).toEqual(GRACE);
  });

  test("a second look at least 24 h after the superseded parking releases it", async () => {
    expect(await retain({}, VARIANT_KEY, parked(SUPERSEDED_RENDER_GRACE_MS))).toBeNull();
    expect(await retain({}, VARIANT_KEY, parked(SUPERSEDED_RENDER_PARK_MS))).toBeNull();
  });

  test("a second look with a recent updatedAt, or after another code, gets the grace again", async () => {
    expect(await retain({}, VARIANT_KEY, parked(SUPERSEDED_RENDER_GRACE_MS - 1))).toEqual(GRACE);
    expect(await retain({}, VARIANT_KEY, parked(HOUR))).toEqual(GRACE);
    for (const code of ["object_retained", "storage_delete_unconfirmed", "cleanup_hold_failed"]) expect(await retain({}, VARIANT_KEY, parked(30 * DAY, code))).toEqual(GRACE);
    expect(await retain({}, VARIANT_KEY, { failureCode: null, updatedAt: new Date(now.getTime() - 30 * DAY) })).toEqual(GRACE);
  });

  test("finding 1: source retired, the re-render failed with no file, the old variant is held at both looks", async () => {
    const after90Days: World = { project: sourceRetired, renders: [ordinary("failed", null)] };
    expect(await retain(after90Days, VARIANT_KEY)).toEqual(PROJECT_HOLD);
    expect(await retain(after90Days, VARIANT_KEY, parked(2 * DAY))).toEqual(PROJECT_HOLD);
    // Without a source nothing is released, even with no replacement row at all.
    expect(await retain({ project: sourceRetired, renders: [] }, VARIANT_KEY, parked(2 * DAY))).toEqual(PROJECT_HOLD);
  });

  test("a pending, rendering or failed ordinary render holds every older file of the Clip", async () => {
    for (const status of ["pending", "rendering", "failed"]) {
      expect(await retain({ renders: [ordinary(status, null)] }, VARIANT_KEY)).toEqual(DAILY);
      expect(await retain({ renders: [ordinary("completed", NEWER_KEY), ordinary(status, null)] }, VARIANT_KEY, parked(2 * DAY))).toEqual(DAILY);
    }
    // An export-bound row without a file is its own export, not a replacement of this Clip's file.
    expect(await retain({ renders: [{ ...ordinary("pending", null), exportVariantId: OTHER_ID }] }, VARIANT_KEY)).toEqual(GRACE);
  });

  test("after an edit removed the ordinary renders, with the source present: grace, then release", async () => {
    expect(await retain({ renders: [] }, VARIANT_KEY)).toEqual(GRACE);
    expect(await retain({ renders: [] }, VARIANT_KEY, parked(SUPERSEDED_RENDER_PARK_MS))).toBeNull();
  });

  test("a deleted export's file goes after the grace, whatever the Project and the Clip's own render have left", async () => {
    const left: World[] = [{}, { project: sourceRetired }, { renders: [ordinary("failed", null)] }, { project: sourceRetired, renders: [] }];
    for (const over of left) {
      const deleted: World = { ...over, group: { exportId: OTHER_ID, exportDeleted: true } };
      expect(await retain(deleted, VARIANT_KEY)).toEqual(GRACE);
      expect(await retain(deleted, VARIANT_KEY, parked(SUPERSEDED_RENDER_PARK_MS))).toBeNull();
    }
    // An export that still exists keeps the rules of every other render, and a file another row names stays.
    expect(await retain({ project: sourceRetired, group: { exportId: OTHER_ID } }, VARIANT_KEY, parked(2 * DAY))).toEqual(PROJECT_HOLD);
    expect(await retain({ group: { exportId: OTHER_ID, exportDeleted: true }, frozen: [VARIANT_KEY] }, VARIANT_KEY)).toEqual(PROJECT_HOLD);
    expect(await retain({ group: { exportId: OTHER_ID, exportDeleted: true, run: "running" } }, VARIANT_KEY)).toEqual(DAILY);
  });

  test("a purging or missing Project releases at once, with no grace", async () => {
    for (const project of [purging, null]) {
      expect(await retain({ project }, VARIANT_KEY)).toBeNull();
      expect(await retain({ project, renders: [ordinary("completed", VARIANT_KEY)], group: { status: "running" } }, VARIANT_KEY)).toBeNull();
      for (const key of [OUTCOME_KEY, PREVIEW_KEY, PEAKS_KEY, MANIFEST_KEY]) expect(await retain({ project }, key)).toBeNull();
    }
  });

  test("the editor's mutable_render obligation for the same key follows the same grace", async () => {
    const editor = { cleanupClass: "mutable_render", origin: "clip_editor_document_persistence", projectId: PROJECT, clipId: CLIP } as const;
    expect(await retain({ renders: [ordinary("completed", VARIANT_KEY)] }, VARIANT_KEY, editor)).toEqual(PROJECT_HOLD);
    expect(await retain({}, VARIANT_KEY, editor)).toEqual(GRACE);
    expect(await retain({}, VARIANT_KEY, { ...editor, ...parked(HOUR) })).toEqual(GRACE);
    expect(await retain({}, VARIANT_KEY, { ...editor, ...parked(SUPERSEDED_RENDER_PARK_MS) })).toBeNull();
    expect(await retain({ project: sourceRetired }, VARIANT_KEY, { ...editor, ...parked(2 * DAY) })).toEqual(PROJECT_HOLD);
  });

  test("a render outcome and a superseded preparation's proxy, peaks and evidence stay held for the Project's life", async () => {
    expect(await retain({}, OUTCOME_KEY)).toEqual(PROJECT_HOLD);
    expect(await retain({}, OUTCOME_KEY, parked(2 * DAY))).toEqual(PROJECT_HOLD);
    for (const key of [PREVIEW_KEY, PEAKS_KEY, MANIFEST_KEY]) {
      expect(await retain({ clipPreview: "execution/1/p2/o/newer.mp4" }, key, parked(2 * DAY))).toEqual(PROJECT_HOLD);
      expect(await retain({ project: sourceRetired, clipPreview: null }, key)).toEqual(PROJECT_HOLD);
    }
  });
});

describe("a dubbing run's files", () => {
  const PROJECT_HOLD = new Date(now.getTime() + 30 * DAY), GRACE = { until: new Date(now.getTime() + SUPERSEDED_RENDER_PARK_MS), code: "object_superseded" };
  const retain = (over: { dub?: boolean; run?: string; stage?: string; project?: ProjectRow | null }, row: Partial<MediaCleanupObligation> = {}) => mediaCleanupObjectRetainUntil(assignedTx("workflow_run", {
    workflowRun: { findUnique: async () => ({ projectId: PROJECT, stage: over.stage ?? "dubbing", status: over.run ?? "completed" }) },
    clipDub: { findUnique: async ({ where }: { where: { workflowRunId: string } }) => (over.dub && where.workflowRunId === OTHER_ID ? { id: "dub" } : null) },
  }, over.project === undefined ? live : over.project), intent(row), now);
  const parked = { failureCode: "object_superseded", updatedAt: new Date(now.getTime() - SUPERSEDED_RENDER_PARK_MS) };

  test("stay while the dub's row does, also a removed one that keeps its voice for other dubs", async () => {
    expect(await retain({ dub: true })).toEqual(PROJECT_HOLD);
    expect(await retain({ dub: true }, parked)).toEqual(PROJECT_HOLD);
  });

  test("go after the grace once the dub is deleted, and never while its run is live", async () => {
    for (const run of ["completed", "failed", "cancelled"]) {
      expect(await retain({ run })).toEqual(GRACE);
      expect(await retain({ run }, parked)).toBeNull();
    }
    expect(await retain({ run: "running" }, parked)).toEqual(new Date(now.getTime() + DAY));
  });

  test("other runs keep their Project hold, and a purge releases at once", async () => {
    expect(await retain({ stage: "transcription" }, parked)).toEqual(PROJECT_HOLD);
    expect(await retain({ dub: true, project: purging })).toBeNull();
  });
});

describe("an assigned key whose ownership evidence is gone", () => {
  type Sibling = { objectKey: string; completedAt: Date | null; failureCode: string | null };
  /** No library row and no artifact; `siblings` are the other obligations, and `findFirst` honors its `where`. */
  function evidenceGone(siblings: Sibling[]) {
    type Where = { objectKey: string; completedAt?: { not: null }; failureCode?: string | null };
    const matches = (row: Sibling, where: Where) => row.objectKey === where.objectKey
      && (where.completedAt ? row.completedAt !== null : true)
      && ("failureCode" in where ? row.failureCode === where.failureCode : true);
    return {
      visualAsset: { findUnique: async () => null },
      audioAsset: { findUnique: async () => null },
      brandFont: { findUnique: async () => null },
      executionArtifact: { findUnique: async () => null },
      mediaCleanupObligation: { findFirst: async ({ where }: { where: Where }) => siblings.some(row => matches(row, where)) ? { id: "sibling" } : null },
    } as never;
  }
  const look = (siblings: Sibling[]) => mediaCleanupObjectRetainUntil(evidenceGone(siblings), intent({ origin: "project_retention" }), now);

  test("is released once another obligation's delete of the same key was acknowledged", async () => {
    // Ledger retention dropped the artifact 30 days after that delete, racing a purge that admitted this row.
    expect(await look([{ objectKey: KEY, completedAt: new Date(now.getTime() - 31 * DAY), failureCode: null }])).toBeNull();
  });

  test("stays invalid when nothing says the bytes were deleted", async () => {
    await expect(look([])).rejects.toThrow("cleanup_intent_invalid");
    // An open obligation for the key, or this row itself, is not a delete.
    await expect(look([{ objectKey: KEY, completedAt: null, failureCode: null }])).rejects.toThrow("cleanup_intent_invalid");
    // A clip duplication's adoption completes its row but keeps the object.
    await expect(look([{ objectKey: KEY, completedAt: past, failureCode: "duplicate_media_adopted" }])).rejects.toThrow("cleanup_intent_invalid");
    // Another key's acknowledged delete says nothing about this one.
    await expect(look([{ objectKey: `${KEY}.other`, completedAt: past, failureCode: null }])).rejects.toThrow("cleanup_intent_invalid");
  });
});
