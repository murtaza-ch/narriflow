import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { CompositionTextLayerValue } from "@narriflow/composition-plan";
import { studioTextLayerSchema } from "@narriflow/validators";

/**
 * A gesture starts from where the plan draws a layer, not the stored place. A default title over a Gameplay opening is
 * stored at Top (12%) and drawn hanging from the cam/game seam (top edge at 30%, `positionYEdge: "top"`): a move or nudge
 * starts from its drawn frame's centre and commits an ordinary centred place, so the box follows the pointer exactly; a
 * resize commits no place and keeps it hanging. Real React, Chakra and the Text Layer layout in happy-dom.
 */

const win = new Window({ url: "http://localhost:3000/" });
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
  // The painter listens for font loads; happy-dom has no FontFaceSet.
  Object.defineProperty(win.document, "fonts", { value: { addEventListener() {}, removeEventListener() {} } });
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

const CANVAS = { width: 1080, height: 1920 };
const SEAM_PX = 576;
/** The plan's value for a default title over a Gameplay opening: stored at 12, drawn with its top edge at 30. */
const seamTitle = (text = "A title"): CompositionTextLayerValue => ({
  ...studioTextLayerSchema.parse({ id: "t", role: "title", text, startSec: 0, endSec: 5 }),
  positionY: 30,
  positionYEdge: "top",
});

async function mountCanvas(initial: CompositionTextLayerValue) {
  const { act, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { TextLayerCanvas } = await import("./text-layer-canvas");
  const commits: { id: string; patch: Record<string, unknown>; gesture: string }[] = [];
  /** Nudges and burst ends in order; a nudge stores its place as the Studio does (the plan then draws it centred). */
  const nudges: ({ positionX: number; positionY: number } | "end")[] = [];
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const clock = { getSnapshot: () => 1, subscribe: () => () => undefined };
  function Harness() {
    const [layer, setLayer] = useState(initial);
    return (
      <ChakraProvider value={system}>
        <TextLayerCanvas
          entries={[{ key: "t", layer, window: { fromMs: 0, toMs: 5000 } }]}
          canvas={CANVAS}
          scale={1}
          timeSource={clock as never}
          timeSec={1}
          selectedId="t"
          onSelect={() => undefined}
          onCommit={(id, patch, gesture) => commits.push({ id, patch, gesture })}
          onNudge={(_id, place) => {
            nudges.push(place);
            setLayer(({ positionYEdge: _edge, ...stored }) => ({ ...stored, ...place }));
          }}
          onNudgeEnd={() => nudges.push("end")}
        />
      </ChakraProvider>
    );
  }
  await act(async () => root.render(<Harness />));
  // Let a font load settle and the layout build.
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  await settle();
  const hit = host.querySelector('[data-text-layer-hit="t"]');
  if (!hit) throw new Error("no hit area");
  const corner = host.querySelector('[aria-label="Resize from the bottom right corner"]');
  if (!corner) throw new Error("no corner grip");
  const pointer = (type: string, x: number, y: number, target: EventTarget) =>
    act(async () => {
      target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }) as unknown as Event);
    });
  const key = (type: string, name: string) =>
    act(async () => {
      hit.dispatchEvent(new win.KeyboardEvent(type, { bubbles: true, key: name }) as unknown as Event);
    });
  /** The hit area's box, canvas px (scale 1). */
  const hitBox = () => {
    const style = (hit as unknown as HTMLElement).style;
    const top = Number.parseFloat(style.top);
    const height = Number.parseFloat(style.height);
    return { left: Number.parseFloat(style.left), top, height, centrePct: ((top + height / 2) / CANVAS.height) * 100 };
  };
  return {
    commits,
    nudges,
    hitBox,
    settle,
    press: (x: number, y: number) => pointer("pointerdown", x, y, hit as unknown as EventTarget),
    pressCorner: (x: number, y: number) => pointer("pointerdown", x, y, corner as unknown as EventTarget),
    move: (x: number, y: number) => pointer("pointermove", x, y, win as unknown as EventTarget),
    release: (x: number, y: number) => pointer("pointerup", x, y, win as unknown as EventTarget),
    keyDown: (name: string) => key("keydown", name),
    keyUp: (name: string) => key("keyup", name),
    unmount: () => act(async () => root.unmount()),
  };
}

describe("a title the plan hangs from the seam", () => {
  test("carries the flag and its hit box's top is on the seam at 576", async () => {
    const canvas = await mountCanvas(seamTitle());
    expect(seamTitle().positionYEdge).toBe("top");
    expect(canvas.hitBox().top).toBeCloseTo(SEAM_PX, 6);
    await canvas.unmount();
  });

  test("dragged +10% commits its frame centre + 10, and the draft box moves exactly with the pointer", async () => {
    const canvas = await mountCanvas(seamTitle());
    const before = canvas.hitBox();
    const y = before.top + before.height / 2;
    const dy = 0.1 * CANVAS.height;
    await canvas.press(540, y);
    await canvas.move(540, y + dy);
    await canvas.settle();
    // While dragging the layer is drawn centred at its new place: the box moved by the pointer's delta, no jump
    // (to within the gesture's 0.01% grid).
    expect(Math.abs(canvas.hitBox().top - (before.top + dy))).toBeLessThanOrEqual((0.01 / 100) * CANVAS.height);
    expect(canvas.hitBox().height).toBeCloseTo(before.height, 6);
    await canvas.release(540, y + dy);
    expect(canvas.commits).toHaveLength(1);
    expect(canvas.commits[0]!.gesture).toBe("move");
    expect(canvas.commits[0]!.patch.positionY).toBeCloseTo(before.centrePct + 10, 1);
    expect(canvas.commits[0]!.patch).not.toHaveProperty("positionYEdge");
    await canvas.unmount();
  });

  test("dragged sideways only, commits its frame centre for positionY", async () => {
    // Four lines: the centre (about 36%) is clear of the one-third snap guide, which any drag applies.
    const canvas = await mountCanvas(seamTitle("one\ntwo\nthree\nfour"));
    const before = canvas.hitBox();
    expect(before.top).toBeCloseTo(SEAM_PX, 6);
    const y = before.top + before.height / 2;
    await canvas.press(540, y);
    await canvas.move(640, y);
    await canvas.release(640, y);
    expect(canvas.commits).toHaveLength(1);
    expect(canvas.commits[0]!.patch.positionY).toBeCloseTo(before.centrePct, 1);
    await canvas.unmount();
  });

  test("a corner resize commits no positionY and keeps hanging from the seam", async () => {
    const canvas = await mountCanvas(seamTitle());
    const before = canvas.hitBox();
    const x = before.left + (CANVAS.width - 2 * before.left);
    const y = before.top + before.height;
    await canvas.pressCorner(x, y);
    await canvas.move(x + 60, y + 60);
    await canvas.settle();
    expect(canvas.hitBox().top).toBeCloseTo(SEAM_PX, 6);
    expect(canvas.hitBox().height).toBeGreaterThan(before.height);
    await canvas.release(x + 60, y + 60);
    expect(canvas.commits).toHaveLength(1);
    expect(canvas.commits[0]!.gesture).toBe("corner");
    expect(canvas.commits[0]!.patch).not.toHaveProperty("positionY");
    expect(canvas.commits[0]!.patch.fontSize).toBeGreaterThan(48);
    await canvas.unmount();
  });

  test("an arrow-key burst starts from the frame centre and ends once", async () => {
    const canvas = await mountCanvas(seamTitle());
    const { centrePct } = canvas.hitBox();
    await canvas.keyDown("ArrowDown");
    await canvas.settle();
    await canvas.keyDown("ArrowDown");
    await canvas.keyUp("ArrowDown");
    expect(canvas.nudges).toHaveLength(3);
    expect((canvas.nudges[0] as { positionY: number }).positionY).toBeCloseTo(centrePct + 1, 1);
    expect((canvas.nudges[1] as { positionY: number }).positionY).toBeCloseTo(centrePct + 2, 1);
    expect(canvas.nudges[2]).toBe("end");
    await canvas.unmount();
  });

  test("a click without movement commits nothing", async () => {
    const canvas = await mountCanvas(seamTitle());
    const { top, height } = canvas.hitBox();
    await canvas.press(540, top + height / 2);
    await canvas.release(540, top + height / 2);
    expect(canvas.commits).toEqual([]);
    await canvas.unmount();
  });
});
