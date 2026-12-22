import { Box, Flex, Grid, Heading, Stack } from "@chakra-ui/react";
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useBreadcrumbLabel } from "./shell/breadcrumbs";
import { useDocumentTitle } from "./page";

export interface DetailTab {
  label: ReactNode;
  link: LinkProps;
}

/**
 * One record: header, tabs, a main column and a side column that stays in view.
 * With tabs, this is the parent route and `children` is its `<Outlet />`.
 */
export function DetailLayout({
  title,
  badges,
  meta,
  actions,
  tabs,
  aside,
  children,
}: {
  title: string;
  badges?: ReactNode;
  /** A line under the title: ID, email, created date. */
  meta?: ReactNode;
  actions?: ReactNode;
  tabs?: readonly DetailTab[];
  aside?: ReactNode;
  children?: ReactNode;
}) {
  useDocumentTitle(title);
  useBreadcrumbLabel(title);

  return (
    <Stack gap="5">
      <Flex as="header" justify="space-between" align="flex-start" gap="4" wrap="wrap">
        <Stack gap="1" minW="0">
          <Flex align="center" gap="2" wrap="wrap">
            <Heading as="h1" textStyle="title" fontSize="22px" overflowWrap="anywhere">
              {title}
            </Heading>
            {badges}
          </Flex>
          {meta ? (
            <Flex align="center" gap="3" wrap="wrap" fontSize="13px" color="fg.muted">
              {meta}
            </Flex>
          ) : null}
        </Stack>
        {actions ? (
          <Flex gap="2" wrap="wrap">
            {actions}
          </Flex>
        ) : null}
      </Flex>
      <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: aside ? "minmax(0, 1fr) 300px" : "minmax(0, 1fr)" }} gap="5" alignItems="start">
        <Box minW="0">
          {tabs ? <DetailTabs tabs={tabs} /> : null}
          {children}
        </Box>
        {aside ? (
          <Stack as="aside" gap="4" minW="0" position={{ xl: "sticky" }} top="4">
            {aside}
          </Stack>
        ) : null}
      </Grid>
    </Stack>
  );
}

/** Each tab is a child route, so a tab's code and reads load when it is opened. */
export function DetailTabs({ tabs }: { tabs: readonly DetailTab[] }) {
  return (
    <Flex as="nav" aria-label="Sections" gap="4" overflowX="auto" borderBottomWidth="1px" borderColor="border.subtle" mb="4">
      {tabs.map((tab) => (
        <Box
          // Tabs of one route differ only in their params.
          key={JSON.stringify([tab.link.to, tab.link.params])}
          asChild
          flexShrink={0}
          py="2.5"
          px="1"
          fontSize="sm"
          fontWeight="500"
          color="fg.muted"
          borderBottomWidth="2px"
          borderColor="transparent"
          mb="-1px"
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
  );
}
