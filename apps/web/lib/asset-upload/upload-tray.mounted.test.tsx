import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { AssetUploadContextValue } from "./asset-upload-provider";
import type { UploadItem } from "./upload-engine";
import { FINISHED_LINGER_MS } from "./upload-tray";

/** The tray's states, mounted with real React and Chakra in happy-dom, against a fake upload context. */

const win = new Window({ url: "http://localhost:3000/asset-library" });
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  getComputedStyle: win.getComputedStyle.bind(win),
  IS_REACT_ACT_ENVIRONMENT: true,
} as Record<string, unknown>;
const saved = new Map<string, unknown>();

beforeAll(() => {
  for (const [key, value] of Object.entries(GLOBALS)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
});
afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

const SCOPE = { userId: "u1", workspaceId: "w1" };

function item(overrides: Partial<UploadItem> & Pick<UploadItem, "id" | "phase">): UploadItem {
  return {
    name: `${overrides.id}.png`,
    sizeBytes: 10,
    kind: "image",
    section: "media",
    scope: SCOPE,
    progress: 0,
    message: null,
    canCancel: overrides.phase === "preparing" || overrides.phase === "uploading",
    canRetry: false,
    canCheckAgain: overrides.phase === "stalled",
    asset: null,
    ...overrides,
  };
}

async function mount() {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { AssetUploadContext } = await import("./asset-upload-provider");
  const { UploadTray } = await import("./upload-tray");

  const actions: string[] = [];
  const base: Omit<AssetUploadContextValue, "uploads"> = {
    addFiles: () => [],
    cancel: (id) => actions.push(`cancel:${id}`),
    retry: (id) => actions.push(`retry:${id}`),
    checkAgain: (id) => actions.push(`check:${id}`),
    dismiss: (id) => actions.push(`dismiss:${id}`),
    onReady: () => () => {},
    openUpgrade: (tier) => actions.push(`upgrade:${tier}`),
  };
  const container = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.appendChild(container as unknown as never);
  const root = createRoot(container);
  const render = (uploads: readonly UploadItem[], lingerMs?: number, hidden = false) =>
    act(async () =>
      root.render(
        <ChakraProvider value={system}>
          <AssetUploadContext.Provider value={{ ...base, uploads }}>
            <UploadTray {...(lingerMs === undefined ? {} : { lingerMs })} hidden={hidden} />
          </AssetUploadContext.Provider>
        </ChakraProvider>,
      ),
    );
  const text = () => container.textContent ?? "";
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (entry) => entry.getAttribute("aria-label") === name || entry.textContent?.trim() === name,
    ) as HTMLButtonElement | undefined;
  const click = (name: string) =>
    act(async () => {
      const target = button(name);
      if (!target) throw new Error(`No button ${name}`);
      target.click();
    });
  const toggle = () =>
    act(async () => {
      const header = container.querySelector("button[aria-expanded]") as HTMLButtonElement | null;
      if (!header) throw new Error("No tray header");
      header.click();
    });
  const unmount = () => act(async () => root.unmount());
  return { act, render, text, button, click, toggle, unmount, actions, container };
}

describe("UploadTray", () => {
  test("is hidden with no uploads", async () => {
    const tray = await mount();
    await tray.render([]);
    expect(tray.container.querySelector("section")).toBeNull();
    await tray.unmount();
  });

  test("collapsed: one line, announced politely, with one bar; expanded: a row per file with its state and actions", async () => {
    const tray = await mount();
    await tray.render([
      item({ id: "a", phase: "preparing" }),
      item({ id: "b", phase: "uploading", progress: 0.42 }),
      item({ id: "c", phase: "checking" }),
    ]);
    const status = tray.container.querySelector('[role="status"]');
    expect(status?.textContent).toBe("Uploading 3 files");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(tray.container.querySelectorAll('[role="progressbar"]').length).toBe(1);
    expect(tray.text()).not.toContain("a.png");

    expect(tray.container.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
    await tray.toggle();
    expect(tray.container.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
    expect(tray.text()).toContain("Preparing…");
    expect(tray.text()).toContain("Uploading… 42%");
    expect(tray.text()).toContain("Checking…");
    expect(tray.button("Cancel a.png")).toBeDefined();
    expect(tray.button("Cancel b.png")).toBeDefined();
    expect(tray.button("Cancel c.png")).toBeUndefined();
    await tray.click("Cancel b.png");
    expect(tray.actions).toEqual(["cancel:b"]);
    await tray.unmount();
  });

  test("failed, stalled and duplicate rows offer what can be done next", async () => {
    const tray = await mount();
    await tray.render([
      item({
        id: "full",
        phase: "failed",
        message: { title: "Your library is full", description: "Delete files or upgrade.", upgradeTier: "business" },
      }),
      item({
        id: "net",
        phase: "failed",
        canRetry: true,
        message: { title: "Upload interrupted", description: "Check your connection and try again." },
      }),
      item({ id: "slow", phase: "stalled" }),
      item({ id: "dup", phase: "duplicate" }),
    ]);
    expect(tray.container.querySelector('[role="status"]')?.textContent).toBe("2 uploads failed");
    await tray.toggle();
    expect(tray.text()).toContain("Your library is full");
    expect(tray.text()).toContain("Delete files or upgrade.");
    expect(tray.text()).toContain("Still checking…");
    expect(tray.text()).toContain("Already in your library");
    await tray.click("Upgrade");
    await tray.click("Try again");
    await tray.click("Check again");
    await tray.click("Dismiss full.png");
    expect(tray.actions).toEqual(["upgrade:business", "retry:net", "check:slow", "dismiss:full"]);
    await tray.unmount();
  });

  test("all done: \"Uploads finished\", then the finished files leave after a moment (4 s in the app)", async () => {
    expect(FINISHED_LINGER_MS).toBe(4_000);
    const tray = await mount();
    await tray.render([item({ id: "a", phase: "ready" }), item({ id: "b", phase: "duplicate" })], 200);
    expect(tray.container.querySelector('[role="status"]')?.textContent).toBe("Uploads finished");
    expect(tray.container.querySelectorAll('[role="progressbar"]').length).toBe(0);
    await tray.act(async () => Bun.sleep(150));
    expect(tray.actions).toEqual([]);
    await tray.act(async () => Bun.sleep(100));
    expect(tray.actions).toEqual(["dismiss:a", "dismiss:b"]);
    await tray.unmount();
  });

  test("hidden (the Asset library shows progress on its tiles): draws nothing, still clears finished files", async () => {
    const tray = await mount();
    await tray.render([item({ id: "a", phase: "uploading", progress: 0.3 })], 100, true);
    expect(tray.container.querySelector("section")).toBeNull();
    await tray.render([item({ id: "a", phase: "ready" })], 100, true);
    expect(tray.container.querySelector("section")).toBeNull();
    await tray.act(async () => Bun.sleep(150));
    expect(tray.actions).toEqual(["dismiss:a"]);
    await tray.unmount();
  });

  test("finished files wait while another file is still moving", async () => {
    const tray = await mount();
    await tray.render([item({ id: "a", phase: "ready" }), item({ id: "b", phase: "uploading", progress: 0.5 })], 100);
    expect(tray.container.querySelector('[role="status"]')?.textContent).toBe("Uploading 1 file");
    await tray.act(async () => Bun.sleep(250));
    expect(tray.actions).toEqual([]);
    await tray.unmount();
  });
});
