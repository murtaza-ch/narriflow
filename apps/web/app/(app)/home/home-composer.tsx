"use client";

import type { GenerationMode } from "@narriflow/validators";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { SourceComposer } from "@/app/_components/source-composer/source-composer";
import { handOffDrivePick, handOffFile } from "@/app/_components/source-composer/source-handoff";
import { uploadEntryHref } from "@/app/_components/source-composer/upload-entry";
import { SourcePickers } from "../upload/_components/source-pickers";
import { sourcePickerConfig } from "../upload/_lib/source-pickers";
import styles from "./hero-experience.module.css";

const PICKERS = sourcePickerConfig({
  NEXT_PUBLIC_GOOGLE_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_API_KEY,
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
  NEXT_PUBLIC_GOOGLE_APP_ID: process.env.NEXT_PUBLIC_GOOGLE_APP_ID,
  NEXT_PUBLIC_DROPBOX_APP_KEY: process.env.NEXT_PUBLIC_DROPBOX_APP_KEY,
});

/** The home hero's way in: the mode and the source travel to /upload, which opens on the settings for them. */
export function HomeComposer() {
  const router = useRouter();
  const [mode, setMode] = useState<GenerationMode>("clip");
  const [pickerError, setPickerError] = useState<string | null>(null);
  return (
    <SourceComposer
      tone="home"
      mode={mode}
      onModeChange={setMode}
      onLink={(link) => router.push(uploadEntryHref({ url: link.url, mode }))}
      onFile={(file) => {
        void handOffFile(file, { acrossPages: false });
        router.push(uploadEntryHref({ file: true, mode }));
      }}
      below={
        <>
          <SourcePickers
            config={PICKERS}
            disabled={false}
            onDriveFile={(pick) => {
              handOffDrivePick(pick);
              router.push(uploadEntryHref({ drive: true, mode }));
            }}
            onDropboxLink={(url) => router.push(uploadEntryHref({ url, mode }))}
            onError={setPickerError}
          />
          {pickerError ? (
            <p role="alert" className={styles.pickerError}>
              {pickerError}
            </p>
          ) : null}
        </>
      }
    />
  );
}
