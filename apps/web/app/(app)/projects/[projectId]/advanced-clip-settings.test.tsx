import { expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { buildGenerationContentPack } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { readContentPackFromForm } from "../../upload/_lib/content-pack-form";
import { AdvancedClipSettings } from "./advanced-clip-settings";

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
