import { Stack } from "@chakra-ui/react";
import { adminAnnouncementOptions } from "@narriflow/api-client/admin/announcements";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { AnnouncementEditor, EndAnnouncement, PublishAnnouncement } from "./actions";
import { audienceText, StateBadge, TONE_LABELS, windowText } from "./labels";
import { AnnouncementPreview } from "./preview";

export function AnnouncementDrawer({ id, onClose }: { id: string | undefined; onClose(): void }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery({ ...adminAnnouncementOptions(transport, scope, id ?? ""), enabled: id !== undefined });
  const announcement = result.data;
  const canManage = useCan("announcements.manage");

  return (
    <DetailDrawer
      open={id !== undefined}
      title={announcement?.title ?? "Announcement"}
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
        <Stack gap="4">
          <AnnouncementPreview
            announcement={{ ...announcement, linkLabel: announcement.linkLabel ?? "", linkUrl: announcement.linkUrl ?? "" }}
          />
          <PropertyList>
            <Property label="State">
              <StateBadge state={announcement.state} />
            </Property>
            <Property label="Tone">{TONE_LABELS[announcement.tone]}</Property>
            <Property label="Plans">{audienceText(announcement)}</Property>
            <Property label="Window">{windowText(announcement)}</Property>
            <Property label="Closable">{announcement.dismissible ? "Yes" : "No"}</Property>
            <Property label="Link">{announcement.linkUrl}</Property>
            <Property label="Published">
              <RelativeTime value={announcement.publishedAt} />
            </Property>
            <Property label="Updated">
              <RelativeTime value={announcement.updatedAt} />
            </Property>
            <Property label="ID">
              <CopyableId value={announcement.id} label="announcement ID" />
            </Property>
          </PropertyList>
        </Stack>
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="40" w="full" />
      )}
    </DetailDrawer>
  );
}
