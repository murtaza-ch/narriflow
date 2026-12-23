import { Box, Flex } from "@chakra-ui/react";

/** Which data this is. Production is marked as the one to be careful with. */
export function EnvironmentLabel({ environment }: { environment: "development" | "production" }) {
  const production = environment === "production";
  return (
    <Flex align="center" gap="1.5" fontSize="12px" lineHeight="16px" color={production ? "warning.fg" : "fg.muted"}>
      <Box boxSize="1.5" borderRadius="full" bg={production ? "warning.solid" : "fg.subtle"} aria-hidden />
      {production ? "Production" : "Development"}
    </Flex>
  );
}
