import { Box } from "@chakra-ui/react";
import { AnnouncementBanner } from "@narriflow/ui/components/announcement-banner";
import type { AnnouncementForm } from "./form";

/** The banner as the customer app draws it. Its link and close button do nothing here. */
export function AnnouncementPreview({
  announcement,
}: {
  announcement: Pick<AnnouncementForm, "tone" | "title" | "body" | "linkLabel" | "linkUrl" | "dismissible">;
}) {
  const { tone, title, body, linkLabel, linkUrl, dismissible } = announcement;
  return (
    <Box role="group" aria-label="Preview" borderWidth="1px" borderColor="border.subtle" borderRadius="l2" overflow="hidden">
      <AnnouncementBanner
        tone={tone}
        title={title || "Title"}
        body={body || "Message"}
        link={
          linkLabel && linkUrl ? (
            <a href={linkUrl} target="_blank" rel="noreferrer" onClick={(event) => event.preventDefault()}>
              {linkLabel}
            </a>
          ) : undefined
        }
        onDismiss={dismissible ? () => {} : undefined}
      />
    </Box>
  );
}
