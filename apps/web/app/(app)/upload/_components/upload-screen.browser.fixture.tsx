import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState, useSyncExternalStore } from "react";
import type { Root } from "react-dom/client";

/**
 * The import page reads its link once, so a new import must remount it, and
 * nothing else may: an unmount aborts a running upload. Real React, React Query
 * and resume decisions in happy-dom; the router, API reads and the form are fakes.
 */

const browser = new Window({ url: "http://localhost:3000/upload" });
let root: Root | null = null;

// The URL the router holds; replace() moves it like a navigation.
let query = "";
const listeners = new Set<() => void>();
const navigate = (next: string) => {
  query = next.replace(/^\/upload\??/, "");
  for (const listener of listeners) listener();
};
mock.module("next/navigation", () => ({
  useRouter: () => ({ replace: navigate, push: navigate, refresh() {} }),
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => query,
      ),
    ),
}));
mock.module("@/app/_components/api-provider", () => ({
  useApiRuntime: () => ({ transport: {} }),
  useWorkspaceScope: () => ({ workspaceId: "w1" }),
}));
// Project "draft" has a draft to resume; any other project has nothing to resume.
mock.module("@narriflow/api-client/ingest", () => ({
  createIngestActions: () => ({}),
  ingestConfigurationQueryOptions: () => ({
    queryKey: ["configuration"],
    queryFn: async () => ({ brandTemplates: [], brandProfiles: [], usageSummary: {}, recipes: [], youtubeImport: { available: true, deviceSetupAvailable: false, reason: null } }),
  }),
  linkResumeQueryOptions: ({ projectId }: { projectId: string }) => ({
    queryKey: ["resume", projectId],
    queryFn: async () => (projectId === "draft" ? { outcome: "resume", data: { projectId } } : { outcome: "restart" }),
  }),
}));
mock.module("../_lib/intake-context", () => ({ IntakeProvider: ({ children }: { children: unknown }) => children }));
mock.module("../loading", () => ({ default: () => <p data-loading="" /> }));

/** Every form the page mounted, with what it opened with. */
const forms: Array<{ resumed: string | null }> = [];
let commit: (projectId: string) => void = () => {};
mock.module("./upload-shell", () => ({
  UploadShell: (props: { resumeData: { projectId: string } | null }) => {
    useState(() => forms.push({ resumed: props.resumeData?.projectId ?? null }));
    // What the link flow's Commit does: mark its own project, then rewrite the link.
    const entry = require("../_lib/upload-entry") as { useMarkCommittedEntry?: () => (projectId: string) => void };
    const mark = entry.useMarkCommittedEntry?.() ?? (() => {});
    commit = (projectId) => {
      mark(projectId);
      navigate(`/upload?project=${projectId}`);
    };
    return null;
  },
}));

beforeAll(() => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
    Element: browser.Element, Node: browser.Node, getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  forms.length = 0;
});
afterAll(() => browser.close());

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
const go = async (next: string) => {
  await act(async () => navigate(next));
  await settle();
};

async function open(link: string) {
  query = link.replace(/^\/upload\??/, "");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { UploadScreen } = await import("./upload-screen");
  root = createRoot(browser.document.createElement("div") as unknown as HTMLElement);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ChakraProvider value={system}>
          <UploadScreen />
        </ChakraProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

test("Upload video instead opens a fresh import, and Back reopens the draft", async () => {
  await open("/upload?project=draft");
  expect(forms).toEqual([{ resumed: "draft" }]);
  await go("/upload");
  expect(forms).toEqual([{ resumed: "draft" }, { resumed: null }]);
  await go("/upload?project=draft");
  expect(forms).toEqual([{ resumed: "draft" }, { resumed: null }, { resumed: "draft" }]);
});

test("a query change that names no other import keeps the form and its upload", async () => {
  await open("/upload?mode=caption_only");
  await go("/upload?mode=caption_only&utm_source=mail");
  await go("/upload?source=rss");
  expect(forms).toHaveLength(1);
});

test("a draft with nothing to resume opens one fresh form, not one before the redirect and one after", async () => {
  await open("/upload?project=gone");
  expect(query).toBe("");
  expect(forms).toEqual([{ resumed: null }]);
});

test("Commit's own rewrite to its project keeps the form; leaving it and coming Back reopens that project", async () => {
  await open("/upload");
  await act(async () => commit("draft"));
  await settle();
  expect(forms).toHaveLength(1);
  await go("/upload");
  await go("/upload?project=draft");
  expect(forms).toEqual([{ resumed: null }, { resumed: null }, { resumed: "draft" }]);
});
