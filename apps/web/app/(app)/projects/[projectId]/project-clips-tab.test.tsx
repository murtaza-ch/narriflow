import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { buildGenerationContentPack, finishingSettingsSchema } from "@narriflow/validators";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => "/projects/p1", useSearchParams: () => new URLSearchParams() }));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => ({}), useWorkspaceScope: () => null }));
// The panel reads the live project stream; here it only needs to be the one shown.
mock.module("./processing-panel", () => ({ ProcessingPanel: () => <div data-testid="processing-panel" /> }));
const { ProjectClipsTab } = await import("./project-clips-tab");
const { UpgradeProvider } = await import("../../_components/upgrade");
type Props = Parameters<typeof ProjectClipsTab>[0];

const project = { id: "p1", title: "Show", ingestStatus: "ready", sourceDurationSeconds: 600, languageCode: "en" } as unknown as Props["project"];
const committedStart = {
  contentPack: buildGenerationContentPack({ maxClips: 6, defaultAspectRatio: "1:1" }),
  languageCode: "fr",
  finishing: finishingSettingsSchema.parse({ topClips: 3 }),
};
const view = {
  isDraftPack: false,
  showProcessingPanel: false,
  transcriptReady: false,
  transcriptInFlight: false,
  isIngestReady: true,
  planLimitMessage: null,
  lengthUpgrade: null,
  canEdit: true,
  committedStart,
  advancedSettings: { sourceDurationSec: 600, sourceFrames: [], defaultProcessingStartSec: null, defaultProcessingEndSec: null, defaultCaptionPreset: "brand_default" },
} as unknown as Props["view"];

function render(overrides: Partial<Props["view"]> = {}) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ChakraProvider value={system}>
        <UpgradeProvider currentTier="pro" billingMode="change_plan" canManageBilling={false}>
          <ProjectClipsTab
            projectId="p1"
            detail={{ clips: [] } as unknown as Props["detail"]}
            project={project}
            view={{ ...view, ...overrides }}
            campaign={{} as Props["campaign"]}
            sourceVideoUrl={null}
            canManageBilling={false}
          />
        </UpgradeProvider>
      </ChakraProvider>
    </QueryClientProvider>,
  );
}

describe("the Clips tab before transcription", () => {
  test("a committed pack shows its settings read-only with one start, and no form to edit", () => {
    const markup = render();
    expect(markup).toContain("Start with these settings");
    expect(markup).toContain("Up to 6 clips");
    expect(markup).toContain("Finishes top 3");
    expect(markup).not.toContain('name="clipLengthRanges"');
    expect(markup).not.toContain('name="languageCode"');
  });

  test("without one, the editable settings and Start transcription", () => {
    const markup = render({ committedStart: null });
    expect(markup).toContain("Start transcription");
    expect(markup).not.toContain("Start with these settings");
  });
});

describe("the Clips tab of a draft", () => {
  test("an unfinished setup points back to it", () => {
    const markup = render({ isDraftPack: true });
    expect(markup).toContain("Finish setup");
  });

  test("a failed import shows its failure instead of the unfinished setup", () => {
    const markup = render({ isDraftPack: true, isIngestFailed: true, failedDraftImport: true, showProcessingPanel: false });
    expect(markup).not.toContain("Finish setup");
    expect(markup).not.toContain("setup isn");
    expect(markup).toContain('data-testid="processing-panel"');
  });
});
