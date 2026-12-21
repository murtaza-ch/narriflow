"use client";

import { useUser } from "@clerk/nextjs";
import type { GenerationMode } from "@narriflow/validators";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CloudChips } from "@/app/_components/source-composer/cloud-chips";
import { SourceComposer } from "@/app/_components/source-composer/source-composer";
import { handOffFile } from "@/app/_components/source-composer/source-handoff";
import { uploadEntryHref } from "@/app/_components/source-composer/upload-entry";
import { useLinkUrl } from "./link-field";
import { sourcePickerConfig } from "@/app/(app)/upload/_lib/source-pickers";
import { signUpHref } from "./routes";

const PICKERS = sourcePickerConfig({
  NEXT_PUBLIC_GOOGLE_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_API_KEY,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
  NEXT_PUBLIC_GOOGLE_APP_ID: process.env.NEXT_PUBLIC_GOOGLE_APP_ID,
  NEXT_PUBLIC_DROPBOX_APP_KEY: process.env.NEXT_PUBLIC_DROPBOX_APP_KEY,
});
/** The cloud pickers need an account, so here they open /upload, through sign-up when signed out. */
const CLOUD = [...(PICKERS.drive ? (["drive"] as const) : []), ...(PICKERS.dropboxAppKey ? (["dropbox"] as const) : [])];

/**
 * The hero's composer: AI clips or captions only, from a link or a file. Signed in, it opens /upload with the
 * source; signed out, it opens sign-up, which lands there afterwards. A file is kept for the trip (see source-handoff).
 */
export function LandingComposer({ className }: { className?: string }) {
  const router = useRouter();
  const { isSignedIn } = useUser();
  const { url, setUrl } = useLinkUrl();
  const [mode, setMode] = useState<GenerationMode>("clip");
  const [busy, setBusy] = useState<string | null>(null);

  function open(destination: string) {
    router.push(isSignedIn ? destination : signUpHref(destination), { scroll: false });
  }

  return (
    <div className={className}>
      <SourceComposer
        tone="landing"
        mode={mode}
        onModeChange={setMode}
        url={url}
        onUrlChange={setUrl}
        busy={busy}
        onLink={(link) => open(uploadEntryHref({ url: link.url, mode }))}
        onFile={async (file) => {
          const kept = handOffFile(file, { acrossPages: !isSignedIn });
          // Sign-up can leave the page, so the copy that survives it is written first.
          if (!isSignedIn) {
            setBusy("Keeping your file…");
            await kept;
            setBusy(null);
          }
          open(uploadEntryHref({ file: true, mode }));
        }}
        below={<CloudChips providers={CLOUD} disabled={busy !== null} onPick={() => open(uploadEntryHref({ mode }))} />}
      />
    </div>
  );
}
