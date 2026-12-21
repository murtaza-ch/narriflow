import { bindServiceTestEnvironment } from "./runtime-test-support";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import { randomUUID } from "node:crypto";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import type { ActorScope } from "./actor-scope";
import {
	ProjectAccessDeniedError,
	ProjectNotFoundError,
	projectService,
} from "./project.service";
import { workspaceService } from "./workspace.service";
import { getProcessingUsage } from "./processing-usage-runtime";
import { workspaceLibraryService } from "./workspace-library.service";
import {
	contentPackSchema,
	parseStoredContentPack,
	processingPeriodStart,
} from "@narriflow/validators";

const databaseUrl = process.env.WORKFLOW_TEST_DATABASE_URL;
const schema = process.env.WORKFLOW_TEST_DATABASE_SCHEMA;
const enabled =
	process.env.ALLOW_WORKFLOW_DB_TESTS === "1" && Boolean(databaseUrl);
const dbDescribe = enabled ? describe : describe.skip;
setDefaultTimeout(180_000);

dbDescribe("Project Actor Scope PostgreSQL interface", () => {
	let prisma: PrismaClient;
	let pool: Pool;
	let priorPrisma: PrismaClient | undefined;
	const users: string[] = [];
	const workspaces: string[] = [];
	const prismaGlobal = createDatabaseTestContext();

	beforeAll(bindServiceTestEnvironment(prismaGlobal.bind(() => {
		if (!schema?.startsWith("workflow_lifecycle_test_")) {
			throw new Error("Project Actor Scope tests require a disposable schema");
		}
		pool = new Pool({ connectionString: databaseUrl, max: 4 });
		prisma = new PrismaClient({
			adapter: new PrismaPg(pool, { schema }),
			transactionOptions: { maxWait: 30_000, timeout: 30_000 },
		});
		priorPrisma = prismaGlobal.client;
		prismaGlobal.client = prisma;
	})));
	afterEach(bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		await prisma.workspace.deleteMany({
			where: { id: { in: workspaces.splice(0) } },
		});
		await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
	})));
	afterAll(bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		prismaGlobal.client = priorPrisma;
		await prisma.$disconnect();
		await pool.end();
	})));

	async function user(label: string) {
		const suffix = randomUUID();
		const row = await prisma.user.create({
			data: {
				clerkId: `actor-scope:${label}:${suffix}`,
				primaryEmail: `${suffix}@example.test`,
			},
		});
		users.push(row.id);
		return row;
	}
	async function fixture() {
		const [owner, editor, viewer] = await Promise.all([
			user("owner"),
			user("editor"),
			user("viewer"),
		]);
		const workspace = await prisma.workspace.create({
			data: {
				name: "Shared Workspace",
				ownerUserId: owner.id,
				pricingTier: "pro",
				members: {
					create: [
						{ userId: owner.id, role: "owner" },
						{ userId: editor.id, role: "editor" },
						{ userId: viewer.id, role: "viewer" },
					],
				},
			},
		});
		workspaces.push(workspace.id);
		const scope = (actorUserId: string): ActorScope => ({
			actorUserId,
			workspaceId: workspace.id,
		});
		return { owner, editor, viewer, workspace, scope };
	}
	/** An ingested, measured intake holding its Processing Usage Reservation. */
	async function project(scope: ActorScope, title = "Shared project") {
		const created = await prisma.project.create({
			data: {
				workspaceId: scope.workspaceId,
				createdByUserId: scope.actorUserId,
				updatedByUserId: scope.actorUserId,
				title,
				sourceMediaUrl: "r2://test/source.mp4",
				sourceType: "upload",
				sourceDurationSeconds: 60,
                sourceProbe: { durationSec: 60, audio: null, video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
                  facts: { format: { name: "mov,mp4", startTimeSec: 0, durationSec: 60, sizeBytes: 1024, bitRate: null }, attachedPictureCount: 0, audios: [],
                    videos: [{ index: 0, codec: "h264", profile: null, timeBase: null, startPts: null, startTimeSec: 0, durationTs: null, durationSec: 60, endTimeSec: 60,
                      frameCount: 1800, bitRate: null, width: 1920, height: 1080, codedWidth: 1920, codedHeight: 1080, displayWidth: 1920, displayHeight: 1080,
                      sampleAspectRatio: null, displayMatrix: null, rotationDeg: 0, reflected: false, avgFrameRate: { numerator: 30, denominator: 1 }, rFrameRate: { numerator: 30, denominator: 1 },
                      pixelFormat: "yuv420p", colorRange: null, colorSpace: null, colorTransfer: null, colorPrimaries: null, chromaLocation: null, fieldOrder: null,
                      masteringDisplay: null, contentLight: null, dolbyVision: null }] } },
				ingestStatus: "ready",
				ingestCompletedAt: new Date(),
			},
		});
		await prisma.processingUsageReservation.create({
			data: {
				projectId: created.id,
				workspaceId: scope.workspaceId,
				actorUserId: scope.actorUserId,
				intakeKind: "upload",
				periodStart: processingPeriodStart(new Date()),
				reservedSeconds: 60,
			},
		});
		return created;
	}

	test("a non-owner editor creates, reads and changes shared content as themselves", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, editor, viewer, workspace, scope } = await fixture();
		const created = await project(scope(editor.id));
		expect(created).toMatchObject({
			workspaceId: workspace.id,
			createdByUserId: editor.id,
		});
		expect(created).not.toHaveProperty("userId");
		const actor = await workspaceService.requireActor(
			editor.id,
			workspace.id,
			"content.edit",
		);
		expect(actor).toMatchObject({
			actorUserId: editor.id,
			workspaceOwnerUserId: owner.id,
		});
		expect(actor).not.toHaveProperty("userId");
		expect(
			await projectService.getProjectAccess(scope(viewer.id), created.id),
		).toBe("owned");
		expect(
			(await workspaceLibraryService.listProjects(scope(owner.id))).items.map(
				(row) => row.id,
			),
		).toEqual([created.id]);

		await projectService.setProjectNotifyPreference(
			scope(editor.id),
			created.id,
			false,
		);
		expect(
			await prisma.project.findUniqueOrThrow({ where: { id: created.id } }),
		).toMatchObject({
			createdByUserId: editor.id,
			updatedByUserId: editor.id,
			languageCode: null,
			notifyOnComplete: false,
		});
		await prisma.$transaction((tx) =>
			getProcessingUsage().settle(tx, created.id),
		);
		await projectService.assertProjectProcessingSettled(
			scope(editor.id),
			created.id,
		);
	})));

	test("viewer, removed and deleted principals cannot mutate or consume processing", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, viewer, workspace, scope } = await fixture();
		const created = await project(scope(editor.id));
		await expect(
			projectService.queueLinkIngest(scope(viewer.id), {
				url: "https://www.dropbox.com/s/viewer/video.mp4",
				commitToken: randomUUID(),
			}),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		await expect(
			projectService.setProjectNotifyPreference(
				scope(viewer.id),
				created.id,
				false,
			),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		await expect(
			projectService.assertProjectProcessingSettled(
				scope(viewer.id),
				created.id,
			),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		await prisma.workspaceMember.delete({
			where: {
				workspaceId_userId: { workspaceId: workspace.id, userId: editor.id },
			},
		});
		await expect(
			projectService.getProjectSnapshot(scope(editor.id), created.id),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		await expect(
			projectService.setProjectNotifyPreference(
				scope(editor.id),
				created.id,
				false,
			),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		await prisma.user.update({
			where: { id: viewer.id },
			data: { deletedAt: new Date() },
		});
		await expect(
			workspaceLibraryService.listProjects(scope(viewer.id)),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		expect(
			await prisma.project.findUniqueOrThrow({ where: { id: created.id } }),
		).toMatchObject({ languageCode: null, createdByUserId: editor.id });
	})));

	test("foreign and inaccessible Projects expose no detail, transcript, pack or workflow state", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const first = await fixture();
		const second = await fixture();
		const created = await project(first.scope(first.editor.id));
		await prisma.transcript.create({
			data: {
				projectId: created.id,
				status: "completed",
				text: "Private transcript",
			},
		});
		const pack = await prisma.contentPack.create({
			data: {
				projectId: created.id,
				outputTypes: ["short_clip"],
				maxClips: 3,
				toneConstraints: [],
				captionPreset: "brand_default",
				platformPlaybookVersion: "test",
			},
		});
		const run = await prisma.workflowRun.create({
			data: {
				projectId: created.id,
				contentPackId: pack.id,
				stage: "stt",
				status: "queued",
				idempotencyKey: randomUUID(),
			},
		});
		const foreignScope = second.scope(second.editor.id);
		const empty = {
			project: null,
			progress: null,
			activeRun: null,
			lastSeq: 0,
			ingestAttemptCount: 0,
			ingestJobType: null,
		};
		expect(
			await projectService.getProjectAccess(foreignScope, created.id),
		).toBe("forbidden");
		expect(
			await projectService.getProjectSnapshot(foreignScope, created.id),
		).toEqual(empty);
		expect(
			await projectService.getTranscriptSnapshot(foreignScope, created.id),
		).toBeNull();
		expect(
			await projectService.getLatestContentPack(foreignScope, created.id),
		).toBeNull();
		expect(
			await projectService.getWorkflowRun(foreignScope, created.id, run.id),
		).toEqual({ run: null, lastSeq: 0 });
		await expect(
			projectService.deleteProject(foreignScope, created.id),
		).rejects.toBeInstanceOf(ProjectAccessDeniedError);
		await expect(
			projectService.assertProjectProcessingSettled(foreignScope, created.id),
		).rejects.toBeInstanceOf(ProjectNotFoundError);
		await expect(
			projectService.setProjectNotifyPreference(
				foreignScope,
				created.id,
				false,
			),
		).rejects.toBeInstanceOf(ProjectNotFoundError);
		expect(
			(await prisma.project.findUniqueOrThrow({ where: { id: created.id } }))
				.languageCode,
		).toBeNull();
		for (const lifecycle of [
			{ expiresAt: new Date(0) },
			{ expiresAt: null, purgeStartedAt: new Date() },
		]) {
			await prisma.project.update({
				where: { id: created.id },
				data: lifecycle,
			});
			expect(
				await projectService.getProjectSnapshot(
					first.scope(first.editor.id),
					created.id,
				),
			).toEqual(empty);
			expect(
				await projectService.getTranscriptSnapshot(
					first.scope(first.editor.id),
					created.id,
				),
			).toBeNull();
			expect(
				await projectService.getWorkflowRun(
					first.scope(first.editor.id),
					created.id,
					run.id,
				),
			).toEqual({ run: null, lastSeq: 0 });
			expect(
				(
					await workspaceLibraryService.listProjects(
						first.scope(first.editor.id),
					)
				).items,
			).toEqual([]);
		}
	})));

	test("filtering and pagination operate on shared Workspace content", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, editor, scope } = await fixture();
		await project(scope(editor.id), "Zebra interview");
		await project(scope(editor.id), "Alpha launch");
		await project(scope(owner.id), "Alpha follow-up");
		const first = await workspaceLibraryService.listProjects(scope(editor.id), {
			query: "alpha",
			sort: "title",
			limit: 1,
		});
		expect(first.items.map((row) => row.title)).toEqual(["Alpha follow-up"]);
		expect(first.totalCount).toBe(2);
		expect(first.statusCounts.all).toBe(2);
		const second = await workspaceLibraryService.listProjects(scope(owner.id), {
			query: "alpha",
			sort: "title",
			limit: 1,
			cursor: first.nextCursor,
		});
		expect(second.items.map((row) => row.title)).toEqual(["Alpha launch"]);
		expect(second.nextCursor).toBeNull();
	})));

	test("a current editor can delete shared content and receives a missing result on repetition", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, editor, viewer, scope } = await fixture();
		const created = await project(scope(owner.id));
		await expect(
			projectService.deleteProject(scope(viewer.id), created.id),
		).rejects.toMatchObject({ code: "workspace_access_denied" });
		await projectService.deleteProject(scope(editor.id), created.id);
		expect(
			await projectService.getProjectAccess(scope(owner.id), created.id),
		).toBe("missing");
		await expect(
			projectService.deleteProject(scope(editor.id), created.id),
		).rejects.toBeInstanceOf(ProjectNotFoundError);
	})));

	test("deletion refuses live work, then hides the Project and hands it to the durable purge", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, workspace, scope } = await fixture();
		const created = await project(scope(owner.id));
		const folder = await prisma.workspaceFolder.create({ data: { workspaceId: workspace.id, name: "Delete folder", normalizedName: randomUUID() } });
		await prisma.project.update({ where: { id: created.id }, data: { folderId: folder.id } });
		const counted = async () => (await workspaceLibraryService.listFolders(scope(owner.id))).find((row) => row.id === folder.id)?._count.projects;
		expect(await counted()).toBe(1);
		const job = await prisma.ingestJob.create({ data: { projectId: created.id, jobType: "link_import", payload: {}, status: "running", claimId: randomUUID(), claimExpiresAt: new Date(Date.now() + 60_000) } });
		await expect(projectService.deleteProject(scope(owner.id), created.id)).rejects.toMatchObject({ code: "project_has_active_workflow" });
		expect(await prisma.project.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ purgeStartedAt: null });
		await prisma.ingestJob.update({ where: { id: job.id }, data: { status: "queued", claimId: null, claimExpiresAt: null } });
		await projectService.deleteProject(scope(owner.id), created.id);
		expect(await prisma.project.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ retentionPolicyKey: "user_deleted_v1", purgeStartedAt: expect.any(Date) });
		expect(await prisma.executionDispatch.count({ where: { subjectKind: "maintenance", subjectId: { startsWith: `pr1.${created.id}.` } } })).toBe(1);
		expect(await counted()).toBe(0);
	})));

	test("deletion refuses the provider outcomes the retention purge would refuse, and allows them once settled", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, workspace, scope } = await fixture();
		const created = await project(scope(owner.id));
		const run = await prisma.workflowRun.create({ data: { projectId: created.id, stage: "clip_rendering", status: "failed", idempotencyKey: randomUUID() } });
		const clip = await prisma.clip.create({ data: { projectId: created.id, workflowRunId: run.id, index: 0, startSec: 0, endSec: 10, hookText: "Hook", reasoning: "Test fixture", category: "hook", transcriptSlice: [],
			viralityScore: 50, hookStrengthScore: 50, emotionalIntensityScore: 50, pacingScore: 50, durationOptimalityScore: 50, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, llmProvider: "test", llmModel: "test" } });
		const dub = await prisma.clipDub.create({ data: { projectId: created.id, clipId: clip.id, targetLanguageCode: "es", voice: "marin", model: "test", editorRevision: clip.editorRevision, status: "unknown" } });
		const media = (extra: Record<string, unknown>) => prisma.generatedMediaJob.create({ data: { workspaceId: workspace.id, projectId: created.id, createdByUserId: owner.id, workspaceOwnerUserId: owner.id, actorRole: "owner", actorStatus: "active", pricingTier: "creator",
			isPersonalWorkspace: false, idempotencyKey: randomUUID(), requestFingerprint: "f", protectedPrompt: "A calm lake", promptFingerprint: "p".repeat(64), promptOrigin: "manual", aspectRatio: "16:9", style: "cinematic", title: "Lake",
			provider: "openai", providerModel: "gpt-image-1", usageReservationId: randomUUID(), promptExpiresAt: new Date(Date.now() + 86_400_000), ...extra } as never });
		const refused = async () => {
			await expect(projectService.deleteProject(scope(owner.id), created.id)).rejects.toMatchObject({ code: "project_has_active_workflow" });
			expect(await prisma.project.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ purgeStartedAt: null });
		};
		// These outcomes are immutable once recorded, so each unresolved shape is settled by removing its row.
		await refused();
		await prisma.clipDub.delete({ where: { id: dub.id } });
		const halfWritten = await prisma.clipDub.create({ data: { projectId: created.id, clipId: clip.id, targetLanguageCode: "fr", voice: "marin", model: "test", editorRevision: clip.editorRevision, status: "queued", translationIntentArtifactId: randomUUID() } });
		await refused();
		await prisma.clipDub.delete({ where: { id: halfWritten.id } });
		const unknown = await media({ status: "waiting", outcomeUnknown: true });
		await refused();
		await prisma.generatedMediaJob.delete({ where: { id: unknown.id } });
		const charged = await media({ status: "running", claimId: randomUUID(), executorOwner: randomUUID(), claimExpiresAt: new Date(Date.now() + 60_000), operationDeadlineAt: new Date(Date.now() + 120_000), chargedAttempts: 1, attempt: 1 });
		await refused();
		await prisma.generatedMediaJob.delete({ where: { id: charged.id } });
		await projectService.deleteProject(scope(owner.id), created.id);
		expect(await prisma.project.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ purgeStartedAt: expect.any(Date) });
	})));

	test("workflow history returns the newest events, oldest first", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, scope } = await fixture();
		const created = await project(scope(owner.id));
		const emittedAt = new Date();
		await prisma.workflowEvent.createMany({ data: Array.from({ length: 205 }, (_, index) => ({
			projectId: created.id, workflowRunId: randomUUID(), seq: index + 1, stage: "stt", status: "running", progress: 1, emittedAt, dedupeKey: randomUUID(),
		})) });
		const history = await projectService.getWorkflowHistory(scope(owner.id), created.id);
		expect(history.map((event) => event.seq)).toEqual(Array.from({ length: 200 }, (_, index) => index + 6));
	})));

	test("removing the creator clears attribution and preserves Project and workflow history", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, editor, scope } = await fixture();
		const created = await project(scope(editor.id));
		const run = await prisma.workflowRun.create({
			data: {
				projectId: created.id,
				stage: "stt",
				status: "completed",
				idempotencyKey: randomUUID(),
			},
		});
		await prisma.transcript.create({
			data: {
				projectId: created.id,
				status: "completed",
				text: "Retained transcript",
			},
		});
		await prisma.user.delete({ where: { id: editor.id } });
		expect(
			await prisma.project.findUniqueOrThrow({ where: { id: created.id } }),
		).toMatchObject({ createdByUserId: null });
		expect(
			(await projectService.getProjectSnapshot(scope(owner.id), created.id))
				.project?.createdByUserId,
		).toBeNull();
		expect(
			(await projectService.getWorkflowRun(scope(owner.id), created.id, run.id))
				.run?.workflowRunId,
		).toBe(run.id);
		expect(
			(await projectService.getTranscriptSnapshot(scope(owner.id), created.id))
				?.text,
		).toBe("Retained transcript");
		expect(
			(
				await prisma.$transaction((tx) =>
					getProcessingUsage().settle(tx, created.id),
				)
			).outcome,
		).toBe("settled");
	})));

	test("owner deletion is explicit and an ownership transfer preserves existing content", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, editor, workspace, scope } = await fixture();
		const created = await project(scope(owner.id));
		const run = await prisma.workflowRun.create({
			data: {
				projectId: created.id,
				stage: "stt",
				status: "completed",
				idempotencyKey: randomUUID(),
			},
		});
		await expect(
			Promise.resolve(prisma.user.delete({ where: { id: owner.id } })),
		).rejects.toMatchObject({ code: "P2003" });
		expect(await prisma.project.count({ where: { id: created.id } })).toBe(1);
		await prisma.$transaction([
			prisma.workspace.update({
				where: { id: workspace.id },
				data: { ownerUserId: editor.id },
			}),
			prisma.workspaceMember.update({
				where: {
					workspaceId_userId: { workspaceId: workspace.id, userId: owner.id },
				},
				data: { role: "editor" },
			}),
			prisma.workspaceMember.update({
				where: {
					workspaceId_userId: { workspaceId: workspace.id, userId: editor.id },
				},
				data: { role: "owner" },
			}),
		]);
		await prisma.user.delete({ where: { id: owner.id } });
		expect(
			(await projectService.getProjectSnapshot(scope(editor.id), created.id))
				.project?.createdByUserId,
		).toBeNull();
		expect(
			(
				await projectService.getWorkflowRun(
					scope(editor.id),
					created.id,
					run.id,
				)
			).run?.workflowRunId,
		).toBe(run.id);
		expect(
			(await workspaceService.requireActor(editor.id, workspace.id))
				.workspaceOwnerUserId,
		).toBe(editor.id);
		await prisma.workspace.update({
			where: { id: workspace.id },
			data: { status: "restricted" },
		});
		const restricted = await prisma.$transaction((tx) =>
			getProcessingUsage().settle(tx, created.id),
		);
		expect(
			restricted.outcome === "refused" && restricted.failure.code,
		).toBe("project_access_denied");
	})));

	test("a personal owner cannot be deleted while the personal Workspace still exists", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { owner, editor, workspace } = await fixture();
		await prisma.workspace.update({
			where: { id: workspace.id },
			data: { personalOwnerUserId: owner.id, ownerUserId: editor.id },
		});
		await expect(
			Promise.resolve(prisma.user.delete({ where: { id: owner.id } })),
		).rejects.toMatchObject({ code: "P2003" });
		expect(await prisma.workspace.count({ where: { id: workspace.id } })).toBe(
			1,
		);
	})));

	test("bound Content Packs never fall through to a newer, foreign, draft or missing pack", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const created = await project(scope(editor.id));
		const foreign = await project(scope(editor.id), "Different project");
		const settings = contentPackSchema.parse({
			outputTypes: ["short_clip"],
			maxClips: 4,
			captionPreset: "brand_default",
			platformPlaybookVersion: "binding-test",
		});
		const bound = await prisma.contentPack.create({
			data: { projectId: created.id, ...settings },
		});
		const run = await prisma.workflowRun.create({
			data: {
				projectId: created.id,
				contentPackId: bound.id,
				stage: "moment_detection",
				status: "completed",
				idempotencyKey: randomUUID(),
			},
		});
		await prisma.contentPack.create({
			data: {
				projectId: created.id,
				...settings,
				maxClips: 9,
				createdAt: new Date(Date.now() + 1_000),
			},
		});
		expect((await projectService.getContentPackForRun(run))?.id).toBe(bound.id);
		const draft = await prisma.contentPack.create({
			data: { projectId: created.id, ...settings, draft: true },
		});
		const foreignPack = await prisma.contentPack.create({
			data: { projectId: foreign.id, ...settings },
		});
		for (const contentPackId of [
			draft.id,
			foreignPack.id,
			randomUUID(),
			null,
		]) {
			expect(
				await projectService.getContentPackForRun({
					projectId: created.id,
					contentPackId,
				}),
			).toBeNull();
		}
		await prisma.contentPack.delete({ where: { id: bound.id } });
		expect(await projectService.getContentPackForRun(run)).toBeNull();
	})));

	test("draft, configure, fresh generation and RSS writes preserve every canonical Content Pack setting", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const actor = scope(editor.id);
		const created = await project(actor);
		await prisma.project.update({
			where: { id: created.id },
			data: { ingestStatus: "queued" },
		});
		const settings = contentPackSchema.parse({
			outputTypes: ["short_clip"],
			clipGenerationMode: "best",
			maxClips: 7,
			platformTargets: ["facebook_reels"],
			toneConstraints: ["concise"],
			captionPreset: "brand_default",
			platformPlaybookVersion: "roundtrip-test",
			mode: "caption_only",
			autoHook: false,
			specificMoments: "Closing argument",
			processingStartSec: 10,
			processingEndSec: 200,
			clipLengthRanges: ["60_to_89s", "90s_to_3m"],
			defaultAspectRatio: "4:5",
		});
		const metadata = {
			...settings,
			id: randomUUID(),
			projectId: randomUUID(),
			draft: false,
			createdAt: new Date(0),
		};
		expect(
			await projectService.saveGenerationDraft(
				actor,
				created.id,
				metadata,
				"en",
			),
		).toBe(true);
		const draft = await prisma.contentPack.findFirstOrThrow({
			where: { projectId: created.id },
		});
		expect(parseStoredContentPack(draft)).toEqual(settings);
		expect(draft).toMatchObject({ projectId: created.id, draft: true });
		expect(draft.id).not.toBe(metadata.id);
		expect(
			await projectService.finalizeGenerationSetup(
				actor,
				created.id,
				metadata,
				"fr",
			),
		).toMatchObject({ started: false });
		const committed = await prisma.contentPack.findUniqueOrThrow({
			where: { id: draft.id },
		});
		expect(committed.draft).toBe(false);
		expect(parseStoredContentPack(committed)).toEqual(settings);
		const ready = await project(actor, "Fresh admission");
		const admission = await projectService.triggerGeneration(
			actor,
			ready.id,
			{ contentPack: metadata, forceRegenerate: true, languageCode: "en" },
			randomUUID(),
		);
		const run = await prisma.workflowRun.findUniqueOrThrow({
			where: { id: admission.workflowRunId },
		});
		expect(
			parseStoredContentPack(await projectService.getContentPackForRun(run)),
		).toEqual(settings);
		const rss = await projectService.importResolvedRssEpisodes(
			actor,
			{
				rssUrl: "https://example.test/feed.xml",
				episodes: [
					{
						id: "episode-one",
						title: "RSS episode",
						enclosureUrl: "https://example.test/rss.mp4",
						durationSeconds: 300,
						publishedAt: null,
					},
				],
			},
			{ generationContext: { contentPack: metadata, languageCode: "en" } },
		);
		const rssPack = await prisma.contentPack.findFirstOrThrow({
			where: { projectId: rss.projects[0]!.project.id },
		});
		expect(parseStoredContentPack(rssPack)).toEqual(settings);
		expect(rssPack.draft).toBe(false);
	})));

	test("equal-time terminal runs select the same id in library, detail and ingest progress", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const actor = scope(editor.id);
		const created = await project(actor);
		const updatedAt = new Date("2026-10-01T00:00:00.000Z");
		await prisma.workflowRun.createMany({
			data: [
				{
					id: "10000000-0000-4000-8000-000000000011",
					projectId: created.id,
					stage: "moment_detection",
					status: "completed",
					updatedAt,
					idempotencyKey: randomUUID(),
				},
				{
					id: "10000000-0000-4000-8000-000000000022",
					projectId: created.id,
					stage: "clip_rendering",
					status: "failed",
					updatedAt,
					idempotencyKey: randomUUID(),
				},
			],
		});
		const page = await workspaceLibraryService.listProjects(actor, {
			status: "failed",
		});
		const detail = await projectService.getProjectSnapshot(actor, created.id);
		const ingest = await projectService.getIngestSnapshot(actor, created.id);
		expect(detail.activeRun?.workflowRunId).toBe(
			"10000000-0000-4000-8000-000000000022",
		);
		expect(ingest?.activeRun?.workflowRunId).toBe(
			detail.activeRun?.workflowRunId,
		);
		expect(page.statusCounts.failed).toBe(1);
		expect(detail.progress).toEqual({
			status: "failed",
			label: "Rendering failed",
			active: false,
		});
		expect(page.items[0]?.progress).toEqual(detail.progress);
		expect(ingest?.progress).toEqual(detail.progress);
	})));
	test("a failed dub never fails the project, in list, counts, detail and ingest", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const actor = scope(editor.id);
		const created = await project(actor);
		await prisma.workflowRun.createMany({
			data: [
				{
					projectId: created.id,
					stage: "clip_rendering",
					status: "completed",
					updatedAt: new Date("2026-10-01T00:00:00.000Z"),
					idempotencyKey: randomUUID(),
				},
				{
					projectId: created.id,
					stage: "dubbing",
					status: "failed",
					errorCode: "dub_narration_unfit",
					updatedAt: new Date("2026-10-01T00:05:00.000Z"),
					idempotencyKey: randomUUID(),
				},
			],
		});
		const ready = { status: "ready", label: "Ready", active: false };

		const page = await workspaceLibraryService.listProjects(actor);
		expect(page.items.find((item) => item.id === created.id)?.progress).toEqual(ready);
		expect(page.statusCounts).toMatchObject({ ready: 1, failed: 0 });
		expect((await workspaceLibraryService.listProjects(actor, { status: "failed" })).items).toEqual([]);
		expect((await projectService.getProjectSnapshot(actor, created.id)).progress).toEqual(ready);
		expect((await projectService.getIngestSnapshot(actor, created.id))?.progress).toEqual(ready);
	})));
	test("a dub that failed after every render failed still reads as a failed render, in list, counts, detail and ingest", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const actor = scope(editor.id);
		const created = await project(actor);
		const dub = {
			id: "10000000-0000-4000-8000-000000000033",
			stage: "dubbing",
			status: "failed",
			updatedAt: new Date("2026-10-01T00:05:00.000Z"),
		};
		await prisma.workflowRun.createMany({
			data: [
				{
					projectId: created.id,
					stage: "clip_rendering",
					status: "failed",
					updatedAt: new Date("2026-10-01T00:00:00.000Z"),
					idempotencyKey: randomUUID(),
				},
				{ ...dub, projectId: created.id, errorCode: "dub_narration_unfit", idempotencyKey: randomUUID() },
			],
		});
		const failed = { status: "failed", label: "Rendering failed", active: false };

		const page = await workspaceLibraryService.listProjects(actor);
		expect(page.items.find((item) => item.id === created.id)?.progress).toEqual(failed);
		expect(page.statusCounts).toMatchObject({ ready: 0, failed: 1 });
		const detail = await projectService.getProjectSnapshot(actor, created.id);
		expect(detail.progress).toEqual(failed);
		// The relevant run is still the dub: only the status follows the clips' run.
		expect(detail.activeRun?.workflowRunId).toBe(dub.id);
		expect((await projectService.getIngestSnapshot(actor, created.id))?.progress).toEqual(failed);
	})));
	test("a settled render run, of any outcome, marks later renders as re-renders", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const actor = scope(editor.id);
		const created = await project(actor);
		const run = (stage: string, status: string) =>
			prisma.workflowRun.create({ data: { projectId: created.id, stage, status, idempotencyKey: randomUUID() } });
		await run("clip_rendering", "running");
		await run("dubbing", "completed");
		await run("clip_rendering", "cancelled");
		expect(await projectService.hasSettledRenderBatch(actor, created.id)).toBe(false);
		await run("clip_rendering", "failed");
		expect(await projectService.hasSettledRenderBatch(actor, created.id)).toBe(true);
		// Scoped by Workspace: another Workspace's actor learns nothing.
		const other = await fixture();
		expect(await projectService.hasSettledRenderBatch(other.scope(other.editor.id), created.id)).toBe(false);
	})));
	test("a failed render run reads as partly ready once any clip has rendered, in list, counts, detail and ingest", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
		const { editor, scope } = await fixture();
		const actor = scope(editor.id);
		const rendered = await project(actor, "Has a render");
		const bare = await project(actor, "No render");
		const runs = await Promise.all(
			[rendered, bare].map((row) =>
				prisma.workflowRun.create({
					data: {
						projectId: row.id,
						stage: "clip_rendering",
						status: "failed",
						idempotencyKey: randomUUID(),
					},
				}),
			),
		);
		const clip = await prisma.clip.create({
			data: {
				projectId: rendered.id,
				workflowRunId: runs[0]!.id,
				index: 0,
				startSec: 0,
				endSec: 10,
				hookText: "Hook",
				reasoning: "Test fixture",
				category: "hook",
				transcriptSlice: [],
				viralityScore: 50,
				hookStrengthScore: 50,
				emotionalIntensityScore: 50,
				pacingScore: 50,
				durationOptimalityScore: 50,
				tiktokScore: 50,
				youtubeScore: 50,
				instagramScore: 50,
				llmProvider: "test",
				llmModel: "test",
			},
		});
		await prisma.clipRender.create({
			data: { clipId: clip.id, aspectRatio: "ratio_9_16", status: "completed" },
		});
		const partial = { status: "ready", label: "Partially ready", active: false };
		const failed = { status: "failed", label: "Rendering failed", active: false };

		const page = await workspaceLibraryService.listProjects(actor);
		const progress = (id: string) =>
			page.items.find((item) => item.id === id)?.progress;
		expect(progress(rendered.id)).toEqual(partial);
		expect(progress(bare.id)).toEqual(failed);
		expect(page.statusCounts).toMatchObject({ ready: 1, failed: 1 });
		const failedPage = await workspaceLibraryService.listProjects(actor, {
			status: "failed",
		});
		expect(failedPage.items.map((item) => item.id)).toEqual([bare.id]);
		expect(
			(await projectService.getProjectSnapshot(actor, rendered.id)).progress,
		).toEqual(partial);
		expect((await projectService.getIngestSnapshot(actor, rendered.id))?.progress).toEqual(partial);
		expect((await projectService.getProjectSnapshot(actor, bare.id)).progress).toEqual(failed);
	})));
});
