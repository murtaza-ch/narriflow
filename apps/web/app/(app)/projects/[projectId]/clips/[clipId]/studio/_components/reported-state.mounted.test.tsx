import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { plainDataEqual } from "./reported-state";

/**
 * Sol's live re-checks (ticket 34, rounds 6 and 7): holding an arrow key on a Background or Caption Size slider threw
 * React #185 after about 26 steps. Each step is a synchronous commit (the slider flushes its change), every edit
 * rebuilds the composition plan, and the preview reported what the plan derived back to the shell from a passive
 * effect. That queued a Default-priority render, and while one is queued React counts every following step as a
 * nested update. Real React, happy-dom.
 */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver"] as const;
const saved = new Map<string, unknown>();
let win: Window;

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
  }
});

afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

type Layers = readonly { readonly id: string; readonly words: readonly { readonly text: string }[] }[];
const NO_LAYERS: Layers = [];

/**
 * Sixty slider steps in one task, each committed synchronously, while a child reports what the step derived: the same
 * captions as new objects ("equal"), or captions the step changed, as Caption Size does ("changing").
 */
async function stepSixtyTimes(
  reportedState: "useReportedState" | "useState",
  { report: reportKind = "equal", effect = "layout" }: { report?: "equal" | "changing"; effect?: "layout" | "passive" } = {},
) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { useReportedState } = await import("./reported-state");
  const errors: unknown[] = [];
  let step: () => void = () => {};
  let reportedRenders = 0;

  function Preview({ value, report }: { value: number; report: (layers: Layers) => void }) {
    // A rebuilt plan: same captions, new objects.
    const layers = React.useMemo<Layers>(
      () => [{ id: "cue-0", words: [{ text: reportKind === "changing" ? `size ${value}` : "same" }] }],
      [value],
    );
    (effect === "layout" ? React.useLayoutEffect : React.useEffect)(() => report(layers), [layers, report]);
    return null;
  }
  function Shell() {
    const [value, setValue] = React.useState(0);
    step = () => setValue((previous) => previous + 1);
    const [plain, setPlain] = React.useState<Layers>(NO_LAYERS);
    const reportPlain = React.useCallback((layers: Layers) => setPlain(layers), []);
    const [stable, reportStable] = useReportedState<Layers>(NO_LAYERS, plainDataEqual);
    const reported = reportedState === "useReportedState" ? stable : plain;
    React.useMemo(() => {
      reportedRenders += 1;
    }, [reported]);
    return React.createElement(Preview, { value, report: reportedState === "useReportedState" ? reportStable : reportPlain });
  }

  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
  flushSync(() => root.render(React.createElement(Shell)));
  for (let index = 0; index < 60 && errors.length === 0; index += 1) {
    try {
      flushSync(step);
    } catch (error) {
      errors.push(error);
    }
  }
  root.unmount();
  host.remove();
  // React's scheduled work runs in later tasks: let it finish while happy-dom is still installed.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { errors, reportedRenders };
}

describe("what the preview reports to the shell", () => {
  test("a report from a passive effect overflows React's nested-update limit, even through useReportedState once it changes (the harness reproduces the bug)", async () => {
    expect(String((await stepSixtyTimes("useState", { effect: "passive" })).errors[0])).toContain("Maximum update depth exceeded");
    expect(String((await stepSixtyTimes("useReportedState", { report: "changing", effect: "passive" })).errors[0])).toContain(
      "Maximum update depth exceeded",
    );
  });

  test("an unchanged report schedules nothing", async () => {
    const { errors, reportedRenders } = await stepSixtyTimes("useReportedState");
    expect(errors).toEqual([]);
    // The first report (the mounted layers) is the only change.
    expect(reportedRenders).toBe(2);
  });

  test("a changing report from a layout effect commits every step cleanly", async () => {
    const { errors, reportedRenders } = await stepSixtyTimes("useReportedState", { report: "changing" });
    expect(errors).toEqual([]);
    // The mounted layers, then one report per step.
    expect(reportedRenders).toBe(62);
  });
});

describe("plainDataEqual", () => {
  test("compares primitives, arrays and plain objects all the way down", () => {
    expect(plainDataEqual({ a: [1, { b: "x" }], c: null }, { a: [1, { b: "x" }], c: null })).toBe(true);
    expect(plainDataEqual({ a: [1, { b: "x" }] }, { a: [1, { b: "y" }] })).toBe(false);
    expect(plainDataEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(plainDataEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(plainDataEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(plainDataEqual([], {})).toBe(false);
    expect(plainDataEqual(Number.NaN, Number.NaN)).toBe(true);
  });

  test("anything that is not plain data compares by identity", () => {
    const run = () => {};
    expect(plainDataEqual({ run }, { run })).toBe(true);
    expect(plainDataEqual({ run }, { run: () => {} })).toBe(false);
    expect(plainDataEqual(new Date(0), new Date(0))).toBe(false);
  });
});
