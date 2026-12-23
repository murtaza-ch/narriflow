import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { cutClip, everyLayer, plainClip } from "./editor-package.fixtures";
import { manifestMediaPaths, SOURCE_PATH } from "./manifest";
import { editorPackageXml } from "./xmeml";

const FIXTURES = { "every-layer": everyLayer, "cut-clip": cutClip, "plain-clip": plainClip };
const all = (xml: string, pattern: RegExp) => [...xml.matchAll(pattern)].map((match) => match[1]!);

for (const [name, fixture] of Object.entries(FIXTURES)) {
  // `UPDATE_EDITOR_PACKAGE_GOLDENS=1 bun test` writes the files again. Import the result in Premiere Pro before keeping it.
  test(`the ${name} timeline matches its golden file`, async () => {
    const golden = new URL(`./__goldens__/${name}.xml`, import.meta.url);
    const xml = editorPackageXml(fixture().manifest);
    if (process.env.UPDATE_EDITOR_PACKAGE_GOLDENS === "1") await writeFile(golden, xml);
    expect(xml).toBe(await readFile(golden, "utf8"));
  });

  test(`the ${name} timeline names every media file once, with ids that resolve and items in order`, () => {
    const { manifest } = fixture();
    const xml = editorPackageXml(manifest);
    expect(all(xml, /<pathurl>([^<]+)<\/pathurl>/g).sort()).toEqual([...manifestMediaPaths(manifest)].sort());
    const defined = all(xml, /<file id="([^"]+)">/g), items = all(xml, /<clipitem id="([^"]+)"/g);
    expect(new Set(defined).size).toBe(defined.length);
    expect(new Set(items).size).toBe(items.length);
    for (const id of all(xml, /<file id="([^"]+)"\/>/g)) expect(defined).toContain(id);
    for (const id of all(xml, /<linkclipref>([^<]+)</g)) expect(items).toContain(id);
    for (const track of all(xml, /<track(?: [^>]*)?>([\s\S]*?)<\/track>/g)) {
      const starts = all(track, /<start>(\d+)</g).map(Number), ends = all(track, /<end>(\d+)</g).map(Number);
      starts.slice(1).forEach((start, index) => { expect(start).toBeGreaterThanOrEqual(ends[index]!); });
      expect(Math.max(0, ...ends)).toBeLessThanOrEqual(manifest.frames);
    }
    // Every item reads frames its file has.
    for (const item of xml.split("<clipitem ").slice(1)) expect(Number(/<out>(\d+)/.exec(item)![1])).toBeLessThanOrEqual(Number(/<duration>(\d+)/.exec(item)![1]));
  });
}

test("the original footage is off, and everything else is on", () => {
  const xml = editorPackageXml(everyLayer().manifest);
  for (const item of xml.split("<clipitem ").slice(1)) expect(item.includes("<enabled>FALSE</enabled>")).toBe(item.startsWith('id="original-'));
});

test("a clip title with markup stays text", () => {
  expect(editorPackageXml(cutClip().manifest)).toContain("<name>Q&amp;A: &quot;why?&quot; / कैसे</name>");
});

test("a silent source has no sound tracks", () => {
  const xml = editorPackageXml(plainClip().manifest);
  expect(xml).not.toContain('premiereTrackType="Stereo"');
  expect(xml).toContain(`<pathurl>${SOURCE_PATH}</pathurl>`);
});
