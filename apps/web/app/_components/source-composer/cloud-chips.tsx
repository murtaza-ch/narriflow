"use client";

import { Box, Cloud, LoaderCircle } from "lucide-react";
import { followPointer } from "./mode-cards";
import styles from "./source-composer.module.css";

export type CloudProvider = "drive" | "dropbox";

const PROVIDERS: Record<CloudProvider, { label: string; Icon: typeof Cloud }> = {
  drive: { label: "Google Drive", Icon: Cloud },
  dropbox: { label: "Dropbox", Icon: Box },
};

/** "Google Drive  Dropbox": the cloud pickers as pills under the composer, in its tone. */
export function CloudChips({
  providers,
  onPick,
  opening = null,
  disabled = false,
}: {
  providers: CloudProvider[];
  onPick: (provider: CloudProvider) => void;
  /** The provider whose picker is opening; its pill shows a spinner. */
  opening?: CloudProvider | null;
  disabled?: boolean | ((provider: CloudProvider) => boolean);
}) {
  if (providers.length === 0) return null;
  return (
    <fieldset className={styles.cloud}>
      <legend className={styles.sr}>Import from the cloud</legend>
      {providers.map((provider) => {
        const { label, Icon } = PROVIDERS[provider];
        const off = typeof disabled === "function" ? disabled(provider) : disabled;
        return (
          <button
            key={provider}
            type="button"
            className={styles.chip}
            disabled={off || opening !== null}
            aria-busy={opening === provider || undefined}
            onClick={() => onPick(provider)}
            onPointerMove={followPointer}
          >
            {opening === provider ? (
              <LoaderCircle size={15} strokeWidth={1.8} className={styles.spin} aria-hidden="true" />
            ) : (
              <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
            )}
            {label}
          </button>
        );
      })}
    </fieldset>
  );
}
