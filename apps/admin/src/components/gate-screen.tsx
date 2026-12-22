import { Flex, Stack, Text } from "@chakra-ui/react";
import { Spinner } from "@narriflow/ui/components/spinner";
import type { ReactNode } from "react";
import { AdminLogo } from "./admin-logo";

/** The centred page shown before the dashboard: loading, sign-in and refusals. */
export function GateScreen({ children }: { children: ReactNode }) {
  return (
    <Flex as="main" direction="column" align="center" justify="center" gap="6" minH="100dvh" p="6">
      <AdminLogo size="lg" />
      {children}
    </Flex>
  );
}

export function GateLoading() {
  return (
    <GateScreen>
      <Spinner size="md" />
    </GateScreen>
  );
}

export function GateMessage({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <GateScreen>
      <Stack role="alert" align="center" textAlign="center" gap="3" maxW="44ch">
        <Text as="h1" textStyle="title" fontSize="18px">
          {title}
        </Text>
        <Stack fontSize="14px" color="fg.muted" gap="2">
          {children}
        </Stack>
        <Flex gap="2" wrap="wrap" justify="center">
          {actions}
        </Flex>
      </Stack>
    </GateScreen>
  );
}
