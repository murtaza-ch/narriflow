import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { clipExportService } from "./clip-export.service";
import { withServiceEnvironment } from "./runtime-environment";
import { workspaceService } from "./workspace.service";

/**
 * The render states are the exports of each clip's present revision. A fake at the Prisma
 * boundary answers each query as Prisma would, so the test sees which past exports were loaded.
 */

const SCOPE = { actorUserId: "user-1", workspaceId: "workspace-1" };
const clips = [
  { id: "clip-a", title: "  ", hookText: "Hook A", editorRevision: 3 },
  { id: "clip-b", title: "Title B", hookText: "Hook B", editorRevision: 1 },
];
const variant = (id: string) => ({
  id, aspectRatio: "ratio_9_16", resolution: "720p", watermark: false, status: "pending", storageKey: null,
  sizeBytes: null, durationSec: null, errorCode: null, completedAt: null, createdAt: new Date("2026-12-01T00:00:00Z"),
});
const exportRow = (id: string, clipId: string, editorRevision: number, minute: number) => ({
  id, projectId: "project-1", clipId, editorRevision, resolution: "720p", watermark: false, status: "queued", progress: 0,
  errorCode: null, createdAt: new Date(`2026-12-01T00:${String(minute).padStart(2, "0")}:00Z`), completedAt: null, dubId: null,
  workspaceId: SCOPE.workspaceId, variants: [variant(`${id}-v`)],
});
// Newest first. e2 and e4 are past revisions.
const exports = [
  exportRow("e5", "clip-b", 1, 50),
  exportRow("e4", "clip-a", 2, 40),
  exportRow("e3", "clip-a", 3, 30),
  exportRow("e2", "clip-b", 0, 20),
  exportRow("e1", "clip-a", 3, 10),
];

type Where = { OR?: Array<{ clipId: string; editorRevision: number }> };
type Args = { where: Where; include?: Record<string, unknown>; select?: Record<string, unknown> };

function fakeDatabase(projectFound = true) {
  const loaded: string[] = [];
  const client = {
    project: {
      findFirst: async () => (projectFound ? { title: "Episode", clips: clips.map((clip) => ({ ...clip })) } : null),
    },
    clipExport: {
      findMany: async (args: Args) => {
        const current = args.where.OR;
        const rows = exports.filter((row) => !current || current.some((pair) => pair.clipId === row.clipId && pair.editorRevision === row.editorRevision));
        loaded.push(...rows.map((row) => row.id));
        const include = args.include ?? {};
        return rows.map((row) => ({
          ...row,
          ...("clip" in include ? { clip: clips.find((clip) => clip.id === row.clipId)! } : {}),
          ...("project" in include ? { project: { title: "Episode" } } : {}),
        }));
      },
    },
  };
  return { client, loaded };
}

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});

function read(client: object) {
  restores.push(spyOn(workspaceService, "requireActor").mockResolvedValue({} as never));
  const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  return withServiceEnvironment({ R2_BUCKET: "test-bucket" }, () =>
    withDatabaseScope(database, () => clipExportService.listProjectRenderStates(SCOPE, "project-1")));
}

describe("listProjectRenderStates", () => {
  test("answers each clip's present-revision exports, newest first, without loading past ones", async () => {
    const { client, loaded } = fakeDatabase();
    const states = await read(client);
    expect(states.map((state) => [state.id, state.clipId, state.clipTitle, state.projectTitle])).toEqual([
      ["e5", "clip-b", "Title B", "Episode"],
      ["e3", "clip-a", "Hook A", "Episode"],
      ["e1", "clip-a", "Hook A", "Episode"],
    ]);
    expect(loaded.sort()).toEqual(["e1", "e3", "e5"]);
  });

  test("a Project the actor cannot reach answers nothing", async () => {
    const { client, loaded } = fakeDatabase(false);
    expect(await read(client)).toEqual([]);
    expect(loaded).toEqual([]);
  });
});
