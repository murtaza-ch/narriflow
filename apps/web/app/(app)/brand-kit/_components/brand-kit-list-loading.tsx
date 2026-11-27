import { Box, Flex, Grid, Stack } from "@chakra-ui/react";
import { PageHeader } from "@narriflow/ui/components/page-header";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";
import { BrandTabsLoading } from "./brand-kit-loading";

/** Brand kit, Brands tab: the title, the tab bar, and the brand cards in their 1/2/3-column grid. */
export function BrandKitListLoading() {
  return (
    <LoadingScreen label="Loading Brand kit">
      <PageHeader title="Brand kit" />
      <Stack gap="6">
        <BrandTabsLoading labels={["Brands", "Caption styles", "Fonts"]} counted={["Brands", "Caption styles", "Fonts"]} />
        <Grid templateColumns={{ base: "1fr", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" }} gap="4">
          {[0, 1, 2].map((index) => (
            <BrandCardLoading key={index} />
          ))}
        </Grid>
      </Stack>
    </LoadingScreen>
  );
}

/** A brand card: 16:9 cover, then mark + name + what's set + palette dots. */
function BrandCardLoading() {
  return (
    <Box bg="bg.subtle" borderRadius="l3" overflow="hidden">
      <Bone aspectRatio={16 / 9} borderRadius="0" />
      <Flex align="center" gap="3" p="4">
        <Bone boxSize="10" borderRadius="10px" flexShrink={0} />
        <Stack gap="2.5" flex="1" minW="0">
          <Bone h="4" w="36" maxW="full" />
          <Bone h="3.5" w="52" maxW="full" />
        </Stack>
        <Bone h="3.5" w="50px" borderRadius="full" flexShrink={0} />
      </Flex>
    </Box>
  );
}
