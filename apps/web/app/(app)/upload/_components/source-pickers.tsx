"use client";

import { useEffect, useState } from "react";
import { CloudChips } from "@/app/_components/source-composer/cloud-chips";
import {
  chooseDropboxVideo,
  loadDropbox,
  type DropboxChooserApi,
} from "../_lib/dropbox-chooser";
import {
  loadGoogleApis,
  pickDriveVideo,
  type DrivePick,
  type GoogleApis,
} from "../_lib/google-drive-picker";
import type { SourcePickerConfig } from "../_lib/source-pickers";

type Provider = "drive" | "dropbox";

interface SourcePickersProps {
  config: SourcePickerConfig;
  disabled: boolean;
  onDriveFile: (file: DrivePick) => void;
  /** A dropbox.com shared link, ready for link intake. */
  onDropboxLink: (link: string) => void;
  onError: (message: string) => void;
}

/** The cloud pickers that are configured, as the composer's "Or bring it from" pills.
 *  Renders nothing when none is. It sits inside a SourceComposer, whose tone it takes. */
export function SourcePickers({
  config,
  disabled,
  onDriveFile,
  onDropboxLink,
  onError,
}: SourcePickersProps) {
  const [opening, setOpening] = useState<Provider | null>(null);
  // Each provider's library, once loaded. A button stays disabled until then,
  // so the click handler can open the popup without awaiting anything first;
  // a popup opened after an await can be blocked by the browser.
  const [googleApis, setGoogleApis] = useState<GoogleApis | null>(null);
  const [dropbox, setDropbox] = useState<DropboxChooserApi | null>(null);
  const { drive, dropboxAppKey } = config;

  // biome-ignore lint/correctness/useExhaustiveDependencies: onError is the parent's state setter; the libraries load once per configuration.
  useEffect(() => {
    let cancelled = false;
    const loadFailed = (provider: string) => () => {
      if (!cancelled) {
        onError(
          `We couldn't load ${provider}. Check your connection or ad blocker, then reload the page.`,
        );
      }
    };
    if (drive) {
      loadGoogleApis()
        .then((apis) => !cancelled && setGoogleApis(apis))
        .catch(loadFailed("Google Drive"));
    }
    if (dropboxAppKey) {
      loadDropbox(dropboxAppKey)
        .then((api) => !cancelled && setDropbox(api))
        .catch(loadFailed("Dropbox"));
    }
    return () => {
      cancelled = true;
    };
  }, [drive, dropboxAppKey]);

  if (!drive && !dropboxAppKey) return null;

  function openDrive() {
    if (!drive || !googleApis) return;
    setOpening("drive");
    pickDriveVideo(drive, googleApis)
      .then((file) => file && onDriveFile(file))
      .catch(() =>
        onError(
          "We couldn't open Google Drive. Allow pop-ups for this page and try again.",
        ),
      )
      .finally(() => setOpening(null));
  }

  function openDropbox() {
    if (!dropbox) return;
    setOpening("dropbox");
    chooseDropboxVideo(dropbox)
      .then((link) => link && onDropboxLink(link))
      .catch(() =>
        onError(
          "We couldn't open Dropbox. Allow pop-ups for this page and try again.",
        ),
      )
      .finally(() => setOpening(null));
  }

  return (
    <CloudChips
      providers={[...(drive ? (["drive"] as const) : []), ...(dropboxAppKey ? (["dropbox"] as const) : [])]}
      opening={opening}
      disabled={(provider) => disabled || (provider === "drive" ? !googleApis : !dropbox)}
      onPick={(provider) => (provider === "drive" ? openDrive() : openDropbox())}
    />
  );
}
