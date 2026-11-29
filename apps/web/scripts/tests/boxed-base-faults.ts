// Regenerates the transcript invariant harness's BASE_FAULTS (transcript-invariants.base-faults.json):
// every boxed word the harness exempts, checked against the cue model before the boxed exemption
// (BASE_REF, 0c9b3b540) on the same document state. It runs the harness's documents on this checkout,
// then swaps that commit's cue model in for a moment (restored even on failure) and reads the same
// documents' rows there. A boxed word the base model painted for a lasting row, and that it paid for
// with no other word near it, is a regression: listed, never exempted, and the script exits 1.
//
//   bun apps/web/scripts/tests/boxed-base-faults.ts [documents=100000]
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
const WEB = join(ROOT, "apps/web");
const DIR = join(WEB, "app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/transcript");
const HARNESS = join(DIR, "transcript-invariants.test.ts");
const FIXTURE = join(DIR, "transcript-invariants.base-faults.json");
const PROBE = join(DIR, "zz-base-faults.test.ts");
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

const documents = Number(process.argv[2] ?? 100_000);
const work = mkdtempSync(join(tmpdir(), "base-faults-"));
const headStates = join(work, "head.json");
const evidence = join(work, "evidence.json");

// Run on this checkout: each document state with an exempted boxed word, its document and every
// word's faults there.
const COLLECT = `
import { writeFileSync as writeStates } from "node:fs";
test("collect", () => {
  const runs: [number, boolean][] = [
    ...Array.from({ length: ${documents} }, (_, at) => [FIRST_SEED + at, true] as [number, boolean]),
    ...[...CUT_SEEDS, ...BASE_REGRESSION_SEEDS].map((seed) => [seed, true] as [number, boolean]),
    ...[...FOUND_SEEDS, ...TICK_SEEDS, ...SHORT_CUE_SEEDS].map((seed) => [seed, false] as [number, boolean]),
  ];
  const states: unknown[] = [];
  for (const [seed, cuts] of runs) {
    let state = 0;
    invariantFailures(seed, cuts, (document) => {
      const rows = captionRows(document, "en");
      const faults = wordFaults(document, rows);
      // Each word's company: the words of its cue and of the cues just before and after it.
      const windows = [...new Set(rows.map((row) => \`\${row.startSec} \${row.endSec}\`))];
      const idsAt = (index: number) => rows.filter((row) => \`\${row.startSec} \${row.endSec}\` === windows[index]).flatMap(idsOf);
      const company = Object.fromEntries(faults.map((fault) => [fault.id, [...new Set(rows.filter((row) => idsOf(row).includes(fault.id))
        .flatMap((row) => { const at = windows.indexOf(\`\${row.startSec} \${row.endSec}\`); return [...idsAt(at - 1), ...idsAt(at), ...idsAt(at + 1)]; }))].filter((id) => id !== fault.id)]));
      if (faults.some((fault) => fault.box && (fault.short || fault.unpaintedAt.length > 0))) states.push({ key: \`\${seed}\${cuts ? "" : "u"}.\${state}\`, document, faults, company });
      state++;
    });
  }
  writeStates(${JSON.stringify(headStates)}, JSON.stringify(states));
});
`;

// Run on the base model: each exempted word's evidence, or "!" for a regression.
const EVALUATE = `
import { readFileSync as readStates, writeFileSync as writeEvidence } from "node:fs";
test("evaluate", () => {
  const states = JSON.parse(readStates(${JSON.stringify(headStates)}, "utf8")) as { key: string; document: EditorDocument; faults: WordFault[]; company: Record<string, string[]> }[];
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
    const across = new Set([...base.values()].filter((fault) => fault.across).map((fault) => fault.id));
    const entries = faults.filter((fault) => fault.box && (fault.short || fault.unpaintedAt.length > 0)).map((fault) => {
      const was = base.get(fault.id);
      if (was?.missing) return \`\${fault.id}m\`;
      if (was?.across) return \`\${fault.id}a\`;
      if (was && was.unpaintedAt.length > 0) return \`\${fault.id}u\`;
      if (was?.short) return \`\${fault.id}s\`;
      if (!kept(fault.id)) return \`\${fault.id}d\`;
      // Fine there: only through cues that show a word across a boundary, or while a word of its cue or
      // the cues beside it here went unpainted there (one this model paints)?
      const lasting = rows.filter((row) => idsOf(row).includes(fault.id) && row.endSec - row.startSec >= MIN_CAPTION_CUE_SEC - 1e-9);
      const cueOf = (row: CaptionRowModel) => rows.filter((other) => other.startSec === row.startSec && other.endSec === row.endSec);
      if (lasting.length > 0 && lasting.every((row) => cueOf(row).flatMap(idsOf).some((id) => across.has(id)))) return \`\${fault.id}t\`;
      if ((company[fault.id] ?? []).some((id) => unpainted(base.get(id)) && !unpainted(head.get(id)))) return \`\${fault.id}b\`;
      return \`\${fault.id}!\`;
    });
    out[key] = entries.join(" ");
  }
  writeEvidence(${JSON.stringify(evidence)}, JSON.stringify(out));
});
`;

/** Runs the harness's functions with `tail` appended, its own sweep skipped. */
function probe(tail: string) {
  const harness = readFileSync(HARNESS, "utf8").replace(
    'describe("transcript operations on seeded random documents"',
    'describe.skip("transcript operations on seeded random documents"',
  );
  writeFileSync(PROBE, harness + tail);
  const run = spawnSync("bun", ["test", "--timeout", "0", PROBE], { cwd: WEB, stdio: "inherit" });
  if (run.status !== 0) throw new Error(`the probe failed (${run.status})`);
}

const saved = MODEL.map((file) => {
  const copy = join(work, file.replaceAll("/", "__"));
  copyFileSync(join(ROOT, file), copy);
  return copy;
});
let swapped = false;
try {
  if (!existsSync(FIXTURE)) writeFileSync(FIXTURE, "{}\n");
  probe(COLLECT);
  swapped = true;
  for (const file of MODEL) {
    const shown = spawnSync("git", ["show", `${BASE_REF}:${file}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (shown.status !== 0) throw new Error(`git show ${BASE_REF}:${file} failed`);
    writeFileSync(join(ROOT, file), file.endsWith("clip-composition-plan.ts") ? shown.stdout + BASE_SHIM : shown.stdout);
  }
  probe(EVALUATE);
} finally {
  if (swapped) for (const [index, file] of MODEL.entries()) copyFileSync(saved[index]!, join(ROOT, file));
  rmSync(PROBE, { force: true });
}

const found: Record<string, string> = JSON.parse(readFileSync(evidence, "utf8"));
const regressions = Object.entries(found).flatMap(([key, entries]) => entries.split(" ").filter((entry) => entry.endsWith("!")).map((entry) => `${key} ${entry.slice(0, -1)}`));
const fixture = Object.fromEntries(
  Object.entries(found)
    .map(([key, entries]) => [key, entries.split(" ").filter((entry) => entry && !entry.endsWith("!")).join(" ")] as const)
    .filter(([, entries]) => entries !== "")
    .sort(([left], [right]) => left.localeCompare(right)),
);
writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 0).replaceAll('","', '",\n"').replace("{", "{\n").replace(/}$/, "\n}")}\n`);
const counts: Record<string, number> = {};
for (const entries of Object.values(fixture)) for (const entry of entries.split(" ")) counts[entry.at(-1)!] = (counts[entry.at(-1)!] ?? 0) + 1;
console.log(JSON.stringify({ documents, states: Object.keys(fixture).length, evidence: counts, regressions: regressions.length }));
rmSync(work, { recursive: true, force: true });
if (regressions.length > 0) {
  console.error(`Boxed words the base model showed and this one does not:\n${regressions.join("\n")}`);
  process.exit(1);
}
