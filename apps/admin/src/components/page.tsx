import { Box, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { Link, type LinkProps, useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { ScrollStrip } from "./scroll-strip";

/** Lists and analytics read wider than records. */
export const CONTENT_WIDTH = { list: "1440px", record: "1200px" } as const;

export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Narriflow admin`;
  }, [title]);
}

/**
 * A root page. Its header row is the top of the sheet: title left, actions
 * right. Where the sidebar is hidden the top bar already shows the title.
 */
export function Page({
  title,
  note,
  description,
  actions,
  tabs,
  width = "list",
  children,
}: {
  title: string;
  /** One muted line, only when it says something the title does not. */
  note?: ReactNode;
  /** @deprecated Use `note`, or nothing when it restates the title. */
  description?: ReactNode;
  actions?: ReactNode;
  tabs?: readonly PageTab[];
  width?: keyof typeof CONTENT_WIDTH;
  children: ReactNode;
}) {
  useDocumentTitle(title);
  const line = note ?? description;
  return (
    <Stack gap="4" w="full" maxW={CONTENT_WIDTH[width]} mx="auto">
      <Box as="header" css={!actions && !line ? { "@media (max-width: 1023.98px)": { marginBottom: "-16px" } } : undefined}>
        <Flex align="center" justify="space-between" gap="3" wrap="wrap" minH={{ lg: "9" }}>
          <Heading
            as="h1"
            fontSize="22px"
            lineHeight="28px"
            fontWeight="600"
            letterSpacing="-0.02em"
            srOnly={{ base: true, lg: false }}
          >
            {title}
          </Heading>
          {actions ? (
            <Flex align="center" gap="2" wrap="wrap" ms="auto">
              {actions}
            </Flex>
          ) : null}
        </Flex>
        {line ? (
          <Text fontSize="13px" lineHeight="20px" color="fg.muted" mt="1">
            {line}
          </Text>
        ) : null}
      </Box>
      {tabs ? <DetailTabs tabs={tabs} /> : null}
      {children}
    </Stack>
  );
}

export interface PageTab {
  label: ReactNode;
  link: LinkProps;
}

/** Each tab is a child route, so a tab's code and reads load when it is opened. */
export function DetailTabs({ tabs }: { tabs: readonly PageTab[] }) {
  const path = useLocation({ select: (location) => location.pathname });
  return (
    <Box as="nav" aria-label="Sections" flexShrink={0} borderBottomWidth="1px" borderColor="border.subtle">
      <ScrollStrip current={path}>
        <Flex gap="4" w="max-content">
          {tabs.map((tab) => (
            <Box
              // Tabs of one route differ only in their params.
              key={JSON.stringify([tab.link.to, tab.link.params])}
              asChild
              flexShrink={0}
              py="2.5"
              px="1"
              fontSize="13px"
              lineHeight="20px"
              fontWeight="500"
              color="fg.muted"
              borderBottomWidth="2px"
              borderColor="transparent"
              _hover={{ color: "fg" }}
              _currentPage={{ color: "fg", borderColor: "accent.solid" }}
              _focusVisible={{ outlineOffset: "-2px" }}
            >
              <Link {...tab.link} activeOptions={{ exact: true, includeSearch: false }} replace resetScroll={false}>
                {tab.label}
              </Link>
            </Box>
          ))}
        </Flex>
      </ScrollStrip>
    </Box>
  );
}
