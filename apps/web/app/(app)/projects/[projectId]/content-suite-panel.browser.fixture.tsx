import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import type { ContentAsset, WrittenContent } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

/** The Repurpose tab with real React, Chakra, TanStack Query and API client against a fake transport. Run by `content-suite-panel.test.ts`. */
const browser = new Window({ url: "http://localhost:3000/projects/p1?tab=repurpose", width: 1200, height: 800 });
const projectId = "22222222-2222-4222-8222-222222222222";
const scope = { userId: "user_1", workspaceId: "33333333-3333-4333-8333-333333333333" };
const { ApiError } = await import("@narriflow/api-client");

const piece = (written: WrittenContent): ContentAsset => ({ id: "11111111-1111-4111-8111-111111111111", projectId, createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z", ...written });
const blog = piece({ type: "blog_post", content: { title: "Opening night", body: "He came early." } });
const letter = piece({ type: "newsletter", content: { subject: "A cold oven", preview: "", body: "It went cold at noon." } });

/** What the API has, what it answers to a POST, and every POST body it was sent. */
let stored: ContentAsset[] = [];
let answer: () => unknown = () => ({ assets: [], failed: [] });
let posted: unknown[] = [];
const transport = {
  scoped: () => ({
    baseUrl: "https://api.test",
    fetch: async (_url: unknown, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() !== "POST") return Response.json({ assets: stored });
      posted.push(JSON.parse(String(init!.body)));
      const body = await answer();
      if (body instanceof Error) throw body;
      return Response.json(body);
    },
  }),
};
const runtime = { transport, createIntent: () => ({ keyFor: () => "key", complete() {} }) };
mock.module("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope }));

let root: Root | null = null;
let render: () => Promise<HTMLElement>;

beforeAll(async () => {
  const names = ["document", "navigator", "location", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "FocusEvent", "PointerEvent", "MutationObserver", "ResizeObserver", "CSS"] as const;
  Object.assign(globalThis, Object.fromEntries(names.map((name) => [name, browser[name as keyof typeof browser]])), {
    window: browser,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(browser.performance.now()), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle as never),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { ContentSuitePanel } = await import("./content-suite-panel");
  render = async () => {
    const host = browser.document.createElement("div") as unknown as HTMLElement;
    browser.document.body.appendChild(host as never);
    root = createRoot(host);
    await act(async () => root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ChakraProvider value={system}>
          <ContentSuitePanel projectId={projectId} transcriptReady planRequirement={null} upgrade={null} canEdit />
        </ChakraProvider>
      </QueryClientProvider>,
    ));
    await settle();
    return browser.document.body as unknown as HTMLElement;
  };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  browser.document.body.replaceChildren();
  stored = [];
  posted = [];
});
afterAll(() => browser.happyDOM.close());

async function settle() {
  for (let round = 0; round < 6; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
}
/** The open tab's part of the page, without the styles Emotion leaves in it. */
function shown(page: HTMLElement, selector = '[role="tabpanel"][data-state="open"], [role="tabpanel"]:not([hidden])') {
  const copy = page.querySelector(selector)!.cloneNode(true) as HTMLElement;
  for (const style of copy.querySelectorAll("style")) style.remove();
  return copy.textContent ?? "";
}
async function press(page: HTMLElement, name: string, within = "button") {
  const button = [...page.querySelectorAll<HTMLElement>(within)].filter((element) => !element.closest("[hidden]")).find((element) => element.textContent?.trim().endsWith(name));
  if (!button) throw new Error(`No "${name}" button`);
  await act(async () => button.click());
  await settle();
}
async function type(page: HTMLElement, text: string) {
  const box = page.querySelector<HTMLTextAreaElement>('[role="tabpanel"]:not([hidden]) textarea:not([aria-hidden="true"])')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new browser.Event("input", { bubbles: true }) as never);
  });
}

test("generating asks for every format and says which one could not be written", async () => {
  answer = () => ({ assets: [blog, letter], failed: ["x_thread"] });
  const page = await render();
  await press(page, "Generate assets");
  expect(posted).toEqual([{ types: ["blog_post", "x_thread", "linkedin_post", "newsletter", "show_notes", "quote_cards"] }]);
  expect(shown(page)).toContain("Opening night");
  expect(shown(page, '[role="alert"]')).toContain("Could not write: X thread");
});

test("a rewrite sends its note, replaces that piece only and closes the form", async () => {
  stored = [blog, letter];
  answer = () => ({ assets: [piece({ type: "newsletter", content: { subject: "Shorter", preview: "", body: "It died." } })], failed: [] });
  const page = await render();
  await press(page, "Newsletter", '[role="tab"]');
  expect(shown(page)).toContain("A cold oven");
  await press(page, "Rewrite");
  await type(page, " make it shorter ");
  await press(page, "Rewrite", 'button[type="submit"]');
  expect(posted).toEqual([{ types: ["newsletter"], note: "make it shorter" }]);
  expect(shown(page)).toContain("It died.");
  expect(page.querySelector("textarea")).toBeNull();
  await press(page, "Blog post", '[role="tab"]');
  expect(shown(page)).toContain("He came early.");
});

test("a failed rewrite keeps the piece and the typed note", async () => {
  stored = [blog];
  answer = () => new ApiError({ code: "openai_rate_limited", status: 429, message: "Content generation is busy. Try again in a minute" });
  const page = await render();
  await press(page, "Rewrite");
  await type(page, "make it shorter");
  await press(page, "Rewrite", 'button[type="submit"]');
  expect(shown(page)).toContain("He came early.");
  expect(page.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("make it shorter");
  expect(shown(page, '[role="alert"]').length).toBeGreaterThan(10);
});

test("writing everything again asks first", async () => {
  stored = [blog];
  answer = () => ({ assets: [blog], failed: [] });
  const page = await render();
  await press(page, "Regenerate");
  expect(posted).toEqual([]);
  expect(shown(page, '[role="alertdialog"]')).toContain("This replaces all the pieces");
  await press(page, "Regenerate", '[role="alertdialog"] button');
  expect(posted).toHaveLength(1);
});
