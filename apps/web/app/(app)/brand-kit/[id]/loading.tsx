import { Box, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";
import { BrandColorsLoading } from "../_components/brand-kit-loading";
import { Panel } from "../_components/brand-kit-ui";

/** The breakpoints of `BrandStudio` (`STUDIO_RAIL_QUERY`, `STUDIO_PREVIEW_QUERY`), as CSS so the server-drawn skeleton matches. */
const RAIL = "@media (min-width: 1440px)";
const PREVIEW = "@media (min-width: 1280px)";
const SECTIONS = ["Logo", "Colors", "Looks", "Title", "Layout", "Intro & outro", "Music", "Fonts", "Voice", "Publishing"];

/** The brand studio: header, the section rail (chips on narrower screens), the first sections and the preview. */
export default function BrandProfileLoading() {
  return (
    <LoadingScreen label="Loading brand">
      <Flex align="center" justify="space-between" gap={{ base: "3", md: "4" }} wrap="wrap">
        <Flex align="center" gap={{ base: "2", md: "3" }} minW="0" flex="1">
          <Bone boxSize="9" borderRadius="control" ms="-2" />
          <Bone boxSize="11" borderRadius="10px" flexShrink={0} />
          <Flex h="11" align="center" minW="0" flex="1">
            <Bone h="7" w="56" maxW="full" />
          </Flex>
        </Flex>
        <Flex gap="2" align="center">
          <Bone h="8" w="28" borderRadius="control" />
          <Bone boxSize="8" borderRadius="control" />
        </Flex>
      </Flex>

      <Flex gap="1.5" py="2.5" overflow="hidden" css={{ [RAIL]: { display: "none" } }}>
        <Bone h="8" w="10" borderRadius="full" flexShrink={0} />
        {SECTIONS.map((label) => (
          <Flex key={label} h="8" px="3" align="center" flexShrink={0} borderRadius="full" bg="bg.subtle" fontSize="13px" fontWeight="500" color="fg.muted" whiteSpace="nowrap">
            {label}
          </Flex>
        ))}
      </Flex>

      <Grid
        templateColumns="minmax(0, 1fr)"
        gap="5"
        alignItems="start"
        css={{ [PREVIEW]: { gridTemplateColumns: "minmax(0, 1fr) 300px", gap: "32px" }, [RAIL]: { gridTemplateColumns: "168px minmax(0, 1fr) 300px" } }}
      >
        <Stack gap="4" display="none" css={{ [RAIL]: { display: "flex" } }}>
          <Flex align="center" gap="3">
            <Bone boxSize="9" borderRadius="full" />
            <Bone h="4" w="12" />
          </Flex>
          <Stack gap="0.5">
            {SECTIONS.map((label, index) => (
              <Flex key={label} h="9" px="3" align="center" borderRadius="l2" bg={index === 0 ? "bg.soft" : undefined} fontSize="13.5px" fontWeight="500" color={index === 0 ? "fg" : "fg.muted"}>
                {label}
              </Flex>
            ))}
          </Stack>
        </Stack>

        <Flex align="center" gap="3" p="2.5" bg="bg.subtle" borderRadius="l3" css={{ [PREVIEW]: { display: "none" } }}>
          <Bone w="9" aspectRatio={9 / 16} borderRadius="6px" />
          <Text fontSize="14px" fontWeight="500">
            Preview
          </Text>
        </Flex>

        <Stack gap="5" minW="0">
          <Panel title="Logo">
            <Bone minH="36" borderRadius="l2" />
          </Panel>
          <Panel title="Colors">
            <BrandColorsLoading />
          </Panel>
          <Panel title="Looks">
            <Grid templateColumns={{ base: "repeat(2, minmax(0, 1fr))", md: "repeat(3, minmax(0, 1fr))" }} gap="4">
              {Array.from({ length: 3 }, (_, index) => (
                <Bone key={index} aspectRatio={9 / 16} borderRadius="l2" />
              ))}
            </Grid>
          </Panel>
        </Stack>

        <Stack gap="4" align="center" display="none" css={{ [PREVIEW]: { display: "flex" } }}>
          <Bone h="8" w="56" borderRadius="control" />
          <Flex w="full" justify="center" minH="540px" align="center">
            <Box w="full" maxW="300px">
              <Bone w="full" aspectRatio={9 / 16} borderRadius="18px" bg="studio.subtle" />
            </Box>
          </Flex>
          <Bone h="8" w="64" borderRadius="control" />
        </Stack>
      </Grid>
    </LoadingScreen>
  );
}
