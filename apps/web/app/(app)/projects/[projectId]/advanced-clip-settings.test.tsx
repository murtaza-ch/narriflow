import { expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { clipLengthPresetRanges } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { readContentPackFromForm } from "../../upload/_lib/content-pack-form";
import { AdvancedClipSettings } from "./advanced-clip-settings";

test("the untouched drawer submits the Auto length policy, target included", () => {
  const html = renderToStaticMarkup(
    <ChakraProvider value={system}>
      <AdvancedClipSettings sourceLanguageEditable={false} defaultSourceLanguageCode={null} />
    </ChakraProvider>,
  );
  const form = new FormData();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="(\w+DurationSec\w*|clipLengthPreset)" value="([^"]*)"/g)) {
    form.append(name!, value!);
  }

  expect(readContentPackFromForm(form)).toMatchObject({ clipLengthPreset: "auto", ...clipLengthPresetRanges.auto });
  expect(form.get("clipDurationSecTarget")).toBe("45");
});
