import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { createIntent } from "@narriflow/api-client";
import { CAPTION_PRESETS, DEFAULT_CAPTION_PRESET, type BrandTemplateSummary } from "@narriflow/validators";
import type { BrandApiValue } from "../_components/brand-api";
import type { StudioLooks } from "./studio-looks";

const browser = new Window({ url: "http://localhost:3000/brand-kit/p1" });

mock.module("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), notFound: () => {} }));
mock.module("@/app/(app)/_shared/caption-preset-preview", () => ({
  CaptionPresetPreview: () => <div />,
  CaptionSamplePreview: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
mock.module("@/app/(app)/_shared/caption-card-clip", () => ({ CaptionCardClip: () => <div />, CardScrollRoot: createContext<Element | null>(null), preloadCaptionCardFaces: () => {} }));

const WORKSPACE = "20000000-0000-4000-8000-000000000001";
const PROFILE = "30000000-0000-4000-8000-000000000001";

const saved: BrandTemplateSummary = {
  id: "10000000-0000-4000-8000-000000000001",
  userId: "u1",
  name: "Bold pop",
  isBuiltIn: false,
  builtInKey: null,
  captionPreset: DEFAULT_CAPTION_PRESET,
  primaryColor: "#FFFFFF",
  secondaryColor: "#111522",
  accentColor: null,
  title: null,
  revision: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

type Detail = Parameters<typeof import("./studio-looks").useStudioLooks>[0];

function detail({ looks = [] as BrandTemplateSummary[], full = false } = {}): Detail {
  return {
    profile: {
      id: PROFILE,
      name: "Acme",
      identity: { primaryColor: "#102A43", secondaryColor: "#F0B429", accentColor: null, logo: null },
      defaultTemplateId: looks[0]?.id ?? null,
      templates: looks.map((look, position) => ({ id: look.id, name: look.name, position })),
    },
    access: { canManageBrand: true, canManageBilling: true, canAttach: true },
    styles: {
      templates: { builtIns: [], mine: looks, defaultId: null },
      available: [],
      createRequirement: full ? { message: "Your plan keeps 3 looks.", requiredTier: "pro" } : null,
    },
  } as unknown as Detail;
}

/** Commands the test settles by hand, so a save can be held in flight. */
type Call = { kind: "create" | "update"; body: Record<string, unknown>; key?: string; settle: (outcome: "ok" | "fail") => void };
const calls: Call[] = [];

function brandApi(): BrandApiValue {
  const command = (kind: Call["kind"]) => (first: unknown, second: unknown) =>
    new Promise((resolve, reject) => {
      const body = (kind === "create" ? first : second) as Record<string, unknown>;
      calls.push({
        kind,
        body,
        key: kind === "create" ? (second as string) : undefined,
        settle: (outcome) =>
          outcome === "ok"
            ? resolve({ ...saved, ...body, id: kind === "create" ? "10000000-0000-4000-8000-000000000099" : (first as string), revision: 2, updatedAt: "2026-11-02T00:00:00.000Z" })
            : reject(new Error("Network error")),
      });
    });
  return {
    scope: { userId: "user_1", workspaceId: WORKSPACE },
    queries: {},
    mutations: { createTemplate: command("create"), updateTemplate: command("update"), setProfileMembership: mock(), updateProfile: mock() },
    queryClient: new QueryClient(),
    invalidate: async () => {},
    applyProfile: async () => {},
    applyLook: async () => {},
    createIntent: () => createIntent(),
  } as unknown as BrandApiValue;
}

let useStudioLooks: typeof import("./studio-looks").useStudioLooks;
let BrandApiContext: typeof import("../_components/brand-api").BrandApiContext;
let QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let root: Root;
let ctl: StudioLooks;
let api: BrandApiValue;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
    Element: browser.Element, Node: browser.Node, Event: browser.Event, MouseEvent: browser.MouseEvent, KeyboardEvent: browser.KeyboardEvent,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, sessionStorage: browser.sessionStorage,
    getComputedStyle: browser.getComputedStyle.bind(browser), matchMedia: browser.matchMedia.bind(browser),
    requestAnimationFrame: (cb: FrameRequestCallback) => browser.setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ useStudioLooks } = await import("./studio-looks"));
  ({ BrandApiContext } = await import("../_components/brand-api"));
  ({ QueryClientProvider } = await import("@tanstack/react-query"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
});

beforeEach(() => {
  api = brandApi();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  browser.document.body.replaceChildren();
  browser.sessionStorage.clear();
  calls.length = 0;
});
afterAll(() => browser.close());

function Probe({ data }: { data: Detail }) {
  ctl = useStudioLooks(data, undefined);
  return null;
}

async function mount(data: Detail) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await rerender(data);
}

async function rerender(data: Detail) {
  await act(async () => {
    root.render(
      <ChakraProvider value={system}>
        <QueryClientProvider client={api.queryClient}>
          <BrandApiContext.Provider value={api}>
            <Probe data={data} />
          </BrandApiContext.Provider>
        </QueryClientProvider>
      </ChakraProvider>,
    );
  });
}

/** Runs a step and lets React Query publish what it started (its notifications wait for a timer). */
const run = async (step: () => void) =>
  act(async () => {
    step();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const settle = async (call: Call | undefined, outcome: "ok" | "fail") => {
  if (!call) throw new Error("no command was sent");
  await act(async () => {
    call.settle(outcome);
    for (let tick = 0; tick < 10; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

/** A new look from the catalog, as the New look gallery makes it. */
async function newDraft() {
  const { draftFromCatalog } = await import("../_components/look-draft");
  const draft = draftFromCatalog(CAPTION_PRESETS[0]!, { primaryColor: "#102A43", secondaryColor: "#F0B429" });
  browser.sessionStorage.setItem(`narriflow:look-draft:${WORKSPACE}:${PROFILE}`, JSON.stringify({ templateId: null, savedRevision: null, input: draft.input }));
}

test("a brand's first look is one create: into the brand, as its default", async () => {
  await newDraft();
  await mount(detail());
  await run(() => ctl.save(false));
  expect(calls.map((call) => call.kind)).toEqual(["create"]);
  expect(calls[0]!.body).toMatchObject({ profileId: PROFILE, makeDefault: true });
  expect(api.mutations.setProfileMembership).not.toHaveBeenCalled();
  expect(api.mutations.updateProfile).not.toHaveBeenCalled();
  await settle(calls[0], "ok");
  expect(ctl.draft?.templateId).toBe("10000000-0000-4000-8000-000000000099");
}, 30_000);

test("a retry after a lost response replays the same create, even once the plan's last slot shows taken", async () => {
  await newDraft();
  await mount(detail());
  await run(() => ctl.save(false));
  await settle(calls[0], "fail");
  // The refetch shows the created look and a full plan; the draft's name now collides.
  await rerender(detail({ looks: [{ ...saved, name: CAPTION_PRESETS[0]!.name }], full: true }));
  expect(ctl.replayPending).toBe(true);
  await run(() => ctl.save(false));
  expect(calls).toHaveLength(2);
  expect(calls[1]!.body).toEqual(calls[0]!.body);
  expect(calls[1]!.key).toBe(calls[0]!.key!);
}, 30_000);

test("while a save is in flight the draft is read-only, so the response can't erase a newer edit", async () => {
  await mount(detail({ looks: [saved] }));
  await run(() => ctl.open(saved as never));
  await run(() => ctl.edit((input) => ({ ...input, name: "Bolder" })));
  await run(() => ctl.save(false));
  expect(ctl.saving).toBe(true);
  await run(() => ctl.edit((input) => ({ ...input, name: "Boldest" })));
  expect(ctl.draft?.input.name).toBe("Bolder");
  await settle(calls[0], "ok");
  expect(ctl.saving).toBe(false);
  expect(ctl.dirty).toBe(false);
  await run(() => ctl.edit((input) => ({ ...input, name: "Boldest" })));
  expect(ctl.draft?.input.name).toBe("Boldest");
}, 30_000);

test("an unsaved look comes back after leaving the page, and Discard drops it", async () => {
  await mount(detail({ looks: [saved] }));
  await run(() => ctl.open(saved as never));
  await run(() => ctl.edit((input) => ({ ...input, name: "Half done" })));
  expect(ctl.restored).toBe(false);
  await act(async () => root.unmount());

  await mount(detail({ looks: [saved] }));
  expect(ctl.restored).toBe(true);
  expect(ctl.editorOpen).toBe(true);
  expect(ctl.draft?.input.name).toBe("Half done");
  await run(() => ctl.discardRestored());
  expect(ctl.dirty).toBe(false);
  expect(browser.sessionStorage.getItem(`narriflow:look-draft:${WORKSPACE}:${PROFILE}`)).toBeNull();
}, 30_000);
