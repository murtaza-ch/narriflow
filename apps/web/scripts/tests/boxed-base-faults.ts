// Regenerates the transcript invariant harness's BASE_FAULTS (transcript-invariants.base-faults.json):
// every boxed or squeezed word the harness exempts, checked against the cue model before the boxed exemption
// (BASE_REF, 0c9b3b540) on the same document state. It runs the harness's documents on this checkout,
// then again with that commit's cue model loaded in place of this checkout's by a Bun plugin of the
// probe process, and reads the same documents' rows there. Nothing in the working tree is written until
// the fixture is, after a clean run: the probes and the plugin live in a temporary directory. A word this model fails to paint that the base model painted (on its side, in
// turn), or one this model makes short that the base model let last at no other word's cost, is a
// regression: listed, never exempted, and the script exits 1.
//
//   bun apps/web/scripts/tests/boxed-base-faults.ts [documents=100000]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
const WEB = join(ROOT, "apps/web");
const DIR = join(WEB, "app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/transcript");
const HARNESS = join(DIR, "transcript-invariants.test.ts");
const FIXTURE = join(DIR, "transcript-invariants.base-faults.json");
const BASE_REF = process.env.BASE_REF ?? "0c9b3b540";
/** The cue model: what the base commit's version of these files decides. */
const MODEL = [
  "packages/composition-plan/src/clip-composition-plan.ts",
  "packages/validators/src/caption-cues.ts",
  "packages/validators/src/edit-ranges.ts",
];
/** What this checkout's Studio and harness import that the base model has not got. */
const BASE_SHIM = `
export const MIN_CAPTION_CUE_SEC = 0.06;
export function captionMergeEnds(words: readonly Pick<TranscriptWord, "startSec">[]) {
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  words.forEach((word, index) => {
    const key = captionWordKey(word.startSec);
    if (!first.has(key)) first.set(key, index);
    last.set(key, index);
  });
  return { first, last };
}
`;

/** Files the base cue model imports that this checkout has deleted; the base probe gets them from the base commit. */
const BASE_ONLY = ["packages/composition-plan/src/scene-layout-presets.ts"];

/**
 * The base cue model imports names this checkout no longer exports (the old layout model). Reads its
 * value imports through a namespace, so a missing name is undefined instead of a link error; the
 * caption cue path never calls them.
 */
function looseImports(source: string): string {
  let index = 0;
  return source.replace(/^import \{([^}]*)\} from "([^"]+)";$/gm, (_, names: string, from: string) => {
    const values = names
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name && !name.startsWith("type "))
      .map((name) => name.replace(/\s+as\s+/, ": "));
    const namespace = `__base_import_${index++}`;
    return `import * as ${namespace} from "${from}";\nconst { ${values.join(", ")} } = ${namespace} as Record<string, any>;`;
  });
}

const documents = Number(process.argv[2] ?? 100_000);
const work = mkdtempSync(join(tmpdir(), "base-faults-"));
const headStates = join(work, "head.json");
const evidence = join(work, "evidence.json");

// Run on this checkout: each document state with an exempted boxed word, its document and every
// word's faults there.
const COLLECT = `
import { writeFileSync as writeStates } from "node:fs";
test("collect", () => {
  const states: unknown[] = [];
  for (const [seed, mode] of sweepRuns(${documents})) {
    invariantFailures(seed, mode, (document, key) => {
      const rows = captionRows(document, "en");
      const faults = wordFaults(document, rows);
      // Each word's company: the words of its cue and of the cues just before and after it; for a word
      // in no row, of the cue where it would show (the last to start by its start) and those beside it.
      const windows = [...new Set(rows.map((row) => \`\${row.startSec} \${row.endSec}\`))];
      const starts = windows.map((window) => Number(window.split(" ")[0]));
      const idsAt = (index: number) => rows.filter((row) => \`\${row.startSec} \${row.endSec}\` === windows[index]).flatMap(idsOf);
      const beside = (at: number) => [...idsAt(at - 1), ...idsAt(at), ...idsAt(at + 1)];
      const map = buildClipCutPlan(document.deletedRanges, { startSec: document.clipStartSec, endSec: document.clipEndSec }).map;
      const anchors: { at: number; durationSec: number }[] = [];
      let inserted = 0;
      for (const block of [...document.sceneBlocks].sort((left, right) => left.anchorSec - right.anchorSec)) {
        anchors.push({ at: Math.round((block.anchorSec - inserted) * 1000) / 1000, durationSec: block.durationSec });
        if (block.anchorSec - inserted < map.editedDurationSec) inserted += block.durationSec;
      }
      const shownAt = (id: string) => {
        const [utterance, at] = id.split(":").map(Number) as [number, number | undefined];
        const line = document.transcriptSlice[utterance]!;
        const range = at === undefined ? sourceRangeToEdited(map, line) : sourceWordToEdited(map, line.words[at]!);
        return range ? range.startSec + anchors.reduce((sum, anchor) => (anchor.at <= range.startSec + 1e-9 ? sum + anchor.durationSec : sum), 0) : null;
      };
      const company = Object.fromEntries(faults.map((fault) => {
        const own = rows.filter((row) => idsOf(row).includes(fault.id));
        const at = shownAt(fault.id);
        const near = own.length > 0 ? own.flatMap((row) => beside(windows.indexOf(\`\${row.startSec} \${row.endSec}\`)))
          : at === null ? [] : beside(starts.filter((start) => start <= at + 1e-6).length - 1);
        return [fault.id, [...new Set(near)].filter((id) => id !== fault.id)];
      }));
      if (faults.some((fault) => (fault.box || fault.squeezed) && (fault.short || fault.unpaintedAt.length > 0))) states.push({ key, document, faults, company });
    });
  }
  writeStates(${JSON.stringify(headStates)}, JSON.stringify({ headSha256: cueModelHash(), states }));
});
`;

// Run on the base model: each exempted word's evidence, or "!" for a regression.
const EVALUATE = `
import { readFileSync as readStates, writeFileSync as writeEvidence } from "node:fs";
test("evaluate", () => {
  const { states } = JSON.parse(readStates(${JSON.stringify(headStates)}, "utf8")) as { states: { key: string; document: EditorDocument; faults: WordFault[]; company: Record<string, string[]> }[] };
  const out: Record<string, string> = {};
  for (const { key, document, faults, company } of states) {
    const rows = captionRows(document, "en");
    const base = new Map(wordFaults(document, rows).map((fault) => [fault.id, fault]));
    const head = new Map(faults.map((fault) => [fault.id, fault]));
    const map = buildClipCutPlan(document.deletedRanges, { startSec: document.clipStartSec, endSec: document.clipEndSec }).map;
    const kept = (id: string) => {
      const [utterance, at] = id.split(":").map(Number) as [number, number | undefined];
      const line = document.transcriptSlice[utterance]!;
      return (at === undefined ? sourceRangeToEdited(map, line) : sourceWordToEdited(map, line.words[at]!)) !== null;
    };
    const unpainted = (fault: WordFault | undefined) => !!fault && (fault.missing || fault.unpaintedAt.length > 0);
    // Out of turn there: drawn while a cue of another window is on screen, or shown before a word of
    // another utterance spoken before it.
    const utteranceOf = (id: string) => id.split(":")[0];
    const startOf = (id: string) => {
      const [utterance, at] = id.split(":").map(Number) as [number, number | undefined];
      const line = document.transcriptSlice[utterance]!;
      return (at === undefined ? sourceRangeToEdited(map, line) : sourceWordToEdited(map, line.words[at]!))?.startSec ?? Number.NaN;
    };
    const outOfTurn = new Set<string>();
    for (const row of rows) {
      const together = rows.some((other) => (other.startSec !== row.startSec || other.endSec !== row.endSec) && row.startSec < other.endSec - 0.001 && other.startSec < row.endSec - 0.001);
      for (const id of idsOf(row)) {
        const early = rows.some((other) => other.startSec >= row.endSec - 1e-6 && idsOf(other).some((x) => utteranceOf(x) !== utteranceOf(id) && startOf(x) < startOf(id) - 1e-9));
        if (together || early) outOfTurn.add(id);
      }
    }
    const across = new Set([...base.values()].filter((fault) => fault.across).map((fault) => fault.id));
    const shownOnBase = new Set(rows.flatMap(idsOf));
    // Evidence is never a window's length alone. Where this model fails to paint a word (at some of
    // 24, 25, 30 and 60 fps, after ASS rounding), the base model must have failed it too: missing,
    // dropped, unpainted at every one of those rates, shown across a hard boundary, or out of turn.
    // Where this model paints it at every rate but under MIN_CAPTION_CUE_SEC, the base model's own
    // short window, or a trade with a word beside it, also counts: no frame is lost.
    const entries = faults.filter((fault) => (fault.box || fault.squeezed) && (fault.short || fault.unpaintedAt.length > 0)).map((fault) => {
      const was = base.get(fault.id);
      const lost = fault.missing ? FRAME_RATES : fault.unpaintedAt;
      if (was?.missing) return \`\${fault.id}m\`;
      if (!was && !kept(fault.id) && !shownOnBase.has(fault.id)) return \`\${fault.id}d\`;
      if (was?.across) return \`\${fault.id}a\`;
      if (outOfTurn.has(fault.id)) return \`\${fault.id}o\`;
      if (was && was.unpaintedAt.length > 0 && lost.every((fps) => was.unpaintedAt.includes(fps))) return \`\${fault.id}u\`;
      // A trade: base kept it only by dropping other words of its cue or the cues beside it entirely,
      // every one of which this model paints at every rate, and this model paints at least as many
      // words of that span at every rate as base does. Words only, never windows.
      const span = [fault.id, ...(company[fault.id] ?? [])];
      const paintedHere = (id: string) => { const now = head.get(id); return !now || (!now.missing && now.unpaintedAt.length === 0); };
      const droppedThere = (id: string) => { const then = base.get(id); return then ? then.missing || then.unpaintedAt.length === FRAME_RATES.length : !kept(id) && !shownOnBase.has(id); };
      const paintedThere = (id: string) => { const then = base.get(id); return then ? !then.missing && then.unpaintedAt.length === 0 : kept(id) || shownOnBase.has(id); };
      const dropped = span.slice(1).filter(droppedThere);
      if (lost.length > 0 && dropped.length > 0 && dropped.every(paintedHere) && span.filter(paintedHere).length >= span.filter(paintedThere).length) return \`\${fault.id}x\`;
      if (lost.length > 0) return \`\${fault.id}!\`;
      if (was?.short) return \`\${fault.id}s\`;
      // Fine there: only through cues that show a word across a boundary, while a word of its cue or the
      // cues beside it here went unpainted there (one this model paints), or while such a word was out
      // of turn there?
      const lasting = rows.filter((row) => idsOf(row).includes(fault.id) && row.endSec - row.startSec >= MIN_CAPTION_CUE_SEC - 1e-9);
      const cueOf = (row: CaptionRowModel) => rows.filter((other) => other.startSec === row.startSec && other.endSec === row.endSec);
      if (lasting.length > 0 && lasting.every((row) => cueOf(row).flatMap(idsOf).some((id) => across.has(id)))) return \`\${fault.id}t\`;
      if ((company[fault.id] ?? []).some((id) => unpainted(base.get(id)) && !unpainted(head.get(id)))) return \`\${fault.id}b\`;
      if ((company[fault.id] ?? []).some((id) => outOfTurn.has(id))) return \`\${fault.id}o\`;
      return \`\${fault.id}!\`;
    });
    out[key] = entries.join(" ");
  }
  writeEvidence(${JSON.stringify(evidence)}, JSON.stringify(out));
});
`;

/** The base commit's text of a file. */
function baseText(file: string): string {
  const shown = spawnSync("git", ["show", `${BASE_REF}:${file}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (shown.status !== 0) throw new Error(`git show ${BASE_REF}:${file} failed`);
  return shown.stdout;
}

/** The base commit's cue model files, hashed as the harness hashes its own (`sourceHash`). */
const baseFiles: [string, string][] = MODEL.map((file) => [file, baseText(file)]);

/**
 * Bun plugin of the base probe: the base cue model is loaded for this checkout's paths. The files it imports that this checkout has
 * deleted are written beside the probe, and its imports of them name those copies.
 */
function basePlugin(): string {
  const siblings = BASE_ONLY.map((file) => {
    const copy = join(work, file.replaceAll("/", "__"));
    writeFileSync(copy, baseText(file));
    return { stem: `./${file.replace(/^.*\//, "").replace(/\.ts$/, "")}`, copy };
  });
  const overrides: Record<string, string> = {};
  for (const [file, text] of baseFiles) {
    let model = file.endsWith("clip-composition-plan.ts") ? looseImports(text) + BASE_SHIM : text;
    // The base has this helper too, but private; this checkout's modules import it.
    if (file.endsWith("edit-ranges.ts")) model = model.replace(/^function roundMs\(/m, "export function roundMs(");
    for (const { stem, copy } of siblings) model = model.replaceAll(`"${stem}"`, JSON.stringify(copy));
    overrides[join(ROOT, file)] = model;
  }
  return `
import { plugin } from "bun";
const overrides: Record<string, string> = ${JSON.stringify(overrides)};
plugin({
  name: "base-cue-model",
  setup(build) {
    build.onLoad({ filter: /(clip-composition-plan|caption-cues|edit-ranges)\\.ts$/ }, async ({ path }) => ({ contents: overrides[path] ?? (await Bun.file(path).text()), loader: "ts" }));
  },
});
`;
}

/** The harness as a standalone module of the temporary directory: its relative imports made absolute, its fixture the empty list, its own suites skipped, `tail` appended. */
function probeSource(tail: string, emptyFixture: string): string {
  return (
    readFileSync(HARNESS, "utf8")
      .replace(/from "(\.{1,2}\/[^"]+)"/g, (_, specifier: string) => `from ${JSON.stringify(resolve(DIR, specifier))}`)
      .replace('new URL("./transcript-invariants.base-faults.json", import.meta.url)', JSON.stringify(emptyFixture))
      .replace("import.meta.dir", JSON.stringify(DIR))
      .replaceAll('\ndescribe("', '\ndescribe.skip("') + tail
  );
}

/** Runs the harness's functions with `tail` appended, optionally under the base cue model. */
function probe(name: string, tail: string, preload: string | null) {
  const file = join(work, `${name}.test.ts`);
  writeFileSync(file, probeSource(tail, join(work, "empty-fixture.json")));
  const run = spawnSync("bun", ["test", ...(preload ? ["--preload", preload] : []), "--timeout", "0", file], { cwd: WEB, stdio: "inherit" });
  if (run.status !== 0) throw new Error(`the probe failed (${run.status})`);
}

try {
  // An empty list while the harness runs: what it lists is rebuilt from scratch.
  writeFileSync(join(work, "empty-fixture.json"), JSON.stringify({ source: { base: BASE_REF, baseSha256: "", headSha256: "" }, faults: {} }));
  // The probes live here: their package imports resolve through the web app's own.
  symlinkSync(join(WEB, "node_modules"), join(work, "node_modules"));
  probe("collect", COLLECT, null);
  const preload = join(work, "base-plugin.ts");
  writeFileSync(preload, basePlugin());
  probe("evaluate", EVALUATE, preload);
} catch (error) {
  rmSync(work, { recursive: true, force: true });
  throw error;
}

const found: Record<string, string> = JSON.parse(readFileSync(evidence, "utf8"));
const regressions = Object.entries(found).flatMap(([key, entries]) => entries.split(" ").filter((entry) => entry.endsWith("!")).map((entry) => `${key} ${entry.slice(0, -1)}`));
const fixture = Object.fromEntries(
  Object.entries(found)
    .map(([key, entries]) => [key, entries.split(" ").filter((entry) => entry && !entry.endsWith("!")).join(" ")] as const)
    .filter(([, entries]) => entries !== "")
    .sort(([left], [right]) => left.localeCompare(right)),
);
const baseHash = createHash("sha256");
for (const [path, text] of baseFiles) baseHash.update(`${path}\n${text}\n`);
const { headSha256 } = JSON.parse(readFileSync(headStates, "utf8")) as { headSha256: string };
const source = { base: BASE_REF, baseSha256: baseHash.digest("hex"), headSha256 };
// One state per line, so a change reads as the states it touches.
const lines = Object.entries(fixture).map(([key, entries]) => `    ${JSON.stringify(key)}: ${JSON.stringify(entries)}`);
const counts: Record<string, number> = {};
for (const entries of Object.values(fixture)) for (const entry of entries.split(" ")) counts[entry.at(-1)!] = (counts[entry.at(-1)!] ?? 0) + 1;
console.log(JSON.stringify({ documents, states: Object.keys(fixture).length, evidence: counts, regressions: regressions.length }));
rmSync(work, { recursive: true, force: true });
if (regressions.length > 0) {
  console.error(`Boxed words the base model showed and this one does not (the fixture is left as it was):\n${regressions.join("\n")}`);
  process.exit(1);
}
writeFileSync(FIXTURE, `{\n  "source": ${JSON.stringify(source)},\n  "faults": {\n${lines.join(",\n")}\n  }\n}\n`);
