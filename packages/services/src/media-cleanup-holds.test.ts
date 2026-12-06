import { describe, expect, test } from "bun:test";
import type { ExecutionArtifact, MediaCleanupObligation } from "@prisma/client";
import { executionInputRetainUntil } from "./execution-input-retention";
import { selectionExecutionObjectRetainUntil } from "./execution-object-cleanup";
import { holdRevisitAt, mediaCleanupObjectRetainUntil } from "./media-cleanup-holds";
import { PROJECT_HELD_REVISIT_MS } from "./media-cleanup-contract";
import { publicationObjectIsHeld } from "./publication-cleanup";

const DAY = 86_400_000;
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
function assignedTx(subjectKind: string, extra: Record<string, unknown> = {}, project: ProjectRow | null = live) {
  const artifact = { id: "artifact-1", storageKey: KEY, role: "other", attemptToken: "token", committedAt: past, grantExpiresAt: past, attempt: { operationDeadlineAt: past } } as unknown as ExecutionArtifact;
  return {
    visualAsset: { findUnique: async () => null },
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

  test("validation, probe and library holds keep the one-day check", async () => {
    const validation = assignedTx("native_validation", { nativeValidationJob: { findUnique: async () => ({ workspaceId: OTHER_ID }) }, workspace: { findUnique: async () => ({ status: "active" }) } });
    expect(await mediaCleanupObjectRetainUntil(validation, intent(), now)).toEqual(new Date(now.getTime() + DAY));
    const library = assignedTx("ingest_job", { visualAsset: { findUnique: async () => ({ deletedAt: null }) } });
    expect(await mediaCleanupObjectRetainUntil(library, intent(), now)).toEqual(new Date(now.getTime() + DAY));
  });

  test("an unfinished generation job keeps the one-day check; a Clip's file parks for 30 days", async () => {
    const generating = {
      visualAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null }, executionArtifact: { findUnique: async () => null },
      executionAttempt: { findFirst: async () => ({ dispatch: { subjectId: OTHER_ID } }) },
      generatedMediaJob: { findUnique: async () => ({ usageStatus: "reserved", outcomeUnknown: false, status: "completed" }) },
    } as never;
    expect(await mediaCleanupObjectRetainUntil(generating, intent({ cleanupClass: "generated_asset", objectKey: "private/gen.png" }), now)).toEqual(new Date(now.getTime() + DAY));
    const clipFile = {
      visualAsset: { findUnique: async () => null }, brandFont: { findUnique: async () => null }, executionArtifact: { findUnique: async () => null },
      project: projectTable(live), clip: { findUnique: async () => ({ previewStorageKey: KEY }) },
    } as never;
    expect(await mediaCleanupObjectRetainUntil(clipFile, intent({ cleanupClass: "preview_proxy", projectId: PROJECT, clipId: OTHER_ID }), now)).toEqual(new Date(now.getTime() + 30 * DAY));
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
