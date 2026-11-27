import { Box, Flex, Grid, Stack } from "@chakra-ui/react";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";

/** Mirrors the Recipe editor: back and name with the save actions, six steps on the drawn line, and the preview beside them. */
export default function RecipeEditorLoading() {
  return (
    <LoadingScreen label="Loading Recipe">
      <Flex align="center" justify="space-between" gap="3" wrap="wrap">
        <Flex align="center" gap="2" minW="0" flex="1 1 280px">
          <Bone boxSize="9" borderRadius="control" ms="-2" />
          <Bone h="8" w="64" maxW="70%" />
        </Flex>
        <Flex gap="2">
          <Bone h="10" w="40" borderRadius="control" />
          <Bone h="10" w="32" borderRadius="control" />
        </Flex>
      </Flex>
      <Grid templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 1fr) 340px" }} gap={{ base: "5", lg: "8" }} alignItems="start">
        <Stack gap="0">
          {[0, 1, 2, 3, 4, 5].map((step) => (
            <Flex key={step} gap={{ base: "3", md: "4" }}>
              <Flex direction="column" align="center" flexShrink={0}>
                <Bone boxSize="9" mt="3" borderRadius="full" />
                {step < 5 ? <Box flex="1" w="2px" my="1.5" bg="bg.emphasized" borderRadius="full" minH="4" /> : null}
              </Flex>
              <Box flex="1" minW="0" pb={step < 5 ? "3" : "0"}>
                <Stack gap="1.5" px="4" py="3.5" borderRadius="l3" bg="bg.subtle">
                  <Bone h="4.5" w="24" />
                  <Bone h="3.5" w="56" maxW="80%" />
                </Stack>
              </Box>
            </Flex>
          ))}
        </Stack>
        <Stack gap="5" order={{ base: -1, lg: 0 }} display={{ base: "none", lg: "flex" }}>
          <Flex justify="center" py="4" borderRadius="l3" bg="bg.soft">
            <Bone w="212px" aspectRatio={9 / 16} borderRadius="14px" />
          </Flex>
          <Stack gap="2">
            <Bone h="4.5" w="40" />
            <Bone h="3.5" w="full" />
            <Bone h="3.5" w="5/6" />
            <Bone h="3.5" w="2/3" />
          </Stack>
        </Stack>
      </Grid>
    </LoadingScreen>
  );
}
