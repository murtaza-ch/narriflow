import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { DeliverFields, FinishFields } from "./finishing-fields";
import { EMPTY_FINISHING_DRAFT, type FinishingDraft } from "./finishing-form";
import type { QueueAccount } from "./recipes-data";

const on: FinishingDraft = { ...EMPTY_FINISHING_DRAFT, enabled: true };
const wrap = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

describe("Finish and Deliver fields", () => {
  test("Finish shows the clip count, score, formats, resolution and copy platforms", () => {
    const html = wrap(<FinishFields idPrefix="test" draft={{ ...on, copyPlatforms: ["tiktok"] }} format="9:16" onChange={() => {}} />);
    for (const text of ["Top clips", "Minimum score", "Export formats", "Vertical 9:16", "Resolution", "720p", "1080p", "Write post copy for", "TikTok", "YouTube Shorts"]) expect(html).toContain(text);
  });

  test("with no connected account the queue option says how to get one; review rounds name their plan", () => {
    const html = wrap(<DeliverFields draft={on} onChange={() => {}} queueAccounts={[]} />);
    expect(html).toContain('href="/settings/social-accounts"');
    expect(html).not.toContain("Propose to my publishing queue");
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("Ready to review");
    // The test has no plan context, so it reads as Free: review rounds need Business.
    expect(html).toContain("Review rounds need the Business plan");
    expect(html).toContain('aria-label="Needs Business"');
  });

  test("proposing to the queue lists the connected accounts to choose", () => {
    const accounts: QueueAccount[] = [{ id: "00000000-0000-4000-8000-000000000001", platform: "tiktok", displayName: "Show" }];
    const html = wrap(<DeliverFields draft={{ ...on, delivery: "propose_to_queue", queueAccountIds: [accounts[0]!.id] }} onChange={() => {}} queueAccounts={accounts} />);
    expect(html).toContain("Propose to my publishing queue");
    expect(html).toContain("Show (TikTok)");
  });
});
