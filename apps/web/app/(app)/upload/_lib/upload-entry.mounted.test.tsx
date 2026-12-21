import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

/** The import page remounts its content for each new import it is sent to. Real React in happy-dom. */

const win = new Window({ url: "http://localhost:3000/upload" });
const GLOBALS = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true } as Record<string, unknown>;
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

test("a failed import's link to a fresh upload remounts the page; Commit's rewrite does not", async () => {
  const { act, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useEntryGeneration } = await import("./upload-entry");
  let mounts = 0;
  function Content() {
    useState(() => mounts++);
    return null;
  }
  function Page({ query }: { query: string }) {
    return <Content key={useEntryGeneration(query)} />;
  }
  const root = createRoot(win.document.createElement("div") as unknown as HTMLElement);
  await act(async () => root.render(<Page query="" />));
  await act(async () => root.render(<Page query="project=p1" />));
  expect(mounts).toBe(1);
  await act(async () => root.render(<Page query="" />));
  expect(mounts).toBe(2);
  await act(async () => root.unmount());
});
