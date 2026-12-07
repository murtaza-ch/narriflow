"use client";

import { IconButton } from "@narriflow/ui/components/button";
import { ActionMenu } from "@narriflow/ui/components/menu";
import { Download, MoreHorizontal, Trash2 } from "lucide-react";

/** The id of a tile's menu button, so focus can return to it when a dialog closes. */
export const tileMenuId = (id: string) => `asset-menu-${id}`;

/** A tile's `⋯` menu: Download, and Delete for people who may manage the library. */
export function TileMenu({
  id,
  name,
  canDelete,
  onDownload,
  onDelete,
}: {
  id: string;
  name: string;
  canDelete: boolean;
  onDownload: () => void;
  onDelete: () => void;
}) {
  return (
    <ActionMenu
      ariaLabel={`Actions for ${name}`}
      triggerId={tileMenuId(id)}
      trigger={
        <IconButton size="xs" variant="ghost" aria-label={`More actions for ${name}`}>
          <MoreHorizontal size={16} />
        </IconButton>
      }
      items={[
        { value: "download", label: "Download", icon: <Download size={14} />, onSelect: onDownload },
        ...(canDelete ? [{ value: "delete", label: "Delete", icon: <Trash2 size={14} />, destructive: true, onSelect: onDelete }] : []),
      ]}
    />
  );
}
