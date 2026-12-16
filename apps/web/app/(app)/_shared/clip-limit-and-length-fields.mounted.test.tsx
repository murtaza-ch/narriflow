import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ContentPack } from "@narriflow/validators";

/** The two controls as a person uses them: real React, Chakra and Zag in happy-dom. */

const win = new Window({ url: "http://localhost:3000/upload" });
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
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

async function mountFields(initial: Pick<ContentPack, "maxClips" | "clipLengthRanges">, videoSec: number | null = null) {
  const { act, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { ClipLengthField, ClipLimitField } = await import("./clip-limit-and-length-fields");
  const current = { ...initial };
  function Fields() {
    const [maxClips, setMaxClips] = useState(initial.maxClips);
    const [ranges, setRanges] = useState(initial.clipLengthRanges);
    Object.assign(current, { maxClips, clipLengthRanges: ranges });
    return (
      <>
        <ClipLimitField value={maxClips} onChange={setMaxClips} />
        <ClipLengthField value={ranges} onChange={setRanges} videoSec={videoSec} />
      </>
    );
  }
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <ChakraProvider value={system}>
        <Fields />
      </ChakraProvider>,
    ),
  );
  const chips = () => [...host.querySelectorAll('[role="group"] button')] as unknown as HTMLButtonElement[];
  const input = () => host.querySelector('input[aria-label="Most clips to make"]') as unknown as HTMLInputElement | null;
  return {
    current,
    input,
    text: () => host.textContent,
    chips: () => chips().map((chip) => chip.textContent),
    pressed: () => chips().filter((chip) => chip.getAttribute("aria-pressed") === "true").map((chip) => chip.textContent),
    press: (label: string) => act(async () => chips().find((chip) => chip.textContent === label)!.click()),
    type: (text: string) =>
      act(async () => {
        const field = input()!;
        field.focus();
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(field, text);
        field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
      }),
    blur: () => act(async () => input()!.blur()),
    /** The field's text once it settles: Zag writes it some frames after the value changes. */
    shows: async (text: string) => {
      for (let tries = 0; tries < 100 && input()?.value !== text; tries += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(input()?.value).toBe(text);
    },
    unmount: () => act(async () => root.unmount()),
  };
}

test("picking lengths turns Auto off, and clearing the last one turns it back on", async () => {
  const view = await mountFields({ maxClips: null, clipLengthRanges: ["auto"] });
  expect(view.pressed()).toEqual(["Auto"]);
  await view.press("60–89s");
  await view.press("<30s");
  expect(view.pressed()).toEqual(["<30s", "60–89s"]);
  expect(view.current.clipLengthRanges).toEqual(["under_30s", "60_to_89s"]);
  await view.press("<30s");
  await view.press("60–89s");
  expect(view.pressed()).toEqual(["Auto"]);
  await view.unmount();
});

test("a short video offers only the lengths it has room for", async () => {
  const view = await mountFields({ maxClips: null, clipLengthRanges: ["auto"] }, 75);
  expect(view.chips()).toEqual(["Auto", "<30s", "30–59s", "60–89s"]);
  await view.unmount();
});

test("chosen lengths the video can't hold are hidden, kept, and said so only when none fits", async () => {
  const tooShort = "The video, or the part of it you chose, is too short for these clip lengths. Choose Auto or a shorter length. Clips of 3 to 5 minutes need 6 minutes of video, 5 to 10 need 10, and 10 to 15 need 20.";
  const view = await mountFields({ maxClips: null, clipLengthRanges: ["60_to_89s", "3_to_5m"] }, 45);
  expect(view.chips()).toEqual(["Auto", "<30s", "30–59s"]);
  expect(view.pressed()).toEqual([]);
  expect(view.text()).toContain(tooShort);
  await view.press("30–59s");
  expect(view.pressed()).toEqual(["30–59s"]);
  expect(view.text()).not.toContain(tooShort);
  // A longer part of the video brings these two back.
  expect(view.current.clipLengthRanges).toEqual(["30_to_59s", "60_to_89s", "3_to_5m"]);
  await view.press("Auto");
  expect(view.current.clipLengthRanges).toEqual(["auto"]);
  await view.unmount();
});

test("a custom limit is typed freely, capped at 100, and an unfinished one leaves the last valid limit", async () => {
  const view = await mountFields({ maxClips: 25, clipLengthRanges: ["auto"] });
  await view.shows("25");
  await view.type("");
  expect(view.current.maxClips).toBe(25);
  await view.type("7");
  expect(view.current.maxClips).toBe(7);
  // A number the list also has doesn't close the field mid-typing.
  await view.type("10");
  expect(view.current.maxClips).toBe(10);
  expect(view.input()).not.toBeNull();
  await view.type("250");
  expect(view.current.maxClips).toBe(100);
  await view.shows("100");
  await view.type("0");
  await view.shows("0");
  expect(view.current.maxClips).toBe(100);
  await view.blur();
  await view.shows("100");
  await view.unmount();
});

test("a limit the list has shows no number field", async () => {
  const view = await mountFields({ maxClips: 10, clipLengthRanges: ["auto"] });
  expect(view.input()).toBeNull();
  await view.unmount();
});
