import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import type { UploadRecipeContext } from "../_lib/upload-recipe-form";

const browser = new Window({ url: "http://localhost:3000/upload" });
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const scope = { userId: "user_1", workspaceId: "00000000-0000-4000-8000-0000000000c1" };
// Nothing here reaches the network: Commit is stubbed and no Recipe is saved.
const transport = { scoped: () => ({}) };

/** What each Commit sent. */
const commits: Array<Record<string, unknown>> = [];

mock.module("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/upload", useSearchParams: () => new URLSearchParams() }));
mock.module("@/app/_components/api-provider", () => ({
  ApiProvider: ({ children }: { children: ReactNode }) => children,
  AdmittedWorkspaceScope: ({ children }: { children: ReactNode }) => children,
  useApiRuntime: () => ({ transport, queryClient, createIntent: () => ({ keyFor: () => "key", complete: () => {} }) }),
  useRuntimeScope: () => scope,
  useIdentityScope: () => scope,
  useWorkspaceScope: () => scope,
  beginSignOut: () => () => {},
}));
mock.module("@/app/(app)/_components/usage", () => ({
  useWorkspaceBootstrap: () => ({ data: { usage: { tier: "business" }, capabilities: { "content.edit": true, "publishing.manage": true } } }),
}));
mock.module("@/app/(app)/upload/_lib/intake-context", () => ({
  IntakeProvider: ({ children }: { children: ReactNode }) => children,
  useIntake: () => ({
    scope,
    transport,
    accepted: async () => {},
    actions: {
      commitLink: async (input: Record<string, unknown>) => {
        commits.push(input);
        throw new Error("stop after recording");
      },
    },
  }),
}));
// The picker's thumbnails draw caption frames; not what these tests are about.
mock.module("@/app/(app)/_shared/caption-preset-preview", () => ({
  CaptionPresetPreview: () => <div />,
  CaptionSamplePreview: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

function recipe(id: string, name: string, overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id,
    workspaceId: scope.workspaceId,
    name,
    revision: 3,
    brandProfileId: null,
    languageCode: "fr",
    contentPack: buildGenerationContentPack({ maxClips: 5, defaultAspectRatio: "1:1" }),
    finishing: finishingSettingsSchema.parse({ topClips: 2, delivery: "ready_to_review" }),
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

const WEEKLY = recipe("00000000-0000-4000-8000-0000000000e1", "Weekly show");
const context: UploadRecipeContext = {
  recipes: [WEEKLY],
  defaultRecipeId: null,
  brandProfiles: [],
  brandProfilesAvailable: true,
  defaultBrandProfileId: null,
  initialMode: "clip",
  finishingAvailable: true,
};
const looks = { templates: [], brandProfiles: [], defaultTemplateId: null, defaultBrandProfileId: null };

let mod: {
  CommitStep: typeof import("./commit-step").CommitStep;
  RecipeSetup: typeof import("./recipe-picker").RecipeSetup;
  form: typeof import("../_lib/upload-recipe-form");
  ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
  QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
  system: typeof import("@narriflow/ui/theme").system;
};
let root: Root;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement, Element: browser.Element, Node: browser.Node, Event: browser.Event,
    MouseEvent: browser.MouseEvent, KeyboardEvent: browser.KeyboardEvent, PointerEvent: browser.PointerEvent, FocusEvent: browser.FocusEvent,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver,
    CSS: browser.CSS, getComputedStyle: browser.getComputedStyle.bind(browser), matchMedia: browser.matchMedia.bind(browser),
    requestAnimationFrame: (cb: FrameRequestCallback) => browser.setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
  });
  mod = {
    CommitStep: (await import("./commit-step")).CommitStep,
    RecipeSetup: (await import("./recipe-picker")).RecipeSetup,
    form: await import("../_lib/upload-recipe-form"),
    ChakraProvider: (await import("@chakra-ui/react")).ChakraProvider,
    QueryClientProvider: (await import("@tanstack/react-query")).QueryClientProvider,
    system: (await import("@narriflow/ui/theme")).system,
  };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  browser.document.body.replaceChildren();
  commits.length = 0;
});
afterAll(() => browser.close());

async function mount(node: ReactNode) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => {
    root.render(
      <mod.ChakraProvider value={mod.system}>
        <mod.QueryClientProvider client={queryClient}>{node}</mod.QueryClientProvider>
      </mod.ChakraProvider>,
    );
  });
  await settle();
  return browser.document.body as unknown as HTMLElement;
}

const settle = async () => act(async () => { await browser.happyDOM.waitUntilComplete(); });
const click = async (element: Element | null | undefined) => {
  if (!element) throw new Error("nothing to click");
  await act(async () => (element as unknown as HTMLElement).click());
  await settle();
};
/** A button's text as a screen reader has it: decorative parts (the mode cards' pictures) left out. */
const spokenText = (node: Element) => {
  const copy = node.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim();
};
const button = (dom: HTMLElement, text: string) => [...dom.querySelectorAll("button")].find((node) => spokenText(node) === text);
const recipeTrigger = (dom: HTMLElement) => [...dom.querySelectorAll("button")].find((node) => node.getAttribute("aria-label")?.startsWith("Recipe:"));
const byLabel = (dom: HTMLElement, label: string) => dom.querySelector(`[aria-label="${label}"]`);

async function chooseRecipe(dom: HTMLElement, name: string) {
  await click(recipeTrigger(dom));
  await click(byLabel(dom, name));
}

/** The link Commit step as the link flow mounts it: no `onApplied`. */
function LinkCommit() {
  const recipeForm = mod.form.useUploadRecipeForm(context);
  return (
    <mod.CommitStep
      linkUrl="https://www.dropbox.com/s/abc/video.mp4"
      linkProvider="dropbox"
      recipeForm={recipeForm}
      recipeContext={context}
      recipeLooks={looks}
      brandTemplates={{ builtIns: [], mine: [], effectiveDefaultId: null }}
      brandProfiles={{ items: [], defaultId: null }}
      usageSummary={{ tier: "business", usedCredits: 0, reservedCredits: 0, remainingCredits: 1000, limitCredits: 1000, grantedCredits: 0, maxUploadSeconds: 7200, renewsAt: "2026-12-01T00:00:00.000Z" }}
      driveFile={null}
      commitToken="00000000-0000-4000-8000-00000000c0de"
      onCommitted={() => {}}
    />
  );
}

/** What a file import submits, wired as the upload shell wires it: the pair, the bar, and its submit. */
const fileSubmits: Array<Record<string, unknown>> = [];
function FileIntake() {
  const recipeForm = mod.form.useUploadRecipeForm(context);
  const range = { processingStartSec: null, processingEndSec: null };
  return (
    <div>
      <mod.RecipeSetup form={recipeForm} context={context} looks={looks} brand={<span>Brand</span>} />
      <button type="button" aria-label="Captions only" onClick={() => recipeForm.setClip({ mode: "caption_only" })} />
      <mod.RecipeSetup form={recipeForm} context={context} looks={looks} variant="bar" />
      <button
        type="button"
        onClick={() =>
          fileSubmits.push({
            ...mod.form.importGenerationContext(recipeForm.state, range),
            ...(recipeForm.submittedFinishing && { finishing: recipeForm.submittedFinishing }),
          })
        }
      >
        Upload
      </button>
    </div>
  );
}

type Draft = { languageCode: string | null; contentPack: { maxClips: number | null; defaultAspectRatio: string; mode: string }; finishing: { state: string; recipe: { id: string; revision: number } | null } | null };
const committedDraft = (): Draft => {
  const draft = commits.at(-1)?.draft as Draft | undefined;
  if (!draft) throw new Error("nothing committed");
  return draft;
};

test("link Commit: choosing a Recipe fills the settings that Commit sends", async () => {
  const dom = await mount(<LinkCommit />);
  await chooseRecipe(dom, "Weekly show");
  expect(recipeTrigger(dom)?.getAttribute("aria-label")).toBe("Recipe: Weekly show");
  await click(button(dom, "Import & continue"));
  const draft = committedDraft();
  expect(draft.languageCode).toBe("fr");
  expect(draft.contentPack).toMatchObject({ maxClips: 5, defaultAspectRatio: "1:1", mode: "clip" });
  expect(draft.finishing).toMatchObject({ state: "on", recipe: { id: WEEKLY.id, revision: 3 } });
}, 30_000);

test("link Commit: Reset returns an edited import to the applied Recipe, and No recipe clears it", async () => {
  const dom = await mount(<LinkCommit />);
  await chooseRecipe(dom, "Weekly show");
  await click(button(dom, "Captions only"));
  expect(recipeTrigger(dom)?.getAttribute("aria-label")).toBe("Recipe: Weekly show, modified");
  await click(button(dom, "Reset"));
  expect(recipeTrigger(dom)?.getAttribute("aria-label")).toBe("Recipe: Weekly show");
  await click(button(dom, "Import & continue"));
  expect(committedDraft().contentPack.mode).toBe("clip");

  await chooseRecipe(dom, "No recipe");
  expect(recipeTrigger(dom)?.getAttribute("aria-label")).toBe("Recipe: none");
  await click(button(dom, "Import & continue"));
  expect(committedDraft().finishing).toBeNull();
}, 30_000);

test("file: choosing a Recipe and Reset change what the import submits", async () => {
  fileSubmits.length = 0;
  const dom = await mount(<FileIntake />);
  await chooseRecipe(dom, "Weekly show");
  await click(button(dom, "Upload"));
  expect(fileSubmits.at(-1)).toMatchObject({ languageCode: "fr", contentPack: { maxClips: 5, mode: "clip" }, finishing: { topClips: 2 } });

  await click(byLabel(dom, "Captions only"));
  await click(button(dom, "Upload"));
  expect(fileSubmits.at(-1)).toMatchObject({ contentPack: { mode: "caption_only" } });
  // Both Reset buttons (the pair and the bar) reset the same form.
  const resets = [...dom.querySelectorAll("button")].filter((node) => node.textContent?.trim() === "Reset");
  expect(resets).toHaveLength(2);
  await click(resets[1]);
  await click(button(dom, "Upload"));
  expect(fileSubmits.at(-1)).toMatchObject({ languageCode: "fr", contentPack: { maxClips: 5, mode: "clip" } });

  await chooseRecipe(dom, "No recipe");
  await click(button(dom, "Upload"));
  expect(fileSubmits.at(-1)?.finishing).toBeUndefined();
  expect(fileSubmits.at(-1)).toMatchObject({ contentPack: { maxClips: null } });
}, 30_000);
