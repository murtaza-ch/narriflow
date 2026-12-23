"use client";

import { Box, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import { CONNECTION_FAILURE_MESSAGE, describeApiFailure } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { PageHeader } from "@narriflow/ui/components/page-header";
import { CONTENT_SET_CREDITS, DUB_CREDITS_PER_MINUTE, planDefinition } from "@narriflow/validators";
import { Check, Coins, Film, Gauge, HelpCircle } from "lucide-react";
import { useWorkspaceScope } from "@/app/_components/api-provider";
import { useWorkspaceBootstrap } from "../../_components/usage";
import { SettingsCard, StatTile } from "../_components/settings-ui";
import UsageLoading from "./loading";

const renewalFormat = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** Credits for the selected Workspace this month, read from the Workspace bootstrap. */
export function UsageScreen() {
  const scope = useWorkspaceScope();
  if (!scope) return <UsageLoading />;
  return <UsageContent key={scope.workspaceId} scope={scope} />;
}

function UsageContent({ scope }: { scope: NonNullable<ReturnType<typeof useWorkspaceScope>> }) {
  const bootstrap = useWorkspaceBootstrap(scope);
  if (bootstrap.isError) {
    const offline = describeApiFailure(bootstrap.error).kind === "offline";
    return (
      <Stack gap="4" role="alert" align="flex-start">
        <PageHeader title="Usage" description="Credits for this workspace." />
        <Text fontSize="13px" color="fg.muted">
          {offline
            ? CONNECTION_FAILURE_MESSAGE
            : "Usage could not be loaded."}
        </Text>
        <Button size="sm" variant="subtle" onClick={() => void bootstrap.refetch()}>
          Try again
        </Button>
      </Stack>
    );
  }
  if (!bootstrap.data) return <UsageLoading />;

  const { usage } = bootstrap.data;
  const renewsAt = new Date(usage.renewsAt);
  const percent = Math.min(
    100,
    Math.round(((usage.usedCredits + usage.reservedCredits) / Math.max(1, usage.limitCredits)) * 100),
  );
  return (
    <Stack gap="6">
      <PageHeader title="Usage" description={`${planDefinition(usage.tier).name} plan · credits renew ${renewalFormat.format(renewsAt)} (UTC).`} />
      <Grid templateColumns={{ base: "1fr", md: "repeat(3, minmax(0, 1fr))" }} gap="3">
        <StatTile icon={<Gauge size={14} />} label="Credits used" value={usage.usedCredits} suffix={`/ ${usage.limitCredits}`} meter={percent} hint={usage.reservedCredits > 0 ? `${usage.reservedCredits} more reserved for work in progress` : "Nothing reserved right now"} />
        <StatTile icon={<Coins size={14} />} label="Credits left" value={usage.remainingCredits} suffix="credits" hint={`Renew ${renewalFormat.format(renewsAt)}`} />
        <StatTile icon={<Film size={14} />} label="Videos processing" value={usage.inFlight} suffix={`/ ${usage.inFlightLimit} at once`} hint={`Up to ${Math.round(usage.maxUploadSeconds / 60)} min per video`} />
      </Grid>
      <SettingsCard icon={<HelpCircle size={16} />} title="How credits work">
        <Stack as="ul" gap="2.5" listStyleType="none" m="0" p="0">
          {[
            "Importing costs 1 credit for each started minute of the video: 1 second uses 1 credit, 61 seconds uses 2.",
            `AI cleanup costs 1 credit, and dubbing ${DUB_CREDITS_PER_MINUTE} credits, for each started minute of the clip. The price shows before you start. If it fails, you don't pay.`,
            `Repurposing a video into six written formats costs ${CONTENT_SET_CREDITS} credits, less 1 for each format that fails. Writing or rewriting one format costs 1. The video's length makes no difference.`,
            "Credits are reserved when work starts. A video is charged before transcription, a dub when its voice is ready, and written formats when they are saved.",
            "Credits renew on the 1st of each month (UTC) and don't roll over. Your monthly allowance follows your current plan. Credits you've used this month still count after a plan change.",
            "Editing, exporting, retrying a project and regenerating clips are free, and so is dubbing the same words again in the same voice. Importing the same video as a new project isn't.",
          ].map((line) => (
            <Flex as="li" key={line} gap="2.5" align="flex-start" fontSize="13px" color="fg.muted" lineHeight="1.55">
              <Box mt="0.5" color="accent.fg" flexShrink={0}><Check size={14} /></Box>
              {line}
            </Flex>
          ))}
        </Stack>
      </SettingsCard>
    </Stack>
  );
}
