#!/usr/bin/env bun
/**
 * One-time cutover for existing user audio (Asset Library ticket 08).
 *
 *   bun run scripts/asset-library-cutover.ts            dry run: reads every object, writes nothing
 *   bun run scripts/asset-library-cutover.ts --apply    fill the rows, then validate the database constraint
 *
 * Every live user AudioAsset row must carry sizeBytes, fingerprint (SHA-256, lowercase hex) and contentType. Rows
 * missing one are filled from the stored object. A row whose object is gone is soft-deleted and leaves its Brand Kits.
 * The script is finished only when `ALTER TABLE "AudioAsset" VALIDATE CONSTRAINT "AudioAsset_user_metadata_check"`
 * succeeds: the database checks every row, so the script cannot report done while one is incomplete.
 *
 * Reads the API's own env (`apps/api/.dev.vars`): DATABASE_URL and the R2_* settings. It does not touch upload
 * sessions, validation inputs or validation jobs. Output is counts only: never a key, URL, title or user id.
 * Never run by a check; ticket 25 runs it once, by hand.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { lockLibraryForDelete } from "../packages/services/src/library-reference-guard";
import { readEnvFile, requireKeys, resolveFrom } from "./audio-library/env";
import { describeError, flag, log } from "./audio-library/util";

const CONSTRAINT_SQL = 'ALTER TABLE "AudioAsset" VALIDATE CONSTRAINT "AudioAsset_user_metadata_check"';
const PROBE_CONCURRENCY = 4;
const HEAD_TIMEOUT_MS = 60_000;
const STREAM_TIMEOUT_MS = 10 * 60_000;

export interface AudioRow {
  id: string;
  storageKey: string;
  sizeBytes: bigint | null;
  fingerprint: string | null;
  contentType: string | null;
}

/** What one object turned out to be. `failed` is anything that is not a clean answer: a read error, an empty object,
 * a size that changed while it streamed, a content type the library does not accept. */
export type ObjectProbe =
  | { state: "missing" }
  | { state: "present"; sizeBytes: number; contentType: string; sha256: string }
  | { state: "failed" };

export type AudioAction =
  | { kind: "fill"; id: string; sizeBytes: number; contentType: string; fingerprint: string }
  | { kind: "soft_delete"; id: string }
  | { kind: "failure"; id: string };

/** Rows and probe results in, actions out. A row that already has all three values needs nothing. A row with no probe
 * result is a failure, never a guess. Two rows with the same bytes get the same fingerprint and both stay: audio
 * fingerprints have no unique index. */
export function planAudioCutover(rows: readonly AudioRow[], probes: ReadonlyMap<string, ObjectProbe>): AudioAction[] {
  const actions: AudioAction[] = [];
  for (const row of rows) {
    if (row.sizeBytes !== null && row.fingerprint !== null && row.contentType !== null) continue;
    const probe = probes.get(row.id);
    if (!probe || probe.state === "failed") actions.push({ kind: "failure", id: row.id });
    else if (probe.state === "missing") actions.push({ kind: "soft_delete", id: row.id });
    else actions.push({ kind: "fill", id: row.id, sizeBytes: probe.sizeBytes, contentType: probe.contentType, fingerprint: probe.sha256 });
  }
  return actions;
}

export interface CutoverStore {
  /** Live user rows with a null size, fingerprint or content type. */
  listIncomplete(): Promise<AudioRow[]>;
  fill(action: Extract<AudioAction, { kind: "fill" }>): Promise<void>;
  /** Soft-deletes the row and removes its Brand Kit memberships, together. */
  softDelete(id: string): Promise<void>;
  /** Throws unless the database accepts the constraint for every row. */
  validateConstraint(): Promise<void>;
}

export interface CutoverStorage {
  probe(storageKey: string): Promise<ObjectProbe>;
}

export interface CutoverSummary {
  checked: number;
  filled: number;
  softDeleted: number;
  failures: number;
  /** "not run" in a dry run. */
  constraintValidated: boolean | "not run";
}

/** One run. A failing row is counted and the run goes on; the constraint then refuses and the exit code is non-zero. */
export async function runAudioCutover(store: CutoverStore, storage: CutoverStorage, options: { apply: boolean; concurrency?: number }): Promise<CutoverSummary> {
  const rows = await store.listIncomplete();
  const probes = new Map<string, ObjectProbe>();
  const queue = [...rows];
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? PROBE_CONCURRENCY) }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      probes.set(row.id, await storage.probe(row.storageKey).catch((): ObjectProbe => ({ state: "failed" })));
    }
  }));
  const summary: CutoverSummary = { checked: rows.length, filled: 0, softDeleted: 0, failures: 0, constraintValidated: "not run" };
  for (const action of planAudioCutover(rows, probes)) {
    if (action.kind === "failure") { summary.failures++; continue; }
    if (!options.apply) { if (action.kind === "fill") summary.filled++; else summary.softDeleted++; continue; }
    try {
      if (action.kind === "fill") await store.fill(action); else await store.softDelete(action.id);
      if (action.kind === "fill") summary.filled++; else summary.softDeleted++;
    } catch {
      summary.failures++;
    }
  }
  if (options.apply) summary.constraintValidated = await store.validateConstraint().then(() => true, () => false);
  return summary;
}

/** Done means: a dry run found nothing it could not read, or an apply run got the database to validate. */
export const cutoverSucceeded = (summary: CutoverSummary, apply: boolean) => apply ? summary.constraintValidated === true : summary.failures === 0;

interface PrismaLike {
  audioAsset: {
    findMany(args: { where: Record<string, unknown>; select: Record<string, true> }): Promise<AudioRow[]>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<unknown>;
  };
  brandProfileAudio: { deleteMany(args: { where: Record<string, unknown> }): Promise<unknown> };
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $transaction<T>(work: (tx: PrismaLike) => Promise<T>): Promise<T>;
  $executeRawUnsafe(sql: string): Promise<unknown>;
  $disconnect(): Promise<void>;
}

function prismaStore(prisma: PrismaLike): CutoverStore {
  const live = { userId: { not: null }, deletedAt: null };
  return {
    listIncomplete: () => prisma.audioAsset.findMany({
      where: { ...live, OR: [{ sizeBytes: null }, { fingerprint: null }, { contentType: null }] },
      select: { id: true, storageKey: true, sizeBytes: true, fingerprint: true, contentType: true },
    }),
    async fill({ id, sizeBytes, contentType, fingerprint }) {
      await prisma.audioAsset.updateMany({ where: { id, ...live }, data: { sizeBytes: BigInt(sizeBytes), contentType, fingerprint } });
    },
    // Same fence as the library delete (ticket 11): the Workspace's library lock exclusive, FIRST in the
    // transaction, so no kit attachment or document save can pass its shared guard and write a reference to this
    // row while it is being deleted. A row's Workspace never changes, so it is read before the lock.
    async softDelete(id) {
      const [owner] = await prisma.$queryRaw<Array<{ workspaceId: string | null }>>`SELECT "workspaceId"::text AS "workspaceId" FROM "AudioAsset" WHERE id = ${id}::uuid`;
      if (!owner?.workspaceId) throw new Error(`audio ${id} has no Workspace`);
      const workspaceId = owner.workspaceId;
      await prisma.$transaction(async (tx) => {
        // The script types Prisma structurally; at run time `tx` is the real interactive transaction client.
        await lockLibraryForDelete(tx as unknown as Parameters<typeof lockLibraryForDelete>[0], workspaceId);
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM "AudioAsset" WHERE id = ${id}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL FOR UPDATE`;
        if (!row) return;
        await tx.brandProfileAudio.deleteMany({ where: { audioId: id } });
        await tx.audioAsset.updateMany({ where: { id, ...live }, data: { deletedAt: new Date() } });
      });
    },
    async validateConstraint() {
      await prisma.$executeRawUnsafe(CONSTRAINT_SQL);
    },
  };
}

interface S3Like { send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown> }
interface S3Commands {
  HeadObjectCommand: new (input: { Bucket: string; Key: string }) => unknown;
  GetObjectCommand: new (input: { Bucket: string; Key: string }) => unknown;
}

const isMissingObject = (error: unknown) => {
  const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return failure?.name === "NotFound" || failure?.name === "NoSuchKey" || failure?.$metadata?.httpStatusCode === 404;
};

function r2Storage(client: S3Like, commands: S3Commands, bucket: string, acceptsContentType: (type: string) => boolean): CutoverStorage {
  return {
    async probe(key) {
      try {
        const head = await client.send(new commands.HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(HEAD_TIMEOUT_MS) }) as { ContentLength?: number; ContentType?: string };
        const type = head.ContentType?.split(";")[0]?.trim().toLowerCase();
        if (!type || !acceptsContentType(type) || !head.ContentLength || head.ContentLength <= 0) return { state: "failed" };
        const object = await client.send(new commands.GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(STREAM_TIMEOUT_MS) }) as { Body?: AsyncIterable<Uint8Array> };
        if (!object.Body) return { state: "failed" };
        const hash = createHash("sha256");
        let bytes = 0;
        for await (const chunk of object.Body) { hash.update(chunk); bytes += chunk.byteLength; }
        return bytes === head.ContentLength ? { state: "present", sizeBytes: bytes, contentType: type, sha256: hash.digest("hex") } : { state: "failed" };
      } catch (error) {
        return isMissingObject(error) ? { state: "missing" } : { state: "failed" };
      }
    },
  };
}

async function main() {
  const apply = flag("--apply");
  const env = readEnvFile("apps/api/.dev.vars");
  requireKeys(env, ["DATABASE_URL", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"], "apps/api/.dev.vars");
  const databaseUrl = env.DATABASE_URL as string;
  const repo = join(import.meta.dirname, "..");
  const { PrismaClient } = (await import(resolveFrom("@prisma/client", "packages/db/src"))) as { PrismaClient: new (options: { adapter: unknown; log: string[] }) => PrismaLike };
  const { PrismaPg } = (await import(resolveFrom("@prisma/adapter-pg", "packages/db/src"))) as { PrismaPg: new (options: { connectionString: string }) => unknown };
  const commands = (await import(resolveFrom("@aws-sdk/client-s3", "packages/services/src"))) as S3Commands;
  const { createR2Client } = (await import(join(repo, "packages/services/src/r2-client.ts"))) as { createR2Client(credentials: { accountId: string; accessKeyId: string; secretAccessKey: string }): S3Like };
  const { audioUploadContentTypeSchema } = (await import(join(repo, "packages/validators/src/audio-asset.ts"))) as { audioUploadContentTypeSchema: { safeParse(value: unknown): { success: boolean } } };
  const client = createR2Client({ accountId: env.R2_ACCOUNT_ID as string, accessKeyId: env.R2_ACCESS_KEY_ID as string, secretAccessKey: env.R2_SECRET_ACCESS_KEY as string });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }), log: ["error"] });
  try {
    const storage = r2Storage(client, commands, env.R2_BUCKET as string, (type) => audioUploadContentTypeSchema.safeParse(type).success);
    const summary = await runAudioCutover(prismaStore(prisma), storage, { apply });
    log(apply ? "asset_library_cutover_applied" : "asset_library_cutover_dry_run", { ...summary });
    process.exitCode = cutoverSucceeded(summary, apply) ? 0 : 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    // A failed connect can echo the connection string, so nothing but Prisma's code and a redacted message is printed.
    console.error(describeError(error, [readEnvSecret()]));
    process.exit(1);
  });
}

function readEnvSecret(): string | undefined {
  try { return readEnvFile("apps/api/.dev.vars").DATABASE_URL; } catch { return undefined; }
}
