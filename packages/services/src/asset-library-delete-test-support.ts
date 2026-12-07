import type { BrandActorScope } from "./brand-ownership";
import { AssetLibraryDeleteService } from "./asset-library-delete";
import type { MediaCleanupObligationInput } from "./media-cleanup-contract";

/**
 * An in-memory Workspace for the library delete. Its `$queryRaw` reads the statement text it is given: it applies
 * a predicate (purge not started, export-bound, a status list) only when the SQL states it, and evaluates the
 * jsonpaths the SQL names against the stored documents (lax: missing keys add nothing). So a test proves which
 * paths and predicates the statements carry, and in what order they run; it proves nothing about Postgres.
 */

export const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
export const OTHER_WORKSPACE = "4b8d2f3e-5c6a-4d7e-9f0a-1b2c3d4e5f6a";
export const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

export const scope: BrandActorScope = {
  actorUserId: OWNER,
  workspaceId: WORKSPACE,
  workspaceOwnerUserId: OWNER,
  role: "owner",
  status: "active",
  pricingTier: "business",
  isPersonalWorkspace: false,
};

export interface FakeVisual {
  id: string;
  workspaceId: string;
  /** Set on a personal Workspace's rows, whose owner is the person. */
  userId: string | null;
  kind: "image" | "video";
  provenance: "uploaded" | "generated" | "extracted_frame";
  storageKey: string;
  thumbnailStorageKey: string | null;
  fingerprint: string;
  width: number;
  height: number;
  durationSec: number | null;
  sizeBytes: number;
  deletedAt: Date | null;
}

export interface FakeAudio {
  id: string;
  workspaceId: string;
  userId: string | null;
  storageKey: string;
  fingerprint: string;
  durationSec: number;
  sizeBytes: number;
  deletedAt: Date | null;
}

export interface FakeClip {
  id: string;
  projectId: string;
  title: string | null;
  updatedAt: Date;
  sceneBlocks: unknown;
  studioEdits: unknown;
  editorOriginal?: unknown;
}

export interface FakeRender {
  clipId: string;
  exportVariantId: string | null;
  status: "pending" | "rendering" | "completed" | "failed";
  createdAt: Date;
  clipSnapshot: { sceneBlocks?: unknown; studioEdits?: unknown } | null;
}

export interface FakeWorld {
  visual: FakeVisual[];
  audio: FakeAudio[];
  projects: Array<{ id: string; workspaceId: string; purgeStartedAt: Date | null }>;
  clips: FakeClip[];
  renders: FakeRender[];
  profiles: Array<{ id: string; workspaceId: string; userId?: string | null; name: string; deletedAt: Date | null; editedAt: Date }>;
  sceneTemplates: Array<{ id: string; profileId: string; name: string; sourceAssetId: string | null; deletedAt: Date | null }>;
  assetMemberships: Array<{ id: string; profileId: string; assetId: string }>;
  audioMemberships: Array<{ id: string; profileId: string; audioId: string }>;
}

export function emptyWorld(): FakeWorld {
  return { visual: [], audio: [], projects: [], clips: [], renders: [], profiles: [], sceneTemplates: [], assetMemberships: [], audioMemberships: [] };
}

export function visualRow(id: string, overrides: Partial<FakeVisual> = {}): FakeVisual {
  return {
    id, workspaceId: WORKSPACE, userId: null, kind: "image", provenance: "uploaded", storageKey: `workspaces/${WORKSPACE}/visual-assets/${id}.png`,
    thumbnailStorageKey: `workspaces/${WORKSPACE}/visual-assets/${id}.thumb.webp`, fingerprint: "a".repeat(64), width: 1080, height: 1920,
    durationSec: null, sizeBytes: 1000, deletedAt: null, ...overrides,
  };
}

export function audioRow(id: string, overrides: Partial<FakeAudio> = {}): FakeAudio {
  return {
    id, workspaceId: WORKSPACE, userId: OWNER, storageKey: `workspaces/${WORKSPACE}/audio-assets/${id}.mp3`, fingerprint: "b".repeat(64),
    durationSec: 30, sizeBytes: 500, deletedAt: null, ...overrides,
  };
}

/** One recorded call: a raw statement (with its text) or a model method. */
export interface Call {
  label: string;
  sql?: string;
}

/** Lax jsonpath over `$`, `[*]`, `.*` and `.key`: what Postgres' default mode returns for the paths the scan uses. */
export function evaluatePath(root: unknown, path: string): unknown[] {
  let current: unknown[] = root === undefined || root === null ? [] : [root];
  for (const step of path.slice(1).match(/\[\*\]|\.\*|\.[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
    const next: unknown[] = [];
    for (const value of current) {
      if (step === "[*]") {
        if (Array.isArray(value)) next.push(...value);
        else next.push(value);
        continue;
      }
      for (const item of Array.isArray(value) ? value : [value]) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        if (step === ".*") next.push(...Object.values(item));
        else if (step.slice(1) in item) next.push((item as Record<string, unknown>)[step.slice(1)]);
      }
    }
    current = next;
  }
  return current;
}

/** The library ids a document names, per the jsonpaths in the statement, read from the right column. */
function namedIds(sql: string, columns: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const match of sql.matchAll(/jsonb_path_query\(([^,]+?), '([^']+)'\)/g)) {
    const column = match[1]!.trim();
    if (!(column in columns)) throw new Error(`fake: unknown document column ${column}`);
    for (const value of evaluatePath(columns[column], match[2]!)) {
      if (typeof value === "string") ids.push(value.toLowerCase());
    }
  }
  return ids;
}

function statementOf(query: unknown, values: unknown[]): { sql: string; values: unknown[] } {
  if (query && typeof query === "object" && "values" in query && "sql" in query && !Array.isArray(query)) {
    return { sql: String((query as { sql: string }).sql), values: [...(query as { values: unknown[] }).values] };
  }
  return { sql: (query as readonly string[]).join("?"), values };
}

function idsParam(values: unknown[]): string[] {
  const ids = values.find((value) => Array.isArray(value));
  if (!ids) throw new Error("fake: statement has no id list");
  return ids as string[];
}

export function fakeDatabase(world: FakeWorld, options: { now?: Date } = {}) {
  const calls: Call[] = [];
  const transactions: Array<{ options: unknown }> = [];
  const obligations: MediaCleanupObligationInput[] = [];
  const updates: Array<{ table: string; data: Record<string, unknown> }> = [];
  const log = (label: string, sql?: string) => calls.push(sql === undefined ? { label } : { label, sql });
  /** The brand owner predicate the statement states: a team Workspace's rows by `workspaceId`, a personal one's by `userId`. */
  const ownedBy = (sql: string, alias: string, row: { workspaceId: string; userId?: string | null }, owner: string) =>
    sql.includes(`${alias}."userId" = `) ? row.userId === owner : row.workspaceId === owner;
  const liveProfile = (sql: string, profileId: string, owner: string) =>
    world.profiles.some((profile) => profile.id === profileId && profile.deletedAt === null && ownedBy(sql, "b", profile, owner));

  const $queryRaw = async (query: unknown, ...rest: unknown[]): Promise<unknown[]> => {
    const { sql, values } = statementOf(query, rest);
    if (sql.includes("pg_advisory_xact_lock")) {
      const key = String(values[0]);
      const shared = sql.includes("pg_advisory_xact_lock_shared");
      log(key.startsWith("asset-library-refs:") ? (shared ? "library lock shared" : "library lock") : key.startsWith("brand-profiles:") ? "owner lock" : `lock ${key}`, sql);
      return [{ locked: false }];
    }
    if (sql.includes('"usedBytes"')) {
      log("storage usage", sql);
      const used = world.visual.filter((row) => row.workspaceId === WORKSPACE && row.provenance === "uploaded" && row.deletedAt === null)
        .reduce((sum, row) => sum + row.sizeBytes, 0)
        + world.audio.filter((row) => row.workspaceId === WORKSPACE && row.userId !== null && row.deletedAt === null)
          .reduce((sum, row) => sum + row.sizeBytes, 0);
      return [{ usedBytes: BigInt(used), reservedBytes: 0n }];
    }
    if (sql.includes('FROM "VisualAsset"') && sql.includes("FOR UPDATE")) {
      log("lock rows", sql);
      const ids = idsParam(values);
      const provenances = values.filter((value) => Array.isArray(value))[1] as string[];
      const owner = values.find((value) => typeof value === "string") as string;
      return world.visual
        .filter((row) => ids.includes(row.id) && ownedBy(sql, "v", row, owner) && row.deletedAt === null && provenances.includes(row.provenance))
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((row) => ({ id: row.id, kind: row.kind, storageKey: row.storageKey, thumbnailStorageKey: row.thumbnailStorageKey }));
    }
    if (sql.includes('FROM "AudioAsset"') && sql.includes("FOR UPDATE")) {
      log("lock rows", sql);
      const ids = idsParam(values);
      const workspaceId = values.find((value) => typeof value === "string") as string;
      return world.audio
        .filter((row) => ids.includes(row.id) && row.workspaceId === workspaceId && row.userId !== null && row.deletedAt === null)
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((row) => ({ id: row.id, kind: null, storageKey: row.storageKey, thumbnailStorageKey: null }));
    }
    if (sql.includes('"ClipRender"')) {
      log("scan exports", sql);
      const ids = idsParam(values);
      const workspaceId = values.find((value) => typeof value === "string") as string;
      const statuses = /r\."status" IN \(([^)]*)\)/.exec(sql)?.[1]?.split(",").map((status) => status.trim().replace(/'/g, "")) ?? null;
      const exporting = world.renders.some((render) => {
        const clip = world.clips.find((row) => row.id === render.clipId);
        const project = world.projects.find((row) => row.id === clip?.projectId);
        if (!clip || project?.workspaceId !== workspaceId) return false;
        if (sql.includes('r."exportVariantId" IS NOT NULL') && render.exportVariantId === null) return false;
        if (statuses && !statuses.includes(render.status)) return false;
        const named = namedIds(sql, {
          "r.\"clipSnapshot\"->'sceneBlocks'": render.clipSnapshot?.sceneBlocks,
          "r.\"clipSnapshot\"->'studioEdits'": render.clipSnapshot?.studioEdits,
        });
        return named.some((id) => ids.includes(id));
      });
      return [{ exporting }];
    }
    if (sql.includes('FROM "Clip" c')) {
      log("scan clips", sql);
      const ids = idsParam(values);
      const workspaceId = values.find((value) => typeof value === "string") as string;
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? Number.POSITIVE_INFINITY);
      const matched = world.clips.filter((clip) => {
        const project = world.projects.find((row) => row.id === clip.projectId);
        if (project?.workspaceId !== workspaceId) return false;
        if (sql.includes('p."purgeStartedAt" IS NULL') && project.purgeStartedAt !== null) return false;
        const named = namedIds(sql, { 'c."sceneBlocks"': clip.sceneBlocks, 'c."studioEdits"': clip.studioEdits });
        return named.some((id) => ids.includes(id));
      }).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id));
      return matched.slice(0, limit).map((clip) => ({ clipId: clip.id, projectId: clip.projectId, title: clip.title, total: matched.length }));
    }
    if (sql.includes('"SceneTemplate"')) {
      log("scan templates", sql);
      const ids = idsParam(values);
      const owner = values.find((value) => typeof value === "string") as string;
      return world.sceneTemplates
        .filter((template) => template.sourceAssetId !== null && ids.includes(template.sourceAssetId) && template.deletedAt === null && liveProfile(sql, template.profileId, owner))
        .map((template) => ({ id: template.id, name: template.name, brandKitId: template.profileId }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    }
    if (sql.includes('"BrandProfileAsset"') || sql.includes('"BrandProfileAudio"')) {
      log("scan kits", sql);
      const ids = idsParam(values);
      const owner = values.find((value) => typeof value === "string") as string;
      const profileIds = sql.includes('"BrandProfileAsset"')
        ? world.assetMemberships.filter((membership) => ids.includes(membership.assetId)).map((membership) => membership.profileId)
        : world.audioMemberships.filter((membership) => ids.includes(membership.audioId)).map((membership) => membership.profileId);
      const kits = world.profiles
        .filter((profile) => profileIds.includes(profile.id) && liveProfile(sql, profile.id, owner))
        .map((profile) => ({ id: profile.id, name: profile.name }));
      return kits.filter((kit, index) => kits.findIndex((other) => other.id === kit.id) === index).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    }
    throw new Error(`fake: unexpected statement ${sql}`);
  };

  const tx = {
    $queryRaw,
    visualAsset: {
      findFirst: async ({ where }: { where: { id: string; workspaceId?: string; userId?: string; deletedAt?: null } }) => {
        log("read replacement");
        const row = world.visual.find((candidate) => candidate.id === where.id && candidate.deletedAt === null
          && (where.userId ? candidate.userId === where.userId : candidate.workspaceId === where.workspaceId));
        return row ? { id: row.id, kind: row.kind, provenance: row.provenance } : null;
      },
      findMany: async ({ where }: { where: { workspaceId: string; deletedAt: null } }) =>
        world.visual.filter((row) => row.workspaceId === where.workspaceId && row.deletedAt === null),
      updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Record<string, unknown> }) => {
        log("mark deleted");
        updates.push({ table: "VisualAsset", data });
        let count = 0;
        for (const row of world.visual) if (where.id.in.includes(row.id)) { Object.assign(row, data); count += 1; }
        return { count };
      },
    },
    audioAsset: {
      updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Record<string, unknown> }) => {
        log("mark deleted");
        updates.push({ table: "AudioAsset", data });
        let count = 0;
        for (const row of world.audio) if (where.id.in.includes(row.id)) { Object.assign(row, data); count += 1; }
        return { count };
      },
    },
    brandProfileAsset: {
      deleteMany: async ({ where }: { where: { assetId: { in: string[] } } }) => {
        log("remove memberships");
        const before = world.assetMemberships.length;
        world.assetMemberships = world.assetMemberships.filter((membership) => !where.assetId.in.includes(membership.assetId));
        return { count: before - world.assetMemberships.length };
      },
      findMany: async ({ where }: { where: { assetId: { in: string[] } } }) => {
        log("read memberships");
        return world.assetMemberships
          .filter((membership) => where.assetId.in.includes(membership.assetId))
          .map((membership) => ({ ...membership, profile: { deletedAt: world.profiles.find((profile) => profile.id === membership.profileId)?.deletedAt ?? null } }));
      },
      findUnique: async ({ where }: { where: { profileId_assetId: { profileId: string; assetId: string } } }) =>
        world.assetMemberships.find((membership) => membership.profileId === where.profileId_assetId.profileId && membership.assetId === where.profileId_assetId.assetId) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: { assetId: string } }) => {
        log("move membership");
        const membership = world.assetMemberships.find((row) => row.id === where.id)!;
        membership.assetId = data.assetId;
        return membership;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        log("drop duplicate membership");
        world.assetMemberships = world.assetMemberships.filter((row) => row.id !== where.id);
        return {};
      },
    },
    brandProfileAudio: {
      deleteMany: async ({ where }: { where: { audioId: { in: string[] } } }) => {
        log("remove memberships");
        const before = world.audioMemberships.length;
        world.audioMemberships = world.audioMemberships.filter((membership) => !where.audioId.in.includes(membership.audioId));
        return { count: before - world.audioMemberships.length };
      },
    },
    // Only the replacement path reaches kits: the eligibility read and the one editedAt write.
    brandProfile: {
      findMany: async () => {
        log("read kits");
        return world.profiles.filter((profile) => profile.deletedAt === null).map(({ id, editedAt }) => ({ id, editedAt }));
      },
      updateMany: async () => {
        log("mark edited");
        return { count: 1 };
      },
    },
    workspace: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    user: { findUnique: async () => ({ defaultBrandProfileId: null }) },
  };

  const prisma = {
    ...tx,
    $transaction: async (run: (client: typeof tx) => Promise<unknown>, transactionOptions?: unknown) => {
      transactions.push({ options: transactionOptions });
      log("BEGIN");
      // All-or-nothing, as Postgres would: a refusal leaves the world as it was.
      const snapshot = structuredClone(world);
      const admittedBefore = obligations.length;
      try {
        const result = await run(tx);
        log("COMMIT");
        return result;
      } catch (error) {
        Object.assign(world, snapshot);
        obligations.length = admittedBefore;
        log("ROLLBACK");
        throw error;
      }
    },
  };

  const service = new AssetLibraryDeleteService({
    prisma: () => prisma as never,
    admitCleanup: async (_tx, admitted) => {
      log("admit cleanup");
      obligations.push(...admitted);
    },
    now: () => options.now ?? new Date("2026-12-07T12:00:00.000Z"),
  });

  /** Labels of the calls since the last reset, for order assertions. */
  const labels = () => calls.map((call) => call.label);
  return { world, service, prisma, tx, calls, labels, transactions, obligations, updates, reset: () => { calls.length = 0; } };
}
