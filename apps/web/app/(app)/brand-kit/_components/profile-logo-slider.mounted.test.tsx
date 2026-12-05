import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { BrandProfileUpdateInput, BrandVisualIdentity } from "@narriflow/validators";

/**
 * Zag ends a slider change on every arrow key, so each step used to be its own PATCH. Key steps now
 * settle into one write; a pointer release still writes at once. Real React, Chakra, Zag and write queue
 * in happy-dom.
 */

const win = new Window({ url: "http://localhost:3000/brand-kit/p1" });
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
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

const logo = { storageKey: "workspaces/w/brand-logos/k.png", position: "bot-right" as const, opacity: 80, scalePct: 15 };
const identity: BrandVisualIdentity = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null, logo };

async function mountSizeSlider() {
  const { act, useSyncExternalStore } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { LogoSlider } = await import("./profile-logo");
  const { ProfileWriteQueue } = await import("./profile-write-queue");
  const sent: BrandProfileUpdateInput[] = [];
  let revision = 1;
  const queue = new ProfileWriteQueue({ revision, identity }, {
    send: async (body) => {
      sent.push(body);
      revision += 1;
      return { revision, identity: body.identity ?? identity };
    },
    onFailure: () => {},
  });
  const size = (scalePct: number) => (current: BrandVisualIdentity) => ({ ...current, logo: { ...logo, ...current.logo, scalePct } });
  // Like the editor: the slider reads the queue's view through `useSyncExternalStore`.
  function SizeSlider() {
    const view = useSyncExternalStore(queue.subscribe, () => queue.view());
    return (
      <LogoSlider
        label="Size"
        min={5}
        max={40}
        value={view.identity.logo?.scalePct ?? 15}
        onPreview={(value) => void queue.editIdentity(size(value), { commit: false, key: "logo-size" })}
        onCommit={(value, delayMs) => queue.settleIdentity(size(value), { key: "logo-size", delayMs })}
      />
    );
  }
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <ChakraProvider value={system}>
        <SizeSlider />
      </ChakraProvider>,
    ),
  );
  const thumb = host.querySelector('[role="slider"]') as unknown as HTMLElement;
  // Zag steps only a focused thumb.
  await act(async () => thumb.focus());
  return {
    act,
    sent,
    press: (key: string) => act(async () => {
      thumb.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event);
    }),
    /** A press and release on the track (happy-dom has no layout, so it lands on an end of the range). */
    click: async () => {
      const control = host.querySelector('[data-part="control"]') as unknown as HTMLElement;
      const init = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: 0, clientY: 0 };
      await act(async () => {
        control.dispatchEvent(new win.PointerEvent("pointerdown", init) as unknown as Event);
      });
      // Zag starts tracking the release once it has entered dragging.
      await act(async () => {
        win.document.dispatchEvent(new win.PointerEvent("pointerup", init) as unknown as Event);
      });
    },
    unmount: () => act(async () => root.unmount()),
  };
}

test("arrow-key steps on a logo slider become one write of the last value", async () => {
  const view = await mountSizeSlider();
  expect(view.sent).toHaveLength(0);
  await view.press("ArrowRight");
  await view.press("ArrowRight");
  await view.press("ArrowRight");
  await view.act(async () => Bun.sleep(50));
  expect(view.sent).toHaveLength(0);
  await view.act(async () => Bun.sleep(450));
  expect(view.sent).toHaveLength(1);
  expect(view.sent[0]?.identity?.logo?.scalePct).toBe(18);
  await view.unmount();
});

test("a pointer release writes at once and replaces a key step still settling", async () => {
  const view = await mountSizeSlider();
  await view.press("ArrowRight");
  await view.click();
  await view.act(async () => Bun.sleep(20));
  expect(view.sent).toHaveLength(1);
  const released = view.sent[0]?.identity?.logo?.scalePct;
  expect(released).not.toBe(16);
  // The key step's timer was replaced: nothing else is written.
  await view.act(async () => Bun.sleep(450));
  expect(view.sent).toHaveLength(1);
  await view.unmount();
});
