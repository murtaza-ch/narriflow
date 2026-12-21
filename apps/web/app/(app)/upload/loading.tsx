import { Flex, SimpleGrid, Stack, Text } from "@chakra-ui/react";
import { Bone, LoadingScreen } from "@narriflow/ui/components/page-loading";

/**
 * Mirrors the composer the import opens on: the heading, the two mode cards,
 * and the field with its source switch and button. Labels are real; the
 * controls are bones. The cloud pickers row depends on the deployment's
 * configuration and is left out.
 */
export default function Loading() {
  return (
    <LoadingScreen label="Loading import" gap="6" maxW="640px" mx="auto" pt={{ base: "2", md: "8" }}>
      <Stack gap="1.5" align="center">
        <Text textStyle="title" fontSize={{ base: "22px", md: "26px" }} fontWeight="560" letterSpacing="-0.02em">
          What are we making?
        </Text>
        <Text fontSize="13.5px" color="fg.muted">
          Choose clips or captions, then add a link or a file.
        </Text>
      </Stack>
      <Stack gap="3" w="full">
        <SimpleGrid columns={2} gap="2.5">
          <Bone h="70px" borderRadius="18px" />
          <Bone h="70px" borderRadius="18px" />
        </SimpleGrid>
        <Flex align="center" gap="2" p="2" h="60px" bg="bg.panel" borderRadius="20px">
          <Bone w="82px" h="44px" borderRadius="14px" flexShrink={0} />
          <Bone flex="1" h="20px" borderRadius="control" />
          <Bone w="120px" h="44px" borderRadius="13px" flexShrink={0} />
        </Flex>
      </Stack>
    </LoadingScreen>
  );
}
