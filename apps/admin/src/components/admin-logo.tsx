import { Flex, Text } from "@chakra-ui/react";
import { Logo } from "@narriflow/ui/components/logo";

export function AdminLogo({ size = "md", showWordmark = true }: { size?: "md" | "lg"; showWordmark?: boolean }) {
  return (
    <Flex align="center" gap="2">
      <Logo size={size} showWordmark={showWordmark} />
      {showWordmark ? (
        <Text fontSize={size === "lg" ? "13px" : "12px"} color="fg.muted">
          Admin
        </Text>
      ) : null}
    </Flex>
  );
}
