"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import type { ApiTransport, WorkspaceScope } from "@narriflow/api-client";
import { workspaceNoticesQuery } from "@narriflow/api-client/workspace";
import { AnnouncementBanner } from "@narriflow/ui/components/announcement-banner";
import { useQuery } from "@tanstack/react-query";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { dismissAnnouncement, readDismissed } from "@/lib/dismissed-announcements";

const subscribe = () => () => {};

/** Staff announcements for the open Workspace. A failed read shows nothing. */
export function AnnouncementBanners() {
  const runtime = useApiRuntime();
  const scope = useWorkspaceScope();
  if (!scope) return null;
  return <Banners transport={runtime.transport} scope={scope} />;
}

function Banners({ transport, scope }: { transport: ApiTransport; scope: WorkspaceScope }) {
  const { data } = useQuery(workspaceNoticesQuery(transport, scope));
  // Null on the server and while hydrating: a dismissed banner must not flash.
  const stored = useSyncExternalStore(subscribe, () => readDismissed().join(","), () => null);
  const [closed, setClosed] = useState<string[]>([]);
  if (!data || stored === null) return null;
  const dismissed = new Set([...stored.split(","), ...closed]);

  return (
    <>
      {data.announcements
        .filter((announcement) => !announcement.dismissible || !dismissed.has(announcement.id))
        .map(({ id, tone, title, body, linkLabel, linkUrl, dismissible }) => (
          <AnnouncementBanner
            key={id}
            tone={tone}
            title={title}
            body={body}
            link={
              linkUrl && linkLabel ? (
                linkUrl.startsWith("/") ? (
                  <Link href={linkUrl}>{linkLabel}</Link>
                ) : (
                  <a href={linkUrl} target="_blank" rel="noreferrer">
                    {linkLabel}
                  </a>
                )
              ) : undefined
            }
            onDismiss={
              dismissible
                ? () => {
                    dismissAnnouncement(id);
                    setClosed((current) => [...current, id]);
                  }
                : undefined
            }
          />
        ))}
    </>
  );
}
