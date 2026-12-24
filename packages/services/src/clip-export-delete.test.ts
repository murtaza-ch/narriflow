import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { userErrorMessage } from "@narriflow/validators";
import { clipExportService } from "./clip-export.service";
import * as release from "./media-cleanup-release";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { workspaceService } from "./workspace.service";

/** Deleting one export over a fake at the Prisma boundary: what refuses it, and which files it lets go. */
const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, "0")}`;
const SCOPE = { actorUserId: uuid("1"), workspaceId: uuid("aa") };
const EXPORT = uuid("e1"), PROJECT = uuid("b1");

const spies: Array<{ mockRestore(): void }> = [];
const steps: string[] = [];
let capability: string | undefined;
let released: unknown[] = [];
beforeEach(() => {
  steps.length = 0;
  released = [];
  const stub = <T extends object, K extends keyof T>(object: T, key: K, work: unknown) => void spies.push(spyOn(object, key as never).mockImplementation(work as never));
  stub(workspaceService, "requireActor", async (_actor: string, _workspace: string, needed: string) => { capability = needed; });
  stub(WorkflowRunLifecycle.prototype, "lockRenderAdmissionWithinTransaction", async (_tx: unknown, projectId: string) => { steps.push(`project lock ${projectId}`); });
  stub(release, "releaseExecutionFiles", async (_tx: unknown, where: unknown) => { steps.push("release"); released.push(where); });
});
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

type Variant = { status: string; storageKey: string | null; editorPackage?: { status: string; variants: Array<{ storageKey: string | null }> } | null };
type Use = "history" | "proposal" | "work";
const useOf = (where: { AND: [unknown, Record<string, unknown>] }): Use => {
  const text = JSON.stringify(where.AND[1]);
  return text.includes("frozenPublicationStates") ? "history" : text.includes("socialPostProposals") ? "proposal" : "work";
};
function deleteExport(options: { variants?: Variant[]; uses?: Use[]; missing?: boolean; goneUnderLock?: boolean } = {}) {
  const variants = (options.variants ?? [{ status: "completed", storageKey: "a.mp4" }]).map((variant, index) => ({ id: uuid(`d${index}`), editorPackage: null, ...variant }));
  let reads = 0;
  const client = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(client),
    $queryRaw: async (query: TemplateStringsArray) => { steps.push(query.join("?").includes('"ClipExportVariant"') ? "variant locks" : "export lock"); return []; },
    clipExport: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if ("AND" in where) {
          const use = useOf(where as never);
          steps.push(`check ${use}`);
          return options.uses?.includes(use) ? { id: EXPORT } : null;
        }
        // A dub's video, an Editor Package and another Workspace's export are not found.
        expect(where).toMatchObject({ id: EXPORT, dubId: null, kind: "video", workspaceId: SCOPE.workspaceId, project: { workspaceId: SCOPE.workspaceId } });
        reads += 1;
        return options.missing || (options.goneUnderLock && reads > 1) ? null : { projectId: PROJECT, variants };
      },
      delete: async ({ where }: { where: { id: string } }) => void steps.push(`delete ${where.id}`),
    },
  };
  return withDatabaseScope(createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) }), () => clipExportService.deleteExport(SCOPE, EXPORT));
}
const refusal = async (work: Promise<unknown>) => (await work.then(() => { throw new Error("expected a refusal"); }, (error: unknown) => error)) as { code: string; kind: string; message: string };

describe("deleting an export", () => {
  test("removes it under the Project's lock, checks posts and reviews behind row locks, and lets every file go", async () => {
    await deleteExport({ variants: [
      { status: "completed", storageKey: "a.mp4", editorPackage: { status: "ready", variants: [{ storageKey: "a.zip" }] } },
      { status: "failed", storageKey: null, editorPackage: { status: "failed", variants: [{ storageKey: null }] } },
      { status: "completed", storageKey: "b.mp4" },
    ] });
    expect(capability).toBe("content.edit");
    expect(steps).toEqual([`project lock ${PROJECT}`, "export lock", "variant locks", "check history", "check proposal", "check work", `delete ${EXPORT}`, "release"]);
    expect(released).toEqual([{ storageKey: { in: ["a.mp4", "b.mp4", "a.zip"] } }]);
  });

  test("a failed export can be deleted too", async () => {
    await deleteExport({ variants: [{ status: "failed", storageKey: null }] });
    expect(steps).toContain(`delete ${EXPORT}`);
  });

  const cases: Array<[string, Parameters<typeof deleteExport>[0], string]> = [
    ["a format is queued", { variants: [{ status: "completed", storageKey: "a.mp4" }, { status: "pending", storageKey: null }] }, "export_delete_in_progress"],
    ["a format is rendering", { variants: [{ status: "rendering", storageKey: null }] }, "export_delete_in_progress"],
    ["its Editor Package is being made", { variants: [{ status: "completed", storageKey: "a.mp4", editorPackage: { status: "rendering", variants: [{ storageKey: null }] } }] }, "export_delete_busy"],
    ["a ZIP or thumbnail is being made from it", { uses: ["work"] }, "export_delete_busy"],
    ["a post waits in the queue", { uses: ["proposal", "work"] }, "export_has_open_proposal"],
    ["it was scheduled, posted or reviewed", { uses: ["history", "proposal", "work"] }, "export_has_publication_history"],
  ];
  test.each(cases)("is refused while %s", async (_name, options, code) => {
    expect(await refusal(deleteExport(options))).toMatchObject({ code, kind: "conflict", message: userErrorMessage(code) });
    expect(steps.filter((step) => step.startsWith("delete") || step === "release")).toEqual([]);
  });

  test("an export that is not there, or went while this one waited for the lock, is not found", async () => {
    expect(await refusal(deleteExport({ missing: true }))).toMatchObject({ code: "export_not_found", kind: "missing" });
    expect(steps).toEqual([]);
    expect(await refusal(deleteExport({ goneUnderLock: true }))).toMatchObject({ code: "export_not_found" });
    expect(steps).toEqual([`project lock ${PROJECT}`]);
  });
});
