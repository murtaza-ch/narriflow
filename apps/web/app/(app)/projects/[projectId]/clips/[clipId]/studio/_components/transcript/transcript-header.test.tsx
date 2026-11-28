import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { TranscriptHeader, type TranscriptReplaceState } from "./transcript-header";

const noop = () => undefined;

function header(replace: Partial<TranscriptReplaceState>) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <TranscriptHeader
        view="sentence"
        onViewChange={noop}
        find={{ value: "team", onChange: noop, hasQuery: true, total: 3, current: 1, onStep: noop, onClose: noop }}
        replace={{ open: true, onToggle: noop, value: "crew", onChange: noop, onApply: noop, onApplyAll: noop, ...replace }}
        tools={{ hasWords: true, copyText: () => "", download: noop }}
      />
    </ChakraProvider>,
  );
}

describe("Replace in the transcript header", () => {
  test("a stale replace says so under the field and keeps the query and the replacement", () => {
    const html = header({ notice: "The transcript changed. Search again to replace." });
    expect(html).toContain("The transcript changed. Search again to replace.");
    expect(html).toMatch(/role="status"[^>]*>The transcript changed/);
    expect(html).toContain('value="team"');
    expect(html).toContain('value="crew"');
    expect(html).toContain("2 of 3");
  });

  test("without a notice the status line is empty", () => {
    expect(header({ notice: null })).not.toContain("The transcript changed");
  });
});
