import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { Window } from "happy-dom";
import type { LayoutTrack } from "./layout-menu-model";

/** A marker click, mounted: it selects by the seam's matched record key (so a boundary shift keeps the selection) and opens the tool. */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver"] as const;
const saved = new Map<string, unknown>();
let win: Window;

const calls = { selected: [] as number[], tools: [] as unknown[] };
let track: LayoutTrack;
mock.module("../studio-shell", () => ({
  useStudio: () => ({
    layoutTrack: track,
    seekTo: () => undefined,
    selectSeam: (key: number) => calls.selected.push(key),
    openTool: (tool: unknown) => calls.tools.push(tool),
    selectedSeamSourceMs: null,
    playbackClock: { getSnapshot: () => 0, getServerSnapshot: () => 0, subscribe: () => () => undefined },
  }),
}));

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
  }
  saved.set("IS_REACT_ACT_ENVIRONMENT", (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT);
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

function seam(ms: number, extra: Partial<CompositionSeam> = {}): CompositionSeam {
  return {
    sourceMs: ms,
    editedSec: ms / 1000,
    compositionSec: ms / 1000,
    kind: "cut",
    leftSec: 5,
    rightSec: 5,
    eligible: true,
    blockedBy: null,
    maxDurationSec: 2.5,
    record: null,
    transition: null,
    ...extra,
  };
}

async function click(seams: CompositionSeam[]) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { LayoutLane } = await import("./layout-lane");
  calls.selected.length = 0;
  calls.tools.length = 0;
  track = { aspect: "9:16", evidenceStatus: "available", scenes: [], seams };
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  flushSync(() => root.render(React.createElement(ChakraProvider, { value: system }, React.createElement(LayoutLane, { left: 0, top: 0, width: 900, pxPerSec: 10 }))));
  const marker = host.querySelector("[data-seam-marker]") as unknown as HTMLElement;
  flushSync(() => marker.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  root.unmount();
  host.remove();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("a seam marker's click", () => {
  test("selects a seam with a matched record by the record's key, and opens the Transitions tool", async () => {
    await click([seam(10_000, { record: { sourceMs: 10_040, type: "blur", durationSec: 0.5 }, transition: { type: "blur", durationSec: 0.5, source: "manual" } })]);
    expect(calls.selected).toEqual([10_040]);
    expect(calls.tools).toEqual(["transitions"]);
  });

  test("selects a seam without a record by its own key", async () => {
    await click([seam(10_000)]);
    expect(calls.selected).toEqual([10_000]);
  });
});
