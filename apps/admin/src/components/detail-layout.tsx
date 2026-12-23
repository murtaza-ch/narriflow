import { Avatar, Box, Breadcrumb, Flex, Grid, Heading, Stack } from "@chakra-ui/react";
import { Link, useLocation } from "@tanstack/react-router";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { ReactNode } from "react";
import { navItemFor } from "../lib/navigation";
import { CONTENT_WIDTH, DetailTabs, type PageTab, useDocumentTitle } from "./page";

export { DetailTabs, type PageTab as DetailTab } from "./page";

/**
 * One record: where it sits, who it is, what is wrong, then tabs. With tabs,
 * this is the parent route and `children` is its `<Outlet />`.
 */
export function DetailLayout({
  title,
  imageUrl,
  badges,
  meta,
  actions,
  attention,
  tabs,
  aside,
  children,
}: {
  title: string;
  /** The record's picture; without one its initial stands in. */
  imageUrl?: string | null;
  /** Status, only when it says more than "normal". */
  badges?: ReactNode;
  /** One line of facts: plan, owner, ID, renewal. */
  meta?: ReactNode;
  /** One primary button, then an actions menu. */
  actions?: ReactNode;
  /** What is wrong, directly under the header. */
  attention?: ReactNode;
  tabs?: readonly PageTab[];
  /** @deprecated A rail belongs to the tab that needs it: use `RecordColumns` there. */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  useDocumentTitle(title);
  const parent = navItemFor(useLocation({ select: (location) => location.pathname }));
  const body = (
    <Stack gap="4" minW="0">
      {tabs ? <DetailTabs tabs={tabs} /> : null}
      {children}
    </Stack>
  );

  return (
    <Stack gap="4" w="full" maxW={CONTENT_WIDTH.record} mx="auto">
      <Stack gap="3" as="header">
        {parent ? (
          // The phone bar already carries the way back.
          <Breadcrumb.Root size="sm" display={{ base: "none", lg: "block" }}>
            <Breadcrumb.List flexWrap="nowrap" fontSize="12px" lineHeight="16px">
              <Breadcrumb.Item>
                <Breadcrumb.Link asChild color="fg.muted">
                  <Link to={parent.to}>{parent.label}</Link>
                </Breadcrumb.Link>
              </Breadcrumb.Item>
              <Breadcrumb.Separator>/</Breadcrumb.Separator>
              <Breadcrumb.Item minW="0">
                <Breadcrumb.CurrentLink truncate maxW="48ch">
                  {title}
                </Breadcrumb.CurrentLink>
              </Breadcrumb.Item>
            </Breadcrumb.List>
          </Breadcrumb.Root>
        ) : null}
        <Flex justify="space-between" align="center" gap="3" wrap="wrap">
          <Flex align="center" gap="3" minW="0" flex="1 1 280px">
            <Avatar.Root shape="rounded" boxSize="10" flexShrink={0} aria-hidden>
              <Avatar.Fallback name={title} fontSize="14px" />
              {imageUrl ? <Avatar.Image src={imageUrl} alt="" /> : null}
            </Avatar.Root>
            <Stack gap="0.5" minW="0">
              <Flex align="center" columnGap="3" rowGap="1" wrap="wrap">
                <Heading
                  as="h1"
                  fontSize="22px"
                  lineHeight="28px"
                  fontWeight="600"
                  letterSpacing="-0.02em"
                  overflowWrap="anywhere"
                >
                  {title}
                </Heading>
                {badges}
              </Flex>
              {meta ? (
                <Flex align="center" columnGap="3" rowGap="0.5" wrap="wrap" fontSize="13px" lineHeight="20px" color="fg.muted">
                  {meta}
                </Flex>
              ) : null}
            </Stack>
          </Flex>
          {actions ? (
            <Flex gap="2" wrap="wrap" align="center">
              {actions}
            </Flex>
          ) : null}
        </Flex>
      </Stack>
      {attention}
      {aside ? <RecordColumns rail={aside}>{body}</RecordColumns> : body}
    </Stack>
  );
}

/** A tab's main column beside a 320px rail; the rail follows below when narrow. */
export function RecordColumns({ rail, children }: { rail: ReactNode; children: ReactNode }) {
  return (
    <Grid templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 1fr) 320px" }} gap="4" alignItems="start">
      <Box minW="0">{children}</Box>
      <Stack as="aside" gap="4" minW="0">
        {rail}
      </Stack>
    </Grid>
  );
}

/** A record while it loads, in the shape of what replaces it. */
export function DetailLoading() {
  return (
    <Stack gap="4" w="full" maxW={CONTENT_WIDTH.record} mx="auto" aria-busy>
      <Bone h="4" w="40" />
      <Flex align="center" gap="3">
        <Bone h="10" w="10" />
        <Stack gap="1.5">
          <Bone h="6" w="56" />
          <Bone h="4" w="72" />
        </Stack>
      </Flex>
      <Bone h="9" w="full" />
      <Bone h="64" w="full" />
    </Stack>
  );
}
