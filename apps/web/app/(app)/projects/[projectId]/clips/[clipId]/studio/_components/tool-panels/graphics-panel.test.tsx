import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { PLAN_CATALOG, type StudioEdits, type StudioMotionGraphic, motionGraphicFamilies, motionGraphicTemplates, studioEditsSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";

type Setter = (update: (prev: StudioEdits) => StudioEdits, coalesceKey?: string) => void;

let fields: Record<string, unknown> = {};
mock.module("../studio-shell", () => ({ useStudio: () => fields }));

const { useMotionGraphicCommands } = await import("../use-motion-graphic-commands");
const { GraphicsPanel, GraphicsLibrary } = await import("./graphics-panel");
const { showGraphicsPanelView } = await import("../graphics-panel-view");

const creatorPrompt = { tier: "creator" as const, headline: "Upgrade to use motion graphics", highlight: "Motion graphics" };

/** The Studio as the commands see it, recording every document change and selection. */
function studio(options: { graphics?: StudioMotionGraphic[]; selected?: string | null; canUseMotionGraphics?: boolean; playhead?: number } = {}) {
  let edits: StudioEdits = { ...studioEditsSchema.parse({}), motionGraphics: options.graphics ?? [] };
  const log: string[] = [];
  const setStudioEdits: Setter = (update, coalesceKey) => {
    edits = update(edits);
    log.push(`edit:${coalesceKey ?? "-"}`);
  };
  fields = {
    get studioEdits() {
      return edits;
    },
    setStudioEdits,
    endCoalesce: () => log.push("end"),
    selectedMotionGraphicId: options.selected ?? null,
    selectMotionGraphic: (id: string) => log.push(`select:${id}`),
    removeMotionGraphic: (id: string) => log.push(`remove:${id}`),
    playbackClock: { getSnapshot: () => options.playhead ?? 3, subscribe: () => () => undefined },
    compositeToBaseEdited: (time: number) => time,
    baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
    editedTimeMap: { editedDurationSec: 30 },
    clipInfo: options.canUseMotionGraphics === undefined ? {} : { canUseMotionGraphics: options.canUseMotionGraphics },
    upgradePrompts: { motionGraphics: options.canUseMotionGraphics === false ? creatorPrompt : null },
    seekTo: (time: number) => log.push(`seek:${time}`),
  };
  let commands: ReturnType<typeof useMotionGraphicCommands> | null = null;
  function Probe() {
    commands = useMotionGraphicCommands();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return { commands: commands!, log, edits: () => edits };
}

const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);
const template = motionGraphicTemplates[0]!;
const placed = (templateId: string, overrides: Partial<StudioMotionGraphic> = {}) => studioMotionGraphicSchema.parse({ id: "g1", templateId, startSec: 2, endSec: 6, ...overrides });

describe("Motion Graphic commands in the Studio", () => {
  test("a tile adds the template at the playhead and selects it", () => {
    const { commands, log, edits } = studio({ playhead: 3 });
    const outcome = commands.insert(template.id);
    expect(outcome.kind).toBe("added");
    const [added] = edits().motionGraphics;
    expect(added).toMatchObject({ templateId: template.id, startSec: 3 });
    expect(log).toEqual(["edit:-", `select:${added!.id}`]);
  });

  test("without the plan feature a tile opens the upgrade and adds nothing", () => {
    const { commands, log, edits } = studio({ canUseMotionGraphics: false });
    expect(commands.locked).toBe(true);
    expect(commands.insert(template.id)).toEqual({ kind: "upgrade", prompt: creatorPrompt });
    expect(edits().motionGraphics).toEqual([]);
    expect(log).toEqual([]);
  });

  test("an absent plan flag (before the bootstrap sends it) is not a lock", () => {
    expect(studio().commands.locked).toBe(false);
    expect(studio({ canUseMotionGraphics: true }).commands.locked).toBe(false);
  });

  test("a full clip adds nothing; an unknown template adds nothing", () => {
    const full = Array.from({ length: 20 }, (_, index) => placed(template.id, { id: `g${index}` }));
    const { commands, edits } = studio({ graphics: full });
    expect(commands.insert(template.id).kind).toBe("full");
    expect(edits().motionGraphics).toHaveLength(20);
    expect(studio().commands.insert("no-such-template").kind).toBe("unavailable");
  });

  test("a field edit burst is one coalesced step per field; a colour drag likewise; fonts are discrete", () => {
    const { commands, log, edits } = studio({ graphics: [placed(template.id)] });
    commands.setField("g1", "label", "a");
    commands.setField("g1", "label", "ab");
    commands.setColour("g1", "background", "#000000");
    commands.setFont("g1", "title", "Inter");
    expect(log).toEqual(["edit:motion-graphic-field-g1-label", "edit:motion-graphic-field-g1-label", "edit:motion-graphic-colour-g1-background", "edit:-"]);
    expect(edits().motionGraphics[0]).toMatchObject({ fields: { label: "ab" }, colours: { background: "#000000" }, fonts: { title: "Inter" } });
  });

  test("retime clamps to the clip and keeps 1 s; duplicate selects the copy after the original", () => {
    const trimmed = studio({ graphics: [placed(template.id)] });
    trimmed.commands.retime("g1", { kind: "end", sec: 2.1 }, "trim");
    expect(trimmed.edits().motionGraphics[0]).toMatchObject({ startSec: 2, endSec: 3 });
    expect(trimmed.log).toEqual(["edit:motion-graphic-retime-trim-g1"]);

    const { commands, log, edits } = studio({ graphics: [placed(template.id)], playhead: 0 });
    commands.duplicate("g1");
    const copy = edits().motionGraphics[1]!;
    expect(copy).toMatchObject({ startSec: 6, endSec: 10 });
    // The copy is off screen at the playhead: it seeks there.
    expect(log).toEqual(["edit:-", `select:${copy.id}`, "seek:6"]);
  });

  test("remove goes through the shell, which clears the selection", () => {
    const { commands, log } = studio({ graphics: [placed(template.id)], selected: "g1" });
    commands.remove("g1");
    expect(log).toEqual(["remove:g1"]);
  });
});

describe("Graphics panel", () => {
  test("the library shows the search, the chips and every template", () => {
    studio();
    showGraphicsPanelView("library");
    const html = render(<GraphicsPanel />);
    expect(html).toContain("Search motion graphic templates");
    expect(html).toContain(">All<");
    for (const entry of motionGraphicTemplates) expect(html).toContain(`Add ${entry.name}`);
    expect(html).not.toContain(`needs ${PLAN_CATALOG.creator.name}`);
  });

  test("on a plan without graphics every tile shows the upgrade gem", () => {
    const html = render(<GraphicsLibrary commands={{ insert: () => ({ kind: "upgrade", prompt: creatorPrompt }), locked: true, upgradePrompt: creatorPrompt }} />);
    expect(html.split(`(needs ${PLAN_CATALOG.creator.name})`).length - 1).toBe(motionGraphicTemplates.length);
  });

  test("settings render every catalogue template's fields, fonts and colours from its descriptors", () => {
    for (const entry of motionGraphicTemplates) {
      const family = motionGraphicFamilies.find((candidate) => candidate.id === entry.family)!;
      studio({ graphics: [placed(entry.id)], selected: "g1" });
      showGraphicsPanelView("settings");
      const html = render(<GraphicsPanel />);
      expect(html).toContain("Hide captions");
      expect(html).toContain("When motion graphics are on screen");
      expect(html).toContain(`${entry.name} content`);
      for (const field of family.fields) {
        expect(html).toContain(`>${field.label}<`);
        if (field.kind === "multiline") expect(html).toContain(`id="graphic-field-g1-${field.key}"`);
        if (field.kind === "number") expect(html).toMatch(new RegExp(`inputMode="decimal"[^>]*id="graphic-field-g1-${field.key}"|id="graphic-field-g1-${field.key}"[^>]*inputMode="decimal"`));
        if (field.kind === "image") expect(html).toContain("Upload");
      }
      for (const slot of Object.values(family.fonts)) if (slot) expect(html).toContain(`${slot.label}:`);
      for (const slot of family.colours) expect(html).toContain(`${slot.label} color`);
    }
  });

  test("a stored value shows in its field; an unknown template offers Delete", () => {
    const key = motionGraphicFamilies.find((family) => family.id === template.family)!.fields.find((field) => field.kind !== "image")!.key;
    studio({ graphics: [placed(template.id, { fields: { [key]: "Typed by me" } })], selected: "g1" });
    showGraphicsPanelView("settings");
    expect(render(<GraphicsPanel />)).toContain('value="Typed by me"');

    studio({ graphics: [placed("removed-template")], selected: "g1" });
    showGraphicsPanelView("settings");
    const html = render(<GraphicsPanel />);
    expect(html).toContain("Template unavailable");
    expect(html).toContain("Delete");
  });

  test("with nothing selected the settings view falls back to the library", () => {
    studio({ graphics: [placed(template.id)], selected: null });
    showGraphicsPanelView("settings");
    expect(render(<GraphicsPanel />)).toContain("Search motion graphic templates");
  });
});
