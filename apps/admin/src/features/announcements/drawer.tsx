import { Box, Link as ChakraLink, Text } from "@chakra-ui/react";
import { adminAnnouncementOptions } from "@narriflow/api-client/admin/announcements";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminAnnouncementRow } from "@narriflow/validators/admin/announcements";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer, TechnicalDetails } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { AnnouncementEditor, EndAnnouncement, PublishAnnouncement } from "./actions";
import { audienceText, StateMark, TONE_LABELS } from "./labels";
import { AnnouncementPreview } from "./preview";
import { runsText } from "./runs";

/** What each state means to a customer, and what comes next. */
const MEANING: Record<AdminAnnouncementRow["state"], string> = {
  draft: "Customers see nothing until it is published.",
  scheduled: "Published. It appears at its start and can no longer be edited.",
  live: "Customers see it now. It can no longer be edited.",
  ended: "Customers no longer see it. It cannot be restarted.",
};

export function AnnouncementDrawer({ id, onClose }: { id: string | undefined; onClose(): void }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery({ ...adminAnnouncementOptions(transport, scope, id ?? ""), enabled: id !== undefined });
  const announcement = result.data;
  const canManage = useCan("announcements.manage");

  return (
    <DetailDrawer
      open={id !== undefined}
      title={announcement?.title ?? "Announcement"}
      status={announcement ? <StateMark state={announcement.state} /> : null}
      onClose={onClose}
      footer={
        announcement ? (
          <>
            {announcement.state === "draft" ? (
              <>
                <PublishAnnouncement announcement={announcement} />
                <AnnouncementEditor
                  draft={announcement}
                  title="Edit draft"
                  trigger={
                    <Button size="sm" variant="outline">
                      Edit
                    </Button>
                  }
                />
              </>
            ) : null}
            {announcement.state === "live" || announcement.state === "scheduled" ? (
              <EndAnnouncement announcement={announcement} />
            ) : null}
            {canManage ? (
              <AnnouncementEditor
                copyOf={announcement}
                title="Copy to a new draft"
                trigger={
                  <Button size="sm" variant="ghost">
                    Duplicate as draft
                  </Button>
                }
              />
            ) : null}
          </>
        ) : null
      }
    >
      {announcement ? (
        <Announcement announcement={announcement} />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="40" w="full" />
      )}
    </DetailDrawer>
  );
}

/** Each block is a child of the drawer body, which draws the hairlines between them. */
function Announcement({ announcement }: { announcement: AdminAnnouncementRow }) {
  const { linkLabel, linkUrl } = announcement;
  return (
    <>
      <Box>
        <Text fontSize="13px" lineHeight="20px" mb="3">
          {MEANING[announcement.state]}
        </Text>
        <AnnouncementPreview announcement={{ ...announcement, linkLabel: linkLabel ?? "", linkUrl: linkUrl ?? "" }} />
      </Box>
      <PropertyList>
        <Property label="Audience">{audienceText(announcement)}</Property>
        <Property label="Runs">{runsText(announcement)}</Property>
        <Property label="Tone">{TONE_LABELS[announcement.tone]}</Property>
        <Property label="Dismissible">{announcement.dismissible ? "Yes" : "No"}</Property>
        <Property label="Link">
          {linkUrl ? (
            <>
              {linkLabel}
              <Text color="fg.muted">
                {linkUrl.startsWith("https://") ? (
                  <ChakraLink href={linkUrl} target="_blank" rel="noreferrer">
                    {linkUrl}
                  </ChakraLink>
                ) : (
                  linkUrl
                )}
              </Text>
            </>
          ) : (
            "None"
          )}
        </Property>
        <Property label="Published">
          <RelativeTime value={announcement.publishedAt} absolute withTime />
        </Property>
        <Property label="Updated">
          <RelativeTime value={announcement.updatedAt} absolute withTime />
        </Property>
      </PropertyList>
      <TechnicalDetails>
        <PropertyList>
          <Property label="ID">
            <CopyableId value={announcement.id} label="announcement ID" />
          </Property>
        </PropertyList>
      </TechnicalDetails>
    </>
  );
}
