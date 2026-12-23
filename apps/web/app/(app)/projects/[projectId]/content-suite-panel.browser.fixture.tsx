import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import type { ContentAsset, WrittenContent } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

/** The Repurpose tab with real React, Chakra, TanStack Query and API client against a fake transport. Run by `content-suite-panel.test.ts`. */
const browser = new Window({ url: "http://localhost:3000/projects/p1?tab=repurpose", width: 1200, height: 800 });
const projectId = "22222222-2222-4222-8222-222222222222";
const scope = { userId: "user_1", workspaceId: "33333333-3333-4333-8333-333333333333" };
const { ApiError, scopedKey } = await import("@narriflow/api-client");

const piece = (written: WrittenContent): ContentAsset => ({ id: "11111111-1111-4111-8111-111111111111", projectId, createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z", ...written });
const blog = piece({ type: "blog_post", content: { title: "Opening night", body: "He came early." } });
const letter = piece({ type: "newsletter", content: { subject: "A cold oven", preview: "", body: "It went cold at noon." } });

/** What the API has, what it answers to a POST, and every POST body it was sent. */
let stored: ContentAsset[] | Error = [];
let answer: () => unknown = () => ({ assets: [], failed: [], credits: 0 });
let posted: unknown[] = [];
/** Holds a read up after it has seen the stored pieces. */
let reading: (signal?: AbortSignal | null) => Promise<void> = async () => {};
/** What the browser does when its tab is shown again after a while. */
let returnToTab: () => Promise<void> = async () => {};
/** Whether the balance the credits menu shows is out of date. */
let balanceStale: () => boolean = () => false;
const six = ["blog_post", "x_thread", "linkedin_post", "newsletter", "show_notes", "quote_cards"];
const transport = {
  scoped: () => ({
    baseUrl: "https://api.test",
    fetch: async (_url: unknown, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() !== "POST") {
        const read = stored;
        await reading(init?.signal);
        if (read instanceof Error) throw read;
        return Response.json({ assets: read });
      }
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
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const balance = scopedKey(scope, "workspace", "usage");
    client.setQueryData(balance, {});
    returnToTab = async () => {
      await act(async () => void client.refetchQueries({ queryKey: scopedKey(scope, "projects", "content-suite", projectId), exact: true }));
      await settle();
    };
    balanceStale = () => client.getQueryState(balance)!.isInvalidated;
    await act(async () => root!.render(
      <QueryClientProvider client={client}>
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
  reading = async () => {};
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
/** A yes or no: a failed assertion on an element prints the whole page, for minutes. */
const formOpen = (page: HTMLElement) => page.querySelector("textarea") !== null;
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

test("generating names its price, asks for every format and says what a failed one took off", async () => {
  answer = () => ({ assets: [blog, letter], failed: ["x_thread"], credits: 4 });
  const page = await render();
  expect(balanceStale()).toBe(false);
  expect(page.textContent).toContain("If a format fails, you pay 1 credit less.");
  await press(page, "Generate all six · 5 credits");
  expect(posted).toEqual([{ types: six, replaces: {} }]);
  expect(shown(page)).toContain("Opening night");
  expect(shown(page, '[role="alert"]')).toContain("Could not write: X thread. You were charged 4 credits instead of 5. Open it to try again for 1 credit.");
  expect(balanceStale()).toBe(true);
  await press(page, "X thread", '[role="tab"]');
  await press(page, "Write it · 1 credit");
  expect(posted[1]).toEqual({ types: ["x_thread"], replaces: { blog_post: blog.updatedAt, newsletter: letter.updatedAt } });
});

test("a rewrite sends its note, replaces that piece only and closes the form", async () => {
  stored = [blog, letter];
  const shorter = { ...piece({ type: "newsletter", content: { subject: "Shorter", preview: "", body: "It died." } }), updatedAt: "2026-12-24T11:00:00.000Z" };
  answer = () => ({ assets: [shorter], failed: [], credits: 1 });
  const page = await render();
  await press(page, "Newsletter", '[role="tab"]');
  expect(shown(page)).toContain("A cold oven");
  await press(page, "Rewrite");
  await type(page, " make it shorter ");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(posted).toEqual([{ types: ["newsletter"], note: "make it shorter", replaces: { blog_post: blog.updatedAt, newsletter: letter.updatedAt } }]);
  expect(shown(page)).toContain("It died.");
  expect(formOpen(page)).toBe(false);
  // The next request replaces the piece now on the screen, not the one before it.
  await press(page, "Rewrite");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(posted[1]).toMatchObject({ replaces: { newsletter: shorter.updatedAt } });
  await press(page, "Blog post", '[role="tab"]');
  expect(shown(page)).toContain("He came early.");
});

test("a failed rewrite keeps the piece and the typed note", async () => {
  stored = [blog];
  answer = () => new ApiError({ code: "openai_rate_limited", status: 429, message: "Content generation is busy. Try again in a minute" });
  const page = await render();
  await press(page, "Rewrite");
  await type(page, "make it shorter");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(shown(page)).toContain("He came early.");
  expect(page.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("make it shorter");
  expect(shown(page, '[role="alert"]').length).toBeGreaterThan(10);
});

test("after a lost answer the new piece shows, and the old note can't be sent against it", async () => {
  stored = [blog];
  answer = () => {
    stored = [{ ...blog, updatedAt: "2026-12-24T11:00:00.000Z", content: { title: "Opening night", body: "Early." } } as ContentAsset];
    return new TypeError("connection reset");
  };
  const page = await render();
  await press(page, "Rewrite");
  await type(page, "make it shorter");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(shown(page)).toContain("Early.");
  expect(formOpen(page)).toBe(false);
  expect(shown(page, '[role="alert"]')).toContain("The connection was lost while writing.");
  expect(posted).toHaveLength(1);
});

test("a read that began before the pieces were saved doesn't put the old ones back", async () => {
  stored = [blog];
  const page = await render();
  let finishRead = () => {};
  reading = (signal) => new Promise((resolve, reject) => {
    finishRead = resolve;
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  await returnToTab();
  answer = () => ({ assets: [{ ...blog, updatedAt: "2026-12-24T11:00:00.000Z", content: { title: "Opening night", body: "Written again." } }], failed: [], credits: 1 });
  await press(page, "Rewrite");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  finishRead();
  await settle();
  expect(shown(page)).toContain("Written again.");
});

test("a refusal for lack of credits brings the balance up to date", async () => {
  stored = [blog];
  answer = () => new ApiError({ code: "credits_exhausted", status: 402, message: "Rewriting this piece needs 1 credit, but the workspace has 0 of 300 Creator credits left this month." });
  const page = await render();
  await press(page, "Rewrite");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(shown(page, '[role="alert"]')).toContain("0 of 300 Creator credits left");
  expect(balanceStale()).toBe(true);
});

test("writing everything again asks first", async () => {
  stored = [blog];
  answer = () => ({ assets: [blog], failed: [], credits: 5 });
  const page = await render();
  await press(page, "Regenerate · 5 credits");
  expect(posted).toEqual([]);
  expect(shown(page, '[role="alertdialog"]')).toContain("writes all six formats again for 5 credits");
  await press(page, "Regenerate · 5 credits", '[role="alertdialog"] button');
  expect(posted).toEqual([{ types: six, replaces: { blog_post: blog.updatedAt } }]);
});

test("when someone else changed the pieces, theirs appear and nothing was charged", async () => {
  stored = [blog];
  const refusal = "These pieces changed since you opened them, so nothing was written or charged. Read the new ones first";
  answer = () => {
    stored = [{ ...piece({ type: "blog_post", content: { title: "Opening night", body: "A teammate wrote this." } }), updatedAt: "2026-12-24T11:00:00.000Z" }];
    return new ApiError({ code: "content_changed", status: 409, message: refusal });
  };
  const page = await render();
  await press(page, "Rewrite");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(shown(page, '[role="alert"]')).toContain(refusal);
  expect(shown(page)).toContain("A teammate wrote this.");
});

test("when the changed pieces can't be read either, nothing can be sent until they are", async () => {
  stored = [blog];
  answer = () => {
    stored = new Error("offline");
    return new ApiError({ code: "content_changed", status: 409, message: "These pieces changed since you opened them" });
  };
  const page = await render();
  await press(page, "Rewrite");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(shown(page, '[role="alert"]')).toContain("These pieces changed since you opened them");
  expect(shown(page)).toContain("He came early.");
  expect(page.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  const theirs = { ...piece({ type: "blog_post", content: { title: "Opening night", body: "A teammate wrote this." } }), updatedAt: "2026-12-24T11:00:00.000Z" };
  stored = [theirs];
  answer = () => ({ assets: [theirs], failed: [], credits: 1 });
  await press(page, "Load it again");
  expect(shown(page)).toContain("A teammate wrote this.");
  await press(page, "Rewrite");
  await press(page, "Rewrite · 1 credit", 'button[type="submit"]');
  expect(posted[1]).toMatchObject({ replaces: { blog_post: theirs.updatedAt } });
});

test("nothing can be written until the pieces have loaded, and they can be asked for again", async () => {
  stored = new Error("offline");
  const page = await render();
  const generate = () => [...page.querySelectorAll<HTMLButtonElement>("button")].find((button) => /5 credits$/.test(button.textContent ?? ""))!;
  expect(shown(page, '[role="alert"]')).toContain("Could not load repurposed content.");
  expect(generate().disabled).toBe(true);
  stored = [blog];
  await press(page, "Load it again");
  expect(shown(page)).toContain("He came early.");
  expect(generate().disabled).toBe(false);
});
