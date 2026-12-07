"use client";

/**
 * An image field of a Motion Graphic (motion-graphics spec 2.6): upload, replace or remove the picture
 * an image slot shows. Uploads go through the app's upload engine into the Asset Library (the tray shows
 * them); when the file is ready, and only while this slot still shows the graphic and field the upload
 * started on (`target`), it joins the Studio's files and the slot stores its reference. Selecting another
 * graphic, or deleting this one, ends the wait for good: the file still lands in the library. Still images only: the
 * slot draws one frame. With nothing uploaded the graphic draws the slot's placeholder (an initials disc
 * for an avatar, an image card otherwise), which the thumbnail shows too.
 */

import { useEffect, useRef, useState } from "react";
import { Box, Button, Flex, Text, chakra } from "@chakra-ui/react";
import { PLAN_CATALOG, type GraphicFieldSpec, type VisualAssetReference } from "@narriflow/validators";
import { ImageIcon, Trash2, Upload } from "lucide-react";
import { Spinner } from "@narriflow/ui/components/spinner";
import { useAssetUploads } from "@/lib/asset-upload/asset-upload-provider";
import { checkFile } from "@/lib/asset-upload/file-check";
import { uploadStateText } from "@/lib/asset-upload/upload-tray";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "../studio-shell";
import { StudioLockGem } from "../studio-lock-gem";
import { libraryVisualAsset } from "../use-media-overlay-commands";
import { libraryAssetFacts } from "./library-panel-model";
import { softButtonProps } from "./panel-ui";

/** The formats a slot takes: a still picture (SVG is stored as PNG). */
export const GRAPHIC_IMAGE_ACCEPT = ".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml";
export const STILL_IMAGE_ONLY = "Choose a still image.";

/** Why a picked file can't fill a slot before any upload, or null: an animated GIF is refused here. */
export function graphicImageRefusal(file: Pick<File, "name" | "size" | "type">): string | null {
  const check = checkFile(file, { section: "image" });
  return check.ok && check.contentType === "image/gif" ? STILL_IMAGE_ONLY : null;
}

export interface GraphicImageSlotProps {
  /** The graphic and field this slot fills (graphic id + field key). An upload belongs to the target it started on. */
  readonly target: string;
  readonly label: string;
  readonly shape: GraphicFieldSpec["imageShape"];
  /** The placeholder's initials (avatars), shown when nothing is uploaded. */
  readonly initials: string;
  readonly value: VisualAssetReference | null;
  readonly onChange: (image: VisualAssetReference | null) => void;
}

/** The upload a slot waits for, and the target it will fill. */
interface Wait {
  readonly taskId: string;
  readonly target: string;
}

export function GraphicImageSlot({ target, label, shape, initials, value, onChange }: GraphicImageSlotProps) {
  const { visualAssets, registerVisualAsset, upgradePrompts } = useStudio("visualAssets", "registerVisualAsset", "upgradePrompts");
  const { openUpgrade } = useUpgrade();
  const { uploads, addFiles, onReady } = useAssetUploads();
  // Without the upload entitlement a new picture can't be added; the one in the slot keeps drawing, and can be removed.
  const uploadLock = upgradePrompts.uploads;
  // Both belong to the target they were made for, so another graphic shown in this slot never sees them.
  const [pending, setPending] = useState<Wait | null>(null);
  const [refused, setRefused] = useState<{ readonly text: string; readonly target: string } | null>(null);
  const taskId = pending?.target === target ? pending.taskId : null;
  const refusal = refused?.target === target ? refused.text : null;
  const input = useRef<HTMLInputElement>(null);
  // The upload this slot waits for, and the latest props, read when the engine answers.
  const waiting = useRef<Wait | null>(null);
  const latest = useRef({ target, onChange, visualAssets, registerVisualAsset });
  latest.current = { target, onChange, visualAssets, registerVisualAsset };

  // Mounted while the slot is on screen; the upload it waits for survives re-renders, not an unmount.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      waiting.current = null;
    };
  }, []);

  useEffect(
    () =>
      onReady(
        (event) => {
          const wait = waiting.current;
          if (!wait || event.taskId !== wait.taskId || event.asset.kind !== "media") return;
          waiting.current = null;
          setPending(null);
          const current = latest.current;
          if (current.target !== wait.target) return;
          const row = event.asset.row;
          if (row.kind !== "image" || row.animated) {
            setRefused({ text: STILL_IMAGE_ONLY, target: wait.target });
            return;
          }
          if (!current.visualAssets.some((asset) => asset.id === row.id)) current.registerVisualAsset(libraryVisualAsset(libraryAssetFacts(row)));
          current.onChange({ kind: "visual_asset", id: row.id, fingerprint: row.fingerprint });
        },
        // An answer that arrives after the slot left the screen (its graphic deleted or deselected), or while
        // it shows another graphic, is not applied.
        () => mounted.current && waiting.current !== null && waiting.current.target === latest.current.target,
      ),
    [onReady],
  );

  const item = taskId ? uploads.find((candidate) => candidate.id === taskId) ?? null : null;
  // Cancelled or dismissed from the tray (listed, then gone): stop waiting.
  const listed = useRef(false);
  useEffect(() => {
    if (!taskId) return;
    if (item) listed.current = true;
    else if (listed.current) {
      listed.current = false;
      waiting.current = null;
      setPending(null);
    }
  }, [taskId, item]);

  // Another graphic of the same template keeps this slot mounted: the old upload stops being waited for here,
  // so neither that graphic nor a return to the first one receives it.
  useEffect(() => {
    if (waiting.current && waiting.current.target !== target) {
      waiting.current = null;
      listed.current = false;
      setPending(null);
    }
  }, [target]);

  const busy = item !== null && item.phase !== "failed";
  const round = shape === "circle";
  const row = value ? visualAssets.find((asset) => asset.id === value.id && asset.fingerprint === value.fingerprint) : undefined;
  const picture = row && !row.missing ? (row.accessUrl ?? row.thumbnailUrl ?? null) : null;

  function send(file: File) {
    const text = graphicImageRefusal(file);
    setRefused(text ? { text, target } : null);
    if (text) return;
    // Refused files get the engine's toast and no id.
    const [id] = addFiles([file], { section: "image" });
    if (!id) return;
    waiting.current = { taskId: id, target };
    listed.current = false;
    setPending({ taskId: id, target });
  }

  return (
    <Box>
      <Text mb="2" fontSize="13px" fontWeight="500" color="studio.fgMuted">
        {label}
      </Text>
      <Flex align="center" justify="space-between" gap="3">
        <Flex boxSize="44px" flexShrink={0} align="center" justify="center" overflow="hidden" borderRadius={round ? "full" : "10px"} bg="studio.raised" color="studio.fgMuted" fontSize="14px" fontWeight="600" aria-hidden>
          {busy ? <Spinner size="xs" /> : picture ? <chakra.img src={picture} alt="" w="full" h="full" objectFit="cover" /> : round ? initials || <ImageIcon size={18} /> : <ImageIcon size={18} />}
        </Flex>
        <Flex gap="2" flex="1" justify="flex-end">
          {value && !busy ? (
            <Button size="sm" h="32px" fontSize="13px" {...softButtonProps} aria-label={`Remove ${label}`} onClick={() => onChange(null)}>
              <Trash2 size={14} />
            </Button>
          ) : null}
          {uploadLock?.tier ? (
            <Button size="sm" h="32px" fontSize="13px" {...softButtonProps} aria-haspopup="dialog" aria-label={`${value ? "Replace" : "Upload"} ${label} (plan upgrade needed)`} onClick={() => openUpgrade(uploadLock)}>
              <Upload size={14} />
              {value ? "Replace" : "Upload"}
              <StudioLockGem tier={uploadLock.tier} />
            </Button>
          ) : (
            <Button size="sm" h="32px" fontSize="13px" {...softButtonProps} disabled={busy} onClick={() => input.current?.click()}>
              <Upload size={14} />
              {value ? "Replace" : "Upload"}
            </Button>
          )}
        </Flex>
        <input
          ref={input}
          type="file"
          accept={GRAPHIC_IMAGE_ACCEPT}
          hidden
          aria-label={`Upload ${label}`}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) send(file);
          }}
        />
      </Flex>
      {busy && item ? (
        <Text role="status" mt="1.5" fontSize="12px" color="studio.fgMuted">
          {uploadStateText(item)} {item.name}
        </Text>
      ) : item?.phase === "failed" ? (
        <Text role="alert" mt="1.5" fontSize="12px" color="studio.danger">
          {uploadStateText(item)}
          {item.message?.description ? ` ${item.message.description}` : ""}
        </Text>
      ) : refusal ? (
        <Text role="alert" mt="1.5" fontSize="12px" color="studio.danger">
          {refusal}
        </Text>
      ) : value && (!row || row.missing) ? (
        <Text mt="1.5" fontSize="12px" color="studio.fgMuted">
          This image is unavailable, so the graphic shows its placeholder. Upload it again or remove it.
        </Text>
      ) : (
        <Text mt="1.5" fontSize="12px" color="studio.fgSubtle">
          {uploadLock?.tier ? `Uploading images needs ${PLAN_CATALOG[uploadLock.tier].name}.` : "PNG, JPEG, WebP or SVG."}
        </Text>
      )}
    </Box>
  );
}
