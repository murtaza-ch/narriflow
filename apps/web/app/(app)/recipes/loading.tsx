import { Box, Flex, Grid, Stack } from "@chakra-ui/react";
import { PageHeader } from "@narriflow/ui/components/page-header";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";

/**
 * Mirrors /recipes: header with "New Recipe", a grid of Recipe cards (look
 * cover, name and brand, step chips, usage line), then the starters row.
 */
export default function Loading() {
  return (
    <LoadingScreen label="Loading Recipes">
      <PageHeader title="Recipes" actions={<Bone h="10" w="32" borderRadius="control" />} />
      <Stack gap="10">
        <Grid templateColumns={{ base: "1fr", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" }} gap="4">
          {[0, 1, 2].map((recipe) => (
            <Stack key={recipe} gap="0" bg="bg.subtle" borderRadius="l3" overflow="hidden" minW="0">
              <Flex h="236px" align="center" justify="center" bg="bg.soft">
                <Bone w="118px" aspectRatio={9 / 16} borderRadius="12px" />
              </Flex>
              <Stack gap="3.5" p="4">
                <Stack gap="1.5">
                  <Bone h="5" w="40" maxW="70%" />
                  <Bone h="4" w="28" maxW="50%" />
                </Stack>
                <Flex gap="1.5" wrap="wrap">
                  {["28", "20", "24"].map((width, chip) => (
                    <Bone key={chip} h="7" w={width} borderRadius="8px" />
                  ))}
                </Flex>
                <Bone h="3.5" w="44" maxW="full" />
              </Stack>
            </Stack>
          ))}
        </Grid>
        <Stack gap="4">
          <Bone h="5" w="36" />
          <Grid templateColumns="repeat(auto-fill, minmax(min(100%, 236px), 1fr))" gap="4">
            {[0, 1, 2, 3, 4].map((starter) => (
              <Box key={starter} bg="bg.subtle" borderRadius="l3" overflow="hidden">
                <Bone h="136px" borderRadius="0" />
                <Stack gap="2" p="4">
                  <Bone h="4.5" w="32" />
                  <Bone h="3.5" w="full" />
                  <Bone h="3.5" w="2/3" />
                </Stack>
              </Box>
            ))}
          </Grid>
        </Stack>
      </Stack>
    </LoadingScreen>
  );
}
