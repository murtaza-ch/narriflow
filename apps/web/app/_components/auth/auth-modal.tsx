"use client";

import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type RefObject, useEffect, useRef } from "react";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { CloseButton, Dialog, Flex, Portal } from "@chakra-ui/react";
import { Spinner } from "@narriflow/ui/components/spinner";
import { type AuthMode, isAuthMode } from "@/lib/auth-entry";

// The form (Clerk hooks, field components) is only needed once the dialog opens,
// so it is not part of every page's bundle.
const AuthForm = dynamic(() => import("./auth-form").then((m) => m.AuthForm), {
  loading: () => (
    <Flex justify="center" py="10" role="status" aria-label="Loading">
      <Spinner size="sm" />
    </Flex>
  ),
});

export function AuthModal() {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const mode = params.get("auth");
  const active = pathname === "/" && isAuthMode(mode);
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!active && returnFocus.current) {
      if (returnFocus.current.isConnected) returnFocus.current.focus();
      returnFocus.current = null;
    }
  }, [active]);
  if (!active || !isAuthMode(mode)) return null;
  if (!returnFocus.current && typeof document !== "undefined") {
    const focused = document.activeElement;
    returnFocus.current = focused instanceof HTMLElement && focused !== document.body
      ? focused
      : document.querySelector<HTMLElement>(`header a[href="/?auth=${mode === "sign-up" ? "sign-up" : "sign-in"}"]`);
  }

  function dismiss() {
    const next = new URLSearchParams(params.toString());
    next.delete("auth");
    next.delete("redirect_url");
    next.delete("email");
    router.replace(next.size ? `/?${next}` : "/", { scroll: false });
  }

  return <AuthDialog mode={mode} params={params} returnFocus={returnFocus} onDismiss={dismiss} />;
}

/** Mounted per open, so it can open one effect after mounting (see useOpenAfterMount). */
function AuthDialog({ mode, params, returnFocus, onDismiss: dismiss }: { mode: AuthMode; params: URLSearchParams; returnFocus: RefObject<HTMLElement | null>; onDismiss: () => void }) {
  return <Dialog.Root open={useOpenAfterMount(true)} onOpenChange={({ open }) => { if (!open) dismiss(); }} placement="center" scrollBehavior="inside" size="sm" restoreFocus finalFocusEl={() => returnFocus.current}>
    <Portal>
      <Dialog.Backdrop bg="blackAlpha.700" backdropFilter="blur(6px)" />
      <Dialog.Positioner p={{ base: "3", sm: "6" }}>
        <Dialog.Content bg="bg.panel" color="fg" borderRadius="xl" maxH="calc(100dvh - 24px)" borderWidth="0" boxShadow="none">
          <Dialog.CloseTrigger asChild><CloseButton aria-label="Close authentication" variant="ghost" size="sm" borderRadius="full" position="absolute" top="3" right="3" zIndex="1" /></Dialog.CloseTrigger>
          <Dialog.Body p={{ base: "6", sm: "8" }}>
            <AuthForm key={mode} mode={mode} destination={params.get("redirect_url")} initialEmail={params.get("email")} />
          </Dialog.Body>
        </Dialog.Content>
      </Dialog.Positioner>
    </Portal>
  </Dialog.Root>;
}
