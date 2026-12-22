"use client";

import { Stack, Text } from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { readSupportSession, storeSupportSession } from "../../lib/support-session";

/**
 * Takes the token from the fragment, which never reaches a server, keeps it for
 * this tab and loads the app anew. The app sends an unsigned visitor to sign in
 * first: the session opens only for the staff member who started it.
 */
export function SupportLanding() {
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const token = window.location.hash.slice(1);
    // Out of the address bar and history before anything else happens.
    if (token) window.history.replaceState(null, "", window.location.pathname);
    // An empty fragment is a reload, or this effect running twice.
    const opened = token ? storeSupportSession(token) : readSupportSession() !== null;
    if (opened) window.location.replace("/home");
    else setInvalid(true);
  }, []);

  return (
    <Stack minH="100dvh" align="center" justify="center" p="6" gap="3">
      <Text as="h1" fontSize="xl" fontWeight="600">
        {invalid ? "This support link is not valid" : "Opening the support session"}
      </Text>
      {invalid ? (
        <Text color="fg.muted" textAlign="center">
          Start a new session from the dashboard.
        </Text>
      ) : null}
    </Stack>
  );
}
