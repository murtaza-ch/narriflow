import { expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema } from "@narriflow/validators";
import { ProjectService } from "./project.service";

const scope = { actorUserId: "user-test", workspaceId: "workspace-test" };

for (const sourceType of ["youtube", "upload", "rss"]) {
  test(`a configured ${sourceType} import resumes progress before its first workflow run exists`, async () => {
    const service = {
      requireActor: async () => {},
      getProjectSnapshot: async () => ({ project: { id: "p1", sourceType, ingestStatus: "queued" }, activeRun: null }),
      getLatestContentPack: async () => ({ draft: false, outputTypes: ["short_clip"], maxClips: 5, platformPlaybookVersion: "v1" }),
    } as unknown as ProjectService;
    expect(await ProjectService.prototype.getLinkResume.call(service, scope, "p1")).toEqual({ outcome: "open_project" });
  });
}

const FINISHING = finishingSettingsSchema.parse({ topClips: 3, minScore: 70 });
const draftFinishing = { state: "on", settings: FINISHING, recipe: null, reviewRoundsOnlyInAutopilot: false };

function linkImport(options: { ingestStatus: string; projectLanguage: string | null; sourceEdgeSec?: number | null; pack: Record<string, unknown> }) {
  return {
    requireActor: async () => {},
    getProjectSnapshot: async () => ({
      project: {
        id: "p1",
        title: "Episode 12",
        sourceType: "youtube",
        sourceProvider: "youtube",
        sourceMediaUrl: "https://www.youtube.com/watch?v=abc",
        sourceInput: "https://youtu.be/abc",
        // Read apart from the pack: it can lag a draft save that landed in between.
        languageCode: options.projectLanguage,
        ingestStatus: options.ingestStatus,
        ingestErrorCode: null,
        sourceEdgeSec: options.sourceEdgeSec ?? null,
        createdByUserId: scope.actorUserId,
        brandProfileId: "brand-a",
        brandTemplateId: "look-a",
      },
      activeRun: null,
      ingestJobType: "youtube_import",
    }),
    getLatestContentPack: async () => ({ ...buildGenerationContentPack({ maxClips: 7 }), finishing: null, ...options.pack }),
  } as unknown as ProjectService;
}

test("a resumed draft's language, settings, switch and version all come from the pack row", async () => {
  const service = linkImport({
    ingestStatus: "downloading",
    projectLanguage: "en",
    pack: { draft: true, configureDraft: { version: 3, languageCode: "es", finishing: draftFinishing } },
  });
  const result = await ProjectService.prototype.getLinkResume.call(service, scope, "p1");
  expect(result).toMatchObject({
    outcome: "resume",
    data: { languageCode: "es", draftVersion: 3, finishing: draftFinishing, contentPack: { maxClips: 7 }, committed: null },
  });
});

test("a resumed draft carries the brand its Project froze at Commit", async () => {
  const service = linkImport({
    ingestStatus: "queued",
    projectLanguage: null,
    pack: { draft: true, configureDraft: { version: 1, languageCode: null, finishing: null } },
  });
  const result = await ProjectService.prototype.getLinkResume.call(service, scope, "p1");
  expect(result).toMatchObject({ outcome: "resume", data: { brandProfileId: "brand-a", brandTemplateId: "look-a" } });
});

test("a resumed import carries the length known so far, and none while nothing is known", async () => {
  for (const sourceEdgeSec of [29.999, null]) {
    const service = linkImport({
      ingestStatus: "ready",
      projectLanguage: null,
      sourceEdgeSec,
      pack: { draft: true, configureDraft: { version: 1, languageCode: null, finishing: null } },
    });
    expect(await ProjectService.prototype.getLinkResume.call(service, scope, "p1")).toMatchObject({ outcome: "resume", data: { sourceDurationSec: sourceEdgeSec } });
  }
});

test("a link import committed but not started once ingest is ready reopens its committed settings read-only", async () => {
  const service = linkImport({
    ingestStatus: "ready",
    projectLanguage: "en",
    pack: { draft: false, finishing: FINISHING, configureDraft: { version: 4, languageCode: "en", finishing: draftFinishing } },
  });
  const result = await ProjectService.prototype.getLinkResume.call(service, scope, "p1");
  expect(result).toMatchObject({ outcome: "resume", data: { committed: { finishing: "applied" }, finishing: draftFinishing, draftVersion: 4 } });
});

test("a committed link import still importing opens its Project, which continues it", async () => {
  const service = linkImport({
    ingestStatus: "downloading",
    projectLanguage: "en",
    pack: { draft: false, finishing: FINISHING, configureDraft: { version: 4, languageCode: "en", finishing: draftFinishing } },
  });
  expect(await ProjectService.prototype.getLinkResume.call(service, scope, "p1")).toEqual({ outcome: "open_project" });
});
