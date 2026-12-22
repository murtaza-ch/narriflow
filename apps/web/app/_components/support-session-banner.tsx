"use client";

import { Flex, Stack, Text } from "@chakra-ui/react";
import { type ApiRuntime, supportScopeUserId } from "@narriflow/api-client";
import { endSupportSession, sessionBootstrapQuery } from "@narriflow/api-client/session";
import { Button } from "@narriflow/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { clearSupportSession } from "../../lib/support-session";

/** A full load, so nothing of the session is left in memory. */
function reloadAsMyself() {
  window.location.assign("/home");
}

export function supportTimeLeft(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Who is being viewed, how long is left and the way out. It reads the bootstrap
 * the gates already fetched; over an ended session it covers the page.
 */
export function SupportSessionBanner({
  runtime,
  sessionId,
  ended,
  onExpired,
}: {
  runtime: ApiRuntime;
  sessionId: string;
  ended: boolean;
  onExpired: () => void;
}) {
  const scope = { userId: supportScopeUserId(sessionId) };
  const session = useQuery({ ...sessionBootstrapQuery(runtime.transport, scope), enabled: false }).data?.supportSession;
  // The token is in this tab's storage, which a server render cannot see.
  const [now, setNow] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const expired = !ended && now !== null && session !== undefined && Date.parse(session.expiresAt) <= now;
  useEffect(() => {
    if (expired) onExpired();
  }, [expired, onExpired]);

  async function exit() {
    setLeaving(true);
    // Leaving never fails: with the token gone this tab can use the session no more.
    await endSupportSession(runtime, scope).catch(() => undefined);
    clearSupportSession();
    reloadAsMyself();
  }

  if (now === null) return null;
  if (ended) {
    return (
      <Stack role="alertdialog" aria-label="Support session ended" position="fixed" inset="0" zIndex="max" bg="bg" align="center" justify="center" p="6" gap="3">
        <Text as="h1" fontSize="xl" fontWeight="600">
          This support session has ended
        </Text>
        <Text color="fg.muted" textAlign="center">
          Start a new one from the dashboard.
        </Text>
        <Button onClick={reloadAsMyself}>Go to my account</Button>
      </Stack>
    );
  }
  return (
    <Flex
      role="status"
      position="fixed"
      bottom="3"
      left="50%"
      transform="translateX(-50%)"
      zIndex="max"
      align="center"
      gap="4"
      w="max-content"
      maxW="calc(100vw - 24px)"
      px="4"
      py="2"
      borderWidth="1px"
      borderColor="warning.emphasized"
      borderRadius="lg"
      bg="warning.subtle"
      color="fg"
      boxShadow="md"
    >
      <Stack gap="0" minW="0">
        <Text fontSize="sm" fontWeight="600" truncate>
          {session
            ? `Viewing ${session.customer.name ?? session.customer.email ?? "a member"} in ${session.workspaceName}`
            : "Support session"}
        </Text>
        <Text fontSize="xs" color="fg.muted">
          View only. Changes are turned off.
          {session ? ` ${supportTimeLeft(session.expiresAt, now)} left.` : ""}
        </Text>
      </Stack>
      <Button size="sm" flexShrink={0} onClick={() => void exit()} loading={leaving}>
        Exit
      </Button>
    </Flex>
  );
}
