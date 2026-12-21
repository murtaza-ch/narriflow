import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { SourceSetupFlow } from "./source-setup-flow";

function render(canContinue: boolean, blockedReason: string | null) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <SourceSetupFlow
        title=""
        onTitleChange={() => {}}
        sourceLabel="Video file"
        media={null}
        length={null}
        settings={null}
        creditLine="Credits confirmed after upload · 900 of 1,000 left"
        mode="clip"
        onModeChange={() => {}}
        canContinue={canContinue}
        blockedReason={blockedReason}
        locked={false}
        sourceLocked={false}
        onChangeSource={() => {}}
        configuration={null}
        actions={null}
      />
    </ChakraProvider>,
  );
}

describe("SourceSetupFlow", () => {
  test("names what a disabled Continue is waiting for", () => {
    expect(render(false, "Name the project to continue.")).toContain("Name the project to continue.");
  });

  test("shows what the upload costs once Continue is available", () => {
    const markup = render(true, "Name the project to continue.");
    expect(markup).not.toContain("Name the project to continue.");
    expect(markup).toContain("Credits confirmed after upload · 900 of 1,000 left");
  });

  test("opens with the mode cards, the mode pressed", () => {
    const markup = render(true, null);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>.*?AI clips/);
    expect(markup).toContain("Continue to clip settings");
  });
});
