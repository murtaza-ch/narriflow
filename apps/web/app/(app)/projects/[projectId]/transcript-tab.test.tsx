import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import type { ProjectsClient } from "@narriflow/api-client/projects";
import { projectQueries } from "@narriflow/api-client/projects";
import { system } from "@narriflow/ui/theme";
import type { TranscriptSnapshot } from "@narriflow/validators";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => ({}), useWorkspaceScope: () => null }));
const { TranscriptTab } = await import("./transcript-tab");

const scope = { userId: "u", workspaceId: "w" };
const api = { projects: {} as ProjectsClient, scope };
const completed = { status: "completed" as const, errorCode: null, completedAt: "2026-12-01T10:00:00.000Z" };
const words = {
  projectId: "00000000-0000-4000-8000-000000000001",
  status: "completed",
  provider: null,
  providerModel: null,
  providerJobId: null,
  languageCode: "en",
  languageConfidence: null,
  text: "Hello there.",
  utterances: [{ index: 0, speaker: 0, speakerLabel: "Speaker A", startSec: 0, endSec: 2, text: "Hello there.", confidence: null, words: [] }],
  speakerCount: 1,
  durationSeconds: 2,
  errorCode: null,
  completedAt: completed.completedAt,
  updatedAt: completed.completedAt,
} as unknown as TranscriptSnapshot;

function render(queryClient: QueryClient, status: typeof completed | null) {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ChakraProvider value={system}>
        <TranscriptTab api={api} projectId="p1" status={status} fallback={<span>loading</span>} />
      </ChakraProvider>
    </QueryClientProvider>,
  );
}

describe("the transcript tab", () => {
  test("reads the transcript for the revision the Project reports", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(projectQueries.transcript(api.projects, scope, "p1", completed).queryKey, words);
    expect(render(queryClient, completed)).toContain("Hello there.");
  });

  test("a newer transcription is not answered from the old words", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(projectQueries.transcript(api.projects, scope, "p1", completed).queryKey, words);
    const markup = render(queryClient, { ...completed, completedAt: "2026-12-02T10:00:00.000Z" });
    expect(markup).toContain("loading");
    expect(markup).not.toContain("Hello there.");
  });

  test("a Project without a transcript asks for none", () => {
    const queryClient = new QueryClient();
    expect(render(queryClient, null)).toContain("No transcript yet");
    expect(queryClient.getQueryCache().getAll().every((query) => query.state.fetchStatus === "idle" && !query.state.data)).toBe(true);
  });
});
