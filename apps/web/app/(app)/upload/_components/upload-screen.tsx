"use client";

import { Box, chakra, Stack, Text } from "@chakra-ui/react";
import { CONNECTION_FAILURE_MESSAGE, describeApiFailure, type WorkspaceScope } from "@narriflow/api-client/core";
import { createIngestActions, ingestConfigurationQueryOptions, linkResumeQueryOptions } from "@narriflow/api-client/ingest";
import { Button } from "@narriflow/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { saveBlob } from "@/lib/download";
import { configurationState } from "../_lib/configuration-state";
import { IntakeProvider } from "../_lib/intake-context";
import { decideResume, decideResumeFailure, deniedImportDestination, type ResumeDecision } from "../_lib/resume-decision";
import { type SourcePickerConfig, sourcePickerConfig } from "../_lib/source-pickers";
import { MarkCommittedEntry, useEntryGeneration } from "../_lib/upload-entry";
import UploadLoading from "../loading";
import { UploadShell } from "./upload-shell";

/** Cloud pickers are configured by the deployment's public keys, which never leave web. */
const SOURCE_PICKERS: SourcePickerConfig = sourcePickerConfig({
  NEXT_PUBLIC_GOOGLE_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_API_KEY,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
  NEXT_PUBLIC_GOOGLE_APP_ID: process.env.NEXT_PUBLIC_GOOGLE_APP_ID,
  NEXT_PUBLIC_DROPBOX_APP_KEY: process.env.NEXT_PUBLIC_DROPBOX_APP_KEY,
});

/** What the link asked for, read once when the page opens. */
interface Entry {
  url: string | null;
  /** A file chosen on the landing page or home waits in the hand-off. */
  file: boolean;
  /** A Google Drive file picked on home waits in the hand-off. */
  drive: boolean;
  projectId: string | null;
  mode: "clip" | "caption_only";
}

/** Only the page's first import takes a hand-off: one reopened by a link (Back) would take the same file or pick again. */
function readEntry(params: URLSearchParams, takesHandOff: boolean): Entry {
  return {
    url: params.get("url"),
    file: takesHandOff && params.get("file") === "1",
    drive: takesHandOff && params.get("drive") === "1",
    projectId: params.get("project"),
    mode: params.get("mode") === "caption_only" ? "caption_only" : "clip",
  };
}

/**
 * Import for the selected Workspace: the configuration aggregate and, for
 * `?project=`, the Configure resume read run together; no server data.
 */
export function UploadScreen() {
  const scope = useWorkspaceScope();
  // A link naming another import (a failed import's "Upload video instead", Back to a draft) opens it anew.
  // That leaves this import like any in-app navigation does: only a page unload asks first (upload-shell's beforeunload).
  const { generation, markCommitted } = useEntryGeneration(useSearchParams().get("project"));
  if (!scope) return <UploadLoading />;
  return (
    <MarkCommittedEntry value={markCommitted}>
      <UploadContent key={`${scope.workspaceId}:${generation}`} scope={scope} takesHandOff={generation === 0} />
    </MarkCommittedEntry>
  );
}

function UploadContent({ scope, takesHandOff }: { scope: WorkspaceScope; takesHandOff: boolean }) {
  const { transport } = useApiRuntime();
  const router = useRouter();
  const params = useSearchParams();
  // The link is read once: Commit later rewrites it to `?project=`, which must not reload this page.
  const [openedWith] = useState(() => readEntry(params, takesHandOff));
  const [decision, setDecision] = useState<ResumeDecision>(
    openedWith.projectId ? { kind: "pending" } : { kind: "fresh" },
  );
  const [deviceSessionState, setDeviceSessionState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const entry = openedWith;

  const configuration = useQuery(ingestConfigurationQueryOptions({ transport, scope }));
  const resume = useQuery({
    ...linkResumeQueryOptions({ transport, scope, projectId: openedWith.projectId ?? "" }),
    enabled: decision.kind === "pending",
  });

  // The first answer decides; later refetches (an accepted import invalidates the read) never move the page.
  useEffect(() => {
    if (decision.kind !== "pending" || !openedWith.projectId) return;
    if (resume.isFetching) return;
    if (resume.data) setDecision(decideResume(openedWith.projectId, resume.data));
    else if (resume.error) setDecision(decideResumeFailure(resume.error));
  }, [decision.kind, openedWith.projectId, resume.data, resume.error, resume.isFetching]);

  const denied = deniedImportDestination(configuration.error);
  useEffect(() => {
    if (denied) router.replace(denied);
  }, [denied, router]);

  useEffect(() => {
    if (decision.kind === "open_project") router.replace(`/projects/${decision.projectId}`);
    if (decision.kind === "restart") router.replace("/upload");
  }, [decision, router]);

  if (decision.kind === "workspace_mismatch") {
    return (
      <Notice
        title="This import belongs to another Workspace"
        body="Switch Workspaces to continue it, or start a new import here."
        action={
          <Button asChild size="sm" variant="subtle">
            <Link href="/upload">Start a new import</Link>
          </Button>
        }
      />
    );
  }
  if (denied) return <UploadLoading />;
  const options = configurationState(configuration);
  if (options === "failed" || decision.kind === "failed") {
    const failure = describeApiFailure(configuration.error ?? (decision.kind === "failed" ? decision.error : null));
    return (
      <Notice
        title="Import could not be loaded"
        body={
          failure.kind === "offline"
            ? CONNECTION_FAILURE_MESSAGE
            : "Your upload options could not be loaded. Nothing has been changed."
        }
        action={
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              void configuration.refetch();
              if (decision.kind === "failed") {
                setDecision({ kind: "pending" });
                void resume.refetch();
              }
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }
  // Nothing to resume starts over at /upload, whose link opens a fresh page: no form until then.
  if (
    options === "loading" ||
    !configuration.data ||
    decision.kind === "pending" ||
    decision.kind === "open_project" ||
    decision.kind === "restart"
  ) {
    return <UploadLoading />;
  }

  const { brandTemplates, brandProfiles, usageSummary, recipes, youtubeImport } = configuration.data;
  return (
    <IntakeProvider scope={scope}>
      <Stack gap={{ base: "6", md: "7" }} maxW="1080px" mx="auto">
        {youtubeImport.deviceSetupAvailable && <Box>
          <Button size="sm" variant="subtle" disabled={deviceSessionState === "saving"} onClick={async () => {
            setDeviceSessionState("saving");
            try {
              const session = await createIngestActions(transport, scope).issueLocalFetchSession();
              saveBlob(new Blob([JSON.stringify(session)], { type: "application/json" }), "narriflow-local-fetch-device.json");
              setDeviceSessionState("saved");
            } catch { setDeviceSessionState("failed"); }
          }}>Create development fetch session</Button>
          <Text fontSize="sm" color="fg.muted">{deviceSessionState === "saved" ? "Session file saved. Start the development fetch agent with this file, then refresh this page." : deviceSessionState === "failed" ? "Device session could not be created. Try again." : "A session lasts two hours and replaces the connected development device."}</Text>
        </Box>}
        {options === "stale" ? (
          <Text role="status" fontSize="12px" color="fg.muted">
            Your upload options could not be refreshed.{" "}
            <chakra.button type="button" color="fg" textDecoration="underline" textUnderlineOffset="2px" cursor="pointer" onClick={() => void configuration.refetch()}>
              Try again
            </chakra.button>
          </Text>
        ) : null}
        <Box animation="fade-up" style={{ animationDelay: "60ms" }} animationFillMode="backwards">
          <UploadShell
            recipes={recipes}
            brandTemplates={brandTemplates}
            brandProfiles={brandProfiles}
            initialUrl={entry.url}
            initialFile={entry.file}
            initialDrive={entry.drive}
            initialMode={entry.mode}
            resumeData={decision.kind === "resume" ? decision.data : null}
            usageSummary={usageSummary}
            youtubeImportAvailable={youtubeImport.available}
            youtubeImportUnavailableMessage={youtubeImport.reason === "local_fetch_offline" ? "Your development fetch device is offline. Connect it or upload the video instead." : "YouTube import is unavailable. Upload the video instead."}
            sourcePickers={SOURCE_PICKERS}
          />
        </Box>
      </Stack>
    </IntakeProvider>
  );
}

function Notice({ title, body, action }: { title: string; body: string; action: ReactNode }) {
  return (
    <Stack gap="3" role="alert" align="flex-start" maxW="640px" mx="auto">
      <Text textStyle="title" fontSize="18px">
        {title}
      </Text>
      <Text fontSize="13px" color="fg.muted">
        {body}
      </Text>
      {action}
    </Stack>
  );
}
