import { Box, Grid, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

export function PropertyList({ children }: { children: ReactNode }) {
  return (
    <Grid
      as="dl"
      templateColumns="minmax(96px, max-content) minmax(0, 1fr)"
      columnGap="4"
      rowGap="2"
      fontSize="13px"
      lineHeight="20px"
      minW="0"
    >
      {children}
    </Grid>
  );
}

export function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Text as="dt" color="fg.muted">
        {label}
      </Text>
      {/* Emails and IDs have no spaces: they wrap anywhere rather than leave the panel. */}
      <Box as="dd" minW="0" overflowWrap="anywhere" css={{ "& > *": { minWidth: 0, maxWidth: "100%" } }}>
        {children ?? "—"}
      </Box>
    </>
  );
}
