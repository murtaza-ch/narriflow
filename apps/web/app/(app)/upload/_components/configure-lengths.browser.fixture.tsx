import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { ApiRuntime } from "@narriflow/api-client";
import { buildGenerationContentPack, type ClipLengthRange, type WorkflowStageUpdatedEvent } from "@narriflow/validators";
import type { LinkResumeData } from "@narriflow/validators/api/ingest";
import type { UploadRecipeContext } from "../_lib/upload-recipe-form";

const browser = new Window({ url: "http://localhost:3000/upload" });
const scope = { userId: "user_1", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "22222222-2222-4222-8222-222222222222";

/** What the server knows of the source's end, in the snapshot and in Commit's answer. */
let sourceEdgeSec: number | null = null;
/** Whether the import has finished, as the snapshot tells it. */
let imported = false;
const fakeFetch = (async (input: RequestInfo | URL) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input));
  const project = { id: PROJECT, title: "Episode 12", ingestStatus: "queued", ingestErrorCode: null, brandProfileId: null, brandTemplateId: null, sourceEdgeSec };
  const body = pathname.endsWith("/drive")
    ? { project, queuedJobId: "job", draft: { version: 1, contentPack: buildGenerationContentPack(), languageCode: null, finishing: null } }
    : pathname.endsWith(`/ingest/${PROJECT}`)
      ? { project: { ...project, ingestStatus: imported ? "ready" : "downloading" }, progress: null, activeRun: null, lastSeq: imported ? 9 : 0 }
      : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", "X-Workspace-Id": scope.workspaceId } });
}) as unknown as typeof fetch;

let runtime: ApiRuntime;
let emit: (event: WorkflowStageUpdatedEvent) => void = () => undefined;
mock.module("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/upload", useSearchParams: () => new URLSearchParams() }));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope, useRuntimeScope: () => scope, useIdentityScope: () => scope }));
mock.module("@/app/(app)/_components/usage", () => ({ useWorkspaceBootstrap: () => ({ data: { usage: { tier: "pro" }, capabilities: { "content.edit": true } } }) }));
// The picker's thumbnails draw caption frames; not what these tests are about.
mock.module("@/app/(app)/_shared/caption-preset-preview", () => ({
  CaptionPresetPreview: () => <div />,
  CaptionSamplePreview: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

const context: UploadRecipeContext = {
  recipes: [], defaultRecipeId: null, brandProfiles: [], brandProfilesAvailable: true, defaultBrandProfileId: null, initialMode: "clip", finishingAvailable: true,
};
const looks = { templates: [], brandProfiles: [], defaultTemplateId: null, defaultBrandProfileId: null };
let root: Root | null = null;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement, Element: browser.Element, Node: browser.Node, Event: browser.Event,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver,
    CSS: browser.CSS, getComputedStyle: browser.getComputedStyle.bind(browser), matchMedia: browser.matchMedia.bind(browser),
    sessionStorage: browser.sessionStorage, localStorage: browser.localStorage,
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
  });
  const realProgress = await import("@narriflow/api-client/progress");
  mock.module("@narriflow/api-client/progress", () => ({
    ...realProgress,
    useProgressStream: (_runtime: unknown, _scope: unknown, _project: unknown, options: { onEvent: typeof emit }) => {
      emit = options.onEvent;
    },
  }));
  const { createApiRuntime } = await import("@narriflow/api-client");
  runtime = createApiRuntime({ baseUrl: "http://api.test", getToken: async () => "token", fetch: fakeFetch });
  runtime.setIdentity(scope.userId);
  runtime.selectWorkspace(scope.workspaceId);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  runtime.queryClient.clear();
  sourceEdgeSec = null;
  imported = false;
});
afterAll(() => browser.close());

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
const chips = () => [...browser.document.querySelectorAll('[role="group"][aria-label="Clip length"] button')].map((chip) => chip.textContent);

const submitButton = () => [...browser.document.querySelectorAll("button")].find((button) => button.textContent?.includes("Get AI clips")) as unknown as HTMLButtonElement;

async function mount(options: { resumed: { sourceDurationSec: number | null; clipLengthRanges?: ClipLengthRange[]; processingEndSec?: number } | null }) {
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { IntakeProvider } = await import("../_lib/intake-context");
  const { useUploadRecipeForm } = await import("../_lib/upload-recipe-form");
  const { adoptedDraft } = await import("../_lib/configure-draft");
  const { LinkImportFlow } = await import("./link-import-flow");
  const resumeData: LinkResumeData | null = options.resumed && {
    projectId: PROJECT, title: "Episode 12", sourceProvider: "youtube", sourceMediaUrl: "https://www.youtube.com/watch?v=abc", sourceInput: null,
    languageCode: null, sourceDurationSec: options.resumed.sourceDurationSec, brandProfileId: null, brandTemplateId: null, ingestStatus: "downloading", ingestErrorCode: null,
    ingestFromDrivePicker: false,
    contentPack: buildGenerationContentPack({ clipLengthRanges: options.resumed.clipLengthRanges ?? ["auto"], processingEndSec: options.resumed.processingEndSec ?? null }),
    finishing: null, draftVersion: 1, canCommitFinishing: true, committed: null,
  };
  function Flow() {
    const form = useUploadRecipeForm(context, resumeData ? () => adoptedDraft(resumeData, { applied: null, brandProfileId: null }).form : undefined);
    return (
      <LinkImportFlow
        recipeForm={form}
        recipeContext={context}
        recipeLooks={looks}
        linkUrl="https://drive.google.com/file/d/abc/view"
        linkProvider="gdrive"
        brandTemplates={{ builtIns: [], mine: [], effectiveDefaultId: null }}
        brandProfiles={{ items: [], defaultId: null }}
        usageSummary={{ tier: "pro", usedCredits: 0, reservedCredits: 0, remainingCredits: 1000, limitCredits: 1000, maxUploadSeconds: 7200, renewsAt: "2026-12-01T00:00:00.000Z" }}
        resumeData={resumeData}
        driveFile={resumeData ? null : { fileId: "file-1", accessToken: "token", name: "Episode 12.mp4" }}
      />
    );
  }
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={runtime.queryClient}>
        <ChakraProvider value={system}>
          <IntakeProvider scope={scope}>
            <Flow />
          </IntakeProvider>
        </ChakraProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

/** The import finishes: its measured length is readable, and the stream says so. */
const importReady = (edgeSec: number) =>
  act(async () => {
    imported = true;
    sourceEdgeSec = edgeSec;
    emit({ event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: PROJECT, seq: 9, stage: "ingest_ready", status: "completed", progress: 100, errorCode: null, emittedAt: "2026-12-15T00:00:00.000Z" } as unknown as WorkflowStageUpdatedEvent);
  });

const ALL = ["Auto", "<30s", "30–59s", "60–89s", "90s–3m", "3–5m", "5–10m"];

test("a resumed import of unknown length offers every length until the import has measured it", async () => {
  await mount({ resumed: { sourceDurationSec: null } });
  expect(chips()).toEqual(ALL);
  await importReady(29.999);
  await settle();
  expect(chips()).toEqual(["Auto", "<30s"]);
});

test("a resumed import starts from the length the server knows, inside the part being processed", async () => {
  await mount({ resumed: { sourceDurationSec: 75 } });
  expect(chips()).toEqual(["Auto", "<30s", "30–59s", "60–89s"]);
  await act(async () => root?.unmount());
  browser.document.body.replaceChildren();
  await mount({ resumed: { sourceDurationSec: 75, processingEndSec: 40, clipLengthRanges: ["90s_to_3m"] } });
  // The saved choice can't fit, so it has no chip, but the import says why.
  expect(chips()).toEqual(["Auto", "<30s", "30–59s"]);
  expect(browser.document.body.textContent).toContain("This video is too short for the clip lengths you chose.");
  expect(submitButton().disabled).toBe(true);
  expect(submitButton().parentElement?.textContent).toContain("Choose a shorter clip length or Auto.");
  await act(async () => ([...browser.document.querySelectorAll('[aria-label="Clip length"] button')].find((chip) => chip.textContent === "<30s") as unknown as HTMLButtonElement).click());
  expect(submitButton().disabled).toBe(false);
});

test("a Drive import opens Configure with the length Drive states", async () => {
  sourceEdgeSec = 45;
  await mount({ resumed: null });
  const submit = [...browser.document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Import & continue");
  await act(async () => submit?.click());
  await settle();
  expect(chips()).toEqual(["Auto", "<30s", "30–59s"]);
});
