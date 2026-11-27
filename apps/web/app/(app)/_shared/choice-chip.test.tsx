import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { ChoiceChip } from "./choice-chip";

const render = (on: boolean, icon?: boolean) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <ChoiceChip on={on} onToggle={() => {}} icon={icon ? <span data-logo /> : undefined}>
        TikTok
      </ChoiceChip>
    </ChakraProvider>,
  );

describe("ChoiceChip", () => {
  test("a chip with a logo shows a check when picked and a plus when not, like a plain chip", () => {
    for (const icon of [false, true]) {
      expect(render(true, icon)).toContain("lucide-check");
      expect(render(false, icon)).toContain("lucide-plus");
    }
    expect(render(true, true)).toContain('aria-pressed="true"');
    expect(render(true, true)).toContain("data-logo");
  });
});
