import { Box, Stack, Text, Theme } from "@chakra-ui/react";
import { AnnouncementBanner } from "@narriflow/ui/components/announcement-banner";
import type { AnnouncementForm } from "./form";

type Previewed = Pick<AnnouncementForm, "tone" | "title" | "body" | "linkLabel" | "linkUrl" | "dismissible">;

/**
 * The banner as the customer app draws it, on a light and a dark page: a person
 * reads either. Its link and close button do nothing here.
 */
export function AnnouncementPreview({ announcement }: { announcement: Previewed }) {
  return (
    <Stack role="group" aria-label="Preview" gap="3" minW="0">
      <Page appearance="light" label="Light" announcement={announcement} />
      <Page appearance="dark" label="Dark" announcement={announcement} />
    </Stack>
  );
}

function Page({ appearance, label, announcement }: { appearance: "light" | "dark"; label: string; announcement: Previewed }) {
  const { tone, title, body, linkLabel, linkUrl, dismissible } = announcement;
  return (
    <Box minW="0">
      <Text fontSize="12px" lineHeight="16px" color="fg.muted" mb="1">
        {label}
      </Text>
      <Theme appearance={appearance} borderWidth="1px" borderColor="border.card" borderRadius="l2" overflow="hidden">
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
        {/* A suggestion of the page under the banner. */}
        <Stack gap="2" px="4" py="3" aria-hidden>
          <Box h="2" w="28" borderRadius="full" bg="bg.soft" />
          <Box h="2" w="3/5" borderRadius="full" bg="bg.soft" />
        </Stack>
      </Theme>
    </Box>
  );
}
