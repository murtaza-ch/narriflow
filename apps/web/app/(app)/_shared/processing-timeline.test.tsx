import { expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { ProcessingTimeline } from "./processing-timeline";

function render(durationUnavailable: boolean) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <ProcessingTimeline durationSec={null} startSec={0} endSec={0} disabled hasSource durationUnavailable={durationUnavailable} onChange={() => {}} />
    </ChakraProvider>,
  );
}

test("an unknown length reads as detecting until the probe gives up, then says it couldn't be read", () => {
  expect(render(false)).toContain("Detecting length…");
  const settled = render(true);
  expect(settled).toContain("Couldn’t read this video’s length");
  expect(settled).not.toContain("Detecting length…");
});
