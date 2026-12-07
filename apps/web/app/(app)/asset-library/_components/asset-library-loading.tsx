import { Box, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";
import { LibraryGrid } from "./library-grid";

function Tiles({ count }: { count: number }) {
  return (
    <LibraryGrid>
      {Array.from({ length: count }, (_, index) => (
        <Box as="li" key={index} minW="0">
          <Bone w="full" h="auto" aspectRatio="16 / 9" borderRadius="l3" />
          <Bone h="3.5" w="70%" mt="3" />
        </Box>
      ))}
    </LibraryGrid>
  );
}

/** The sections under the header while the summary loads. */
export function AssetLibraryBodyLoading() {
  return (
    <Stack gap="8" minW="0" aria-busy="true">
      <Flex direction={{ base: "column", sm: "row" }} align={{ base: "flex-start", sm: "center" }} justify="space-between" gap={{ base: "3", sm: "4" }}>
        <Heading as="h1" textStyle="title" fontSize={{ base: "24px", md: "30px" }}>
          Asset library
        </Heading>
        <Bone h="4" w="240px" maxW="full" />
      </Flex>
      <Stack gap="4">
        <Text as="h2" fontSize="17px" fontWeight="550" color="fg">
          Fonts
        </Text>
        <Tiles count={3} />
      </Stack>
      <Stack gap="4">
        <Text as="h2" fontSize="17px" fontWeight="550" color="fg">
          Media
        </Text>
        <Flex gap="6">
          {[40, 52, 48, 40].map((width, index) => (
            <Bone key={index} h="4" w={`${width}px`} />
          ))}
        </Flex>
        <Tiles count={6} />
      </Stack>
    </Stack>
  );
}

/** The route skeleton: chrome renders first, then this until the page has its Workspace and summary. */
export function AssetLibraryLoading() {
  return (
    <LoadingScreen label="Loading the Asset library">
      <AssetLibraryBodyLoading />
    </LoadingScreen>
  );
}
