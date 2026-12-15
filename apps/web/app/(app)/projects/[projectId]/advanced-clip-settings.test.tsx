import { expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { buildGenerationContentPack } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { readContentPackFromForm } from "../../upload/_lib/content-pack-form";
import { AdvancedClipSettings } from "./advanced-clip-settings";
import { timeframeFromHandles } from "./processing-timeframe-fields";

test("the untouched drawer submits no limit and Auto length", () => {
  const html = renderToStaticMarkup(
    <ChakraProvider value={system}>
      <AdvancedClipSettings sourceLanguageEditable={false} defaultSourceLanguageCode={null} />
    </ChakraProvider>,
  );
  const form = new FormData();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)) form.append(name!, value!);

  expect(form.getAll("clipLengthRanges")).toEqual(["auto"]);
  expect(readContentPackFromForm(form)).toEqual(buildGenerationContentPack());
  expect(html).toContain("Detection settings: All good clips, Auto length, All platforms");
});

test("a timeframe submits whole seconds at least one apart, and nothing for a handle on the source's edge", () => {
  expect(timeframeFromHandles(0, 600, 600)).toEqual({ processingStartSec: null, processingEndSec: null });
  expect(timeframeFromHandles(20.7, 600, 600)).toEqual({ processingStartSec: 20, processingEndSec: null });
  expect(timeframeFromHandles(0, 90.9, 600)).toEqual({ processingStartSec: null, processingEndSec: 90 });
  expect(timeframeFromHandles(20.2, 20.8, 600)).toEqual({ processingStartSec: 20, processingEndSec: 21 });
});

// The mounted drawer needs DOM globals, so it runs in its own process.
test("clip lengths follow the live timeframe (advanced-clip-settings.browser.fixture.tsx)", async () => {
  const child = Bun.spawn(["bun", "test", "./advanced-clip-settings.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
  expect(code).toBe(0);
}, 120_000);
