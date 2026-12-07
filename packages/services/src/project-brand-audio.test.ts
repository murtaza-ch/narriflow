import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { projectService } from "./project.service";
import { workspaceService } from "./workspace.service";

/** The tracks a project's frozen kit snapshot lists are filtered to live or curated audio rows at read time. */

const SCOPE = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const TRACK = {
  live: "b1000000-0000-4000-8000-000000000001",
  deleted: "b1000000-0000-4000-8000-000000000002",
  sfx: "b1000000-0000-4000-8000-000000000003",
};
const snapshot = {
  version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit", identity: {}, voice: {}, approvalRule: "none", style: null,
  audio: {
    music: [{ assetId: TRACK.live, title: "Live", durationSec: 90 }, { assetId: TRACK.deleted, title: "Gone", durationSec: 60 }],
    sfx: [{ assetId: TRACK.sfx, title: "Pop", durationSec: 1 }],
  },
};

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});

function read(row: unknown, liveIds: string[]) {
  restores.push(spyOn(workspaceService, "requireActor").mockImplementation((async () => ({ ...SCOPE })) as never));
  const queries: unknown[] = [];
  const client = {
    project: { findFirst: async () => row },
    audioAsset: { findMany: async (args: unknown) => { queries.push(args); return liveIds.map((id) => ({ id })); } },
  };
  const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  return { queries, result: withDatabaseScope(database, () => projectService.getProjectBrandAudio(SCOPE, PROJECT)) };
}

describe("getProjectBrandAudio", () => {
  test("returns only tracks whose row is live, in the snapshot's order, and asks for live curated or workspace rows", async () => {
    const { result, queries } = read({ brandProfileSnapshot: snapshot }, [TRACK.live, TRACK.sfx]);
    expect(await result).toEqual({ music: [snapshot.audio.music[0]!], sfx: snapshot.audio.sfx });
    expect(queries).toEqual([{
      where: { id: { in: [TRACK.live, TRACK.deleted, TRACK.sfx] }, deletedAt: null, OR: [{ userId: null }, { workspaceId: SCOPE.workspaceId }] },
      select: { id: true },
    }]);
  });

  test("every track deleted gives empty lists", async () => {
    expect(await read({ brandProfileSnapshot: snapshot }, []).result).toEqual({ music: [], sfx: [] });
  });

  test("no snapshot, or a kit with no audio, reads no audio rows", async () => {
    const none = read({ brandProfileSnapshot: null }, [TRACK.live]);
    expect(await none.result).toEqual({ music: [], sfx: [] });
    expect(none.queries).toEqual([]);
    const empty = read({ brandProfileSnapshot: { ...snapshot, audio: { music: [], sfx: [] } } }, []);
    expect(await empty.result).toEqual({ music: [], sfx: [] });
    expect(empty.queries).toEqual([]);
  });
});
