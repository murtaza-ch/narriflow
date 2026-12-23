import type {
	IngestStatus as PrismaIngestStatus,
	Prisma,
} from "@prisma/client";
import { clipSourceEdgeSec, type FrameRate, renderFrameRate, sourceIsWide, sourceProbeSchema, sourceSupports4k } from "@narriflow/validators";
import type { RetentionPolicyKey } from "./project-retention.service";

export interface ProjectSnapshot {
	id: string;
	workspaceId: string;
	createdByUserId: string | null;
	folderId?: string | null;
	title: string;
	sourceMediaUrl: string;
	sourceType: "upload" | "youtube" | "rss" | "link" | "zoom";
	sourceProvider: string | null;
	sourceInput: string | null;
	sourceStorageKey: string | null;
	sourceMimeType: string | null;
	sourceSizeBytes: number | null;
	sourceDurationSeconds: number | null;
	/** Where a clip window may end: the probed duration, exact, when known; else the rounded one. */
	sourceEdgeSec: number | null;
	/** The rate renders of the source are delivered at, from its stored probe (`renderFrameRate`); 30/1 before ingest. */
	renderFrameRate: FrameRate;
	/** The source has the pixels for a 4K export. */
	sourceSupports4k: boolean;
	/** The displayed source is wider than tall, so a tall export crops it. */
	sourceIsWide: boolean;
	languageCode: string | null;
	brandProfileId: string | null;
	brandTemplateId: string | null;
	ingestStatus: PrismaIngestStatus;
	ingestErrorCode: string | null;
	ingestCompletedAt: string | null;
	notifyOnComplete: boolean;
	retentionPolicyKey: RetentionPolicyKey | null;
	expiresAt: string | null;
	persisted: boolean;
	createdAt: string;
}

function bigintToNumber(value: bigint | number | null) {
	if (value === null) {
		return null;
	}

	return Number(value);
}

/** Every Project column a snapshot reads. */
export const projectSnapshotSelect = {
	id: true, workspaceId: true, createdByUserId: true, folderId: true, title: true, sourceMediaUrl: true,
	sourceType: true, sourceProvider: true, sourceInput: true, sourceStorageKey: true, sourceMimeType: true,
	sourceSizeBytes: true, sourceDurationSeconds: true, sourceProbe: true, languageCode: true, brandProfileId: true,
	brandTemplateId: true, ingestStatus: true, ingestErrorCode: true, ingestCompletedAt: true, notifyOnComplete: true,
	retentionPolicyKey: true, expiresAt: true, createdAt: true,
} satisfies Prisma.ProjectSelect;

export function toProjectSnapshot(row: Prisma.ProjectGetPayload<{ select: typeof projectSnapshotSelect }>): ProjectSnapshot {
	const probe = sourceProbeSchema.safeParse(row.sourceProbe).data ?? null;
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		createdByUserId: row.createdByUserId,
		folderId: row.folderId,
		title: row.title,
		sourceMediaUrl: row.sourceMediaUrl,
		sourceType: row.sourceType,
		sourceProvider: row.sourceProvider,
		sourceInput: row.sourceInput,
		sourceStorageKey: row.sourceStorageKey,
		sourceMimeType: row.sourceMimeType,
		sourceSizeBytes: bigintToNumber(row.sourceSizeBytes),
		sourceDurationSeconds: row.sourceDurationSeconds,
		sourceEdgeSec: clipSourceEdgeSec(row),
		renderFrameRate: renderFrameRate(probe),
		sourceSupports4k: sourceSupports4k(probe),
		sourceIsWide: sourceIsWide(probe),
		languageCode: row.languageCode,
		brandProfileId: row.brandProfileId,
		brandTemplateId: row.brandTemplateId,
		ingestStatus: row.ingestStatus,
		ingestErrorCode: row.ingestErrorCode,
		ingestCompletedAt: row.ingestCompletedAt
			? row.ingestCompletedAt.toISOString()
			: null,
		notifyOnComplete: row.notifyOnComplete,
		retentionPolicyKey: row.retentionPolicyKey as RetentionPolicyKey | null,
		expiresAt: row.expiresAt?.toISOString() ?? null,
		persisted: true,
		createdAt: row.createdAt.toISOString(),
	};
}

/** Every WorkflowRun column a run snapshot and project progress read. Leaves out `selectionSummary` and the lease and dispatch columns. */
export const workflowRunSnapshotSelect = {
	id: true, projectId: true, stage: true, status: true, progress: true, errorCode: true, createdAt: true, updatedAt: true,
} satisfies Prisma.WorkflowRunSelect;

export function toWorkflowRunSnapshot(row: Prisma.WorkflowRunGetPayload<{ select: typeof workflowRunSnapshotSelect }>) {
	return {
		workflowRunId: row.id,
		projectId: row.projectId,
		stage: row.stage,
		status: row.status,
		progress: row.progress,
		errorCode: row.errorCode,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		lastSeq: 0,
	};
}
