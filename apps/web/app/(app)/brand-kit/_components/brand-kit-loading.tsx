import { Box, Flex, Grid, Heading, Stack, Text } from "@chakra-ui/react";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";
import { Panel } from "./brand-kit-ui";

/** Loading twins of the Brand kit pieces that more than one route renders. */

/** The tab bar of `BrandTabs`: real labels, the first one current, bones for the counts. */
export function BrandTabsLoading({ labels, counted = [] }: { labels: string[]; counted?: string[] }) {
  return (
    <Flex gap="6" borderBottomWidth="1px" borderColor="border.subtle" overflow="hidden">
      {labels.map((label, index) => (
        <Flex
          key={label}
          position="relative"
          align="center"
          gap="1.5"
          py="3"
          fontSize="14px"
          fontWeight="500"
          whiteSpace="nowrap"
          color={index === 0 ? "fg" : "fg.muted"}
        >
          {label}
          {counted.includes(label) ? <Bone h="4" w="5" borderRadius="full" /> : null}
          {index === 0 ? <Box position="absolute" left="0" right="0" bottom="-1px" h="2px" borderRadius="full" bg="accent.solid" /> : null}
        </Flex>
      ))}
    </Flex>
  );
}

/** A real field label over a bone the size of its control. */
export function FieldLoading({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <Stack gap="1.5">
      <Stack gap="0.5">
        <Text fontSize="13px" fontWeight="500">
          {label}
        </Text>
        {hint ? (
          <Text fontSize="12px" color="fg.subtle">
            {hint}
          </Text>
        ) : null}
      </Stack>
      {children}
    </Stack>
  );
}

/** `BrandColorTiles` and `BrandColorPreview`: three swatch tiles with the palette's title card beside them. */
export function BrandColorsLoading({ roles = ["Primary", "Secondary", "Signal"] }: { roles?: string[] }) {
  return (
    <Flex gap="3" wrap="wrap" align="flex-start">
      <Grid templateColumns="repeat(3, minmax(0, 120px))" gap="3" flexShrink={0}>
        {roles.map((role) => (
          <Box key={role}>
            <Bone h="88px" borderRadius="l2" />
            <Stack gap="0" mt="2.5">
              <Text fontSize="13px" fontWeight="500">
                {role}
              </Text>
              <Flex h="4.5" align="center">
                <Bone h="3" w="16" />
              </Flex>
            </Stack>
          </Box>
        ))}
      </Grid>
      <Bone flex="1" minW="44" h="88px" borderRadius="l2" />
    </Flex>
  );
}

function SliderLoading({ label }: { label: string }) {
  return (
    <Stack gap="0">
      <Flex align="center" justify="space-between" mb="1.5" fontSize="13px" fontWeight="500">
        {label}
        <Bone h="3" w="8" />
      </Flex>
      <Flex h="3.5" align="center">
        <Bone h="3px" w="full" borderRadius="full" />
      </Flex>
    </Stack>
  );
}

/**
 * The caption style editor (`TemplateForm`) shared by /brand-kit/styles/new and
 * /brand-kit/styles/[id]: title row, the look gallery and caption text panels, and the phone preview.
 */
export function StyleEditorLoading({ mode }: { mode: "create" | "edit" }) {
  const create = mode === "create";
  return (
    <LoadingScreen label={create ? "Loading new style" : "Loading style"}>
      <Flex align="center" justify="space-between" gap="4" wrap="wrap">
        <Flex align="center" gap="3" minW="0" flex="1">
          <Bone boxSize="9" borderRadius="control" ms="-2" />
          <Stack gap="0.5" minW="0" flex="1">
            <Flex h="11" align="center">
              {create ? (
                <Heading as="h1" textStyle="title" fontSize={{ base: "22px", md: "28px" }}>
                  Untitled style
                </Heading>
              ) : (
                <Bone h="7" w="64" maxW="full" />
              )}
            </Flex>
            <Text fontSize="13px" color="fg.muted">
              {create ? "Styles apply when you import a video." : "Changes apply to new projects only."}
            </Text>
          </Stack>
        </Flex>
        <Flex gap="2">
          <Bone h="9" w="16" borderRadius="control" />
          <Bone h="9" w={create ? "96px" : "104px"} borderRadius="control" />
        </Flex>
      </Flex>

      <Grid templateColumns={{ base: "1fr", lg: "minmax(0, 1fr) 340px" }} gap={{ base: "8", lg: "10" }} alignItems="start">
        <Stack gap="5" minW="0">
          <Panel title="Caption look" action={<Bone h="3" w="16" />}>
            <Stack gap="3">
              <Bone h="8" borderRadius="control" />
              <Flex gap="1.5" overflow="hidden">
                {Array.from({ length: 7 }, (_, index) => (
                  <Bone key={index} h="7" w="16" flexShrink={0} borderRadius="full" />
                ))}
              </Flex>
              <Grid templateColumns="repeat(auto-fill, minmax(112px, 1fr))" gap="3" rowGap="4" maxH="440px" overflow="hidden">
                {Array.from({ length: 8 }, (_, index) => (
                  <Box key={index}>
                    <Bone aspectRatio={4 / 5} borderRadius="l2" />
                    <Flex h="4.5" mt="1.5" align="center">
                      <Bone h="3" w="12" />
                    </Flex>
                  </Box>
                ))}
              </Grid>
            </Stack>
          </Panel>

          <Panel title="Caption text">
            <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="5">
              <FieldLoading label="Font">
                <Bone h="9" borderRadius="control" />
              </FieldLoading>
              <FieldLoading label="Animation">
                <Bone h="9" borderRadius="control" />
              </FieldLoading>
            </Grid>
            <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="5">
              <SliderLoading label="Font size" />
              <SliderLoading label="Outline" />
            </Grid>
            <Flex gap="5" wrap="wrap">
              <FieldLoading label="Position">
                <Bone h="9" w="48" borderRadius="control" />
              </FieldLoading>
              <FieldLoading label="Shadow">
                <Bone h="9" w="52" borderRadius="control" />
              </FieldLoading>
              <FieldLoading label="Case">
                <Bone h="9" w="52" borderRadius="control" />
              </FieldLoading>
            </Flex>
            <Flex gap="5" wrap="wrap">
              {["Text", "Highlight"].map((label) => (
                <FieldLoading key={label} label={label}>
                  <Bone h="9" w="32" borderRadius="control" />
                </FieldLoading>
              ))}
            </Flex>
          </Panel>
        </Stack>

        <Stack gap="4" align="center" justifySelf="center" w="full" maxW="340px">
          <Bone w="full" maxW="300px" aspectRatio={9 / 16} borderRadius="18px" bg="studio.subtle" />
          <Stack gap="2" align="center">
            <Flex gap="1.5">
              {Array.from({ length: 6 }, (_, index) => (
                <Bone key={index} boxSize="7" borderRadius="full" />
              ))}
            </Flex>
            <Flex h="4.5" align="center">
              <Bone h="3" w="44" />
            </Flex>
          </Stack>
        </Stack>
      </Grid>
    </LoadingScreen>
  );
}
