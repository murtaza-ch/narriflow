import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

let visible = true;
const streams: Array<{ enabled?: boolean }> = [];
mock.module("@narriflow/api-client/progress", () => ({
  useProgressStream: (_runtime: unknown, _scope: unknown, _projectId: unknown, options: { enabled?: boolean }) => {
    streams.push(options);
  },
}));
mock.module("@/lib/use-document-visible", () => ({ useDocumentVisible: () => visible }));
mock.module("@/app/_components/api-provider", () => ({
  useApiRuntime: () => ({ queryClient: {} }),
  useWorkspaceScope: () => ({ userId: "u", workspaceId: "w" }),
}));
const { useLayoutEvidenceRefresh } = await import("./use-layout-evidence-refresh");

function Probe() {
  useLayoutEvidenceRefresh("p", () => {});
  return null;
}

function streamEnabled() {
  streams.length = 0;
  renderToStaticMarkup(<Probe />);
  return streams.at(-1)?.enabled;
}

describe("the Studio's progress stream", () => {
  test("is open while the tab is visible", () => {
    visible = true;
    expect(streamEnabled()).toBe(true);
  });

  test("closes in a hidden tab; the replay on return catches up in one read", () => {
    visible = false;
    expect(streamEnabled()).toBe(false);
  });
});
