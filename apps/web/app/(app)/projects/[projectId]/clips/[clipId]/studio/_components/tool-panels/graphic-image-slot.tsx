"use client";

/**
 * An image field of a Motion Graphic (motion-graphics spec 2.6): upload, replace or remove the picture
 * an image slot shows. Uploads go straight to storage through the brand's visual assets (presign →
 * PUT → finalize, then the validation job), exactly as the Brand Kit's scene media does; the validated
 * asset joins the Studio's assets (so the preview can draw it) and the slot stores its reference. With
 * nothing uploaded the graphic draws the slot's placeholder (an initials disc for an avatar, an image
 * card otherwise), which the thumbnail shows too.
 */

import { useEffect, useRef, useState } from "react";
import { Box, Button, Flex, Text, chakra } from "@chakra-ui/react";
import { brandMutations, brandQueries } from "@narriflow/api-client/brand";
import { PLAN_CATALOG, type GraphicFieldSpec, type VisualAssetReference } from "@narriflow/validators";
import { ImageIcon, Trash2, Upload } from "lucide-react";
import { Spinner } from "@narriflow/ui/components/spinner";
import { useApiRuntime } from "@/app/_components/api-provider";
import { awaitValidatedAsset, SCENE_MEDIA_ACCEPT, sceneFailureMessage, uploadSceneMedia } from "@/app/(app)/brand-kit/_components/scene-media";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "../studio-shell";
import { StudioLockGem } from "../studio-lock-gem";
import { useAudioApi } from "./audio-library";
import { softButtonProps } from "./panel-ui";

type Phase = { kind: "idle" } | { kind: "uploading" | "checking"; name: string } | { kind: "failed"; message: string };

export interface GraphicImageSlotProps {
  readonly label: string;
  readonly shape: GraphicFieldSpec["imageShape"];
  /** The placeholder's initials (avatars), shown when nothing is uploaded. */
  readonly initials: string;
  readonly value: VisualAssetReference | null;
  readonly onChange: (image: VisualAssetReference | null) => void;
}

export function GraphicImageSlot({ label, shape, initials, value, onChange }: GraphicImageSlotProps) {
  const api = useAudioApi();
  const { queryClient } = useApiRuntime();
  const { visualAssets, registerVisualAsset, upgradePrompts } = useStudio("visualAssets", "registerVisualAsset", "upgradePrompts");
  const { openUpgrade } = useUpgrade();
  // Without the upload entitlement a new picture can't be added; the one in the slot keeps drawing, and can be removed.
  const uploadLock = upgradePrompts.uploads;
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const round = shape === "circle";
  const busy = phase.kind === "uploading" || phase.kind === "checking";
  const picture = value ? visualAssets.find((asset) => asset.id === value.id && asset.fingerprint === value.fingerprint)?.accessUrl ?? null : null;

  async function send(file: File) {
    if (!api) return;
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    setPhase({ kind: "uploading", name: file.name });
    try {
      const job = await uploadSceneMedia(file, "image", brandMutations(api));
      setPhase({ kind: "checking", name: file.name });
      const queries = brandQueries(api);
      const validated = await awaitValidatedAsset(job, (id) => queryClient.fetchQuery({ ...queries.validationJob(id), staleTime: 0 }), { signal: controller.signal });
      // The library row carries the picture URL the preview draws from.
      const library = await queryClient.fetchQuery({ ...queries.visualAssets(), staleTime: 0 });
      const row = library.assets.find((asset) => asset.id === validated.assetId);
      if (controller.signal.aborted) return;
      if (row) registerVisualAsset({ id: row.id, title: row.title, kind: row.kind, fingerprint: row.fingerprint, durationSec: row.durationSec, accessUrl: row.accessUrl, missing: row.accessUrl === null, insertable: true, provenance: row.provenance });
      onChange({ kind: "visual_asset", id: validated.assetId, fingerprint: validated.fingerprint });
      setPhase({ kind: "idle" });
    } catch (error) {
      if (!controller.signal.aborted) setPhase({ kind: "failed", message: sceneFailureMessage(error, "The image could not be added.") });
    }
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
            <Button size="sm" h="32px" fontSize="13px" {...softButtonProps} disabled={busy || !api} onClick={() => input.current?.click()}>
              <Upload size={14} />
              {value ? "Replace" : "Upload"}
            </Button>
          )}
        </Flex>
        <input
          ref={input}
          type="file"
          accept={SCENE_MEDIA_ACCEPT.image}
          hidden
          aria-label={`Upload ${label}`}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void send(file);
          }}
        />
      </Flex>
      {phase.kind === "uploading" || phase.kind === "checking" ? (
        <Text role="status" mt="1.5" fontSize="12px" color="studio.fgMuted">
          {phase.kind === "uploading" ? "Uploading" : "Checking"} {phase.name}…
        </Text>
      ) : phase.kind === "failed" ? (
        <Text role="alert" mt="1.5" fontSize="12px" color="studio.danger">
          {phase.message}
        </Text>
      ) : value && !picture ? (
        <Text mt="1.5" fontSize="12px" color="studio.fgMuted">
          This image is unavailable, so the graphic shows its placeholder. Upload it again or remove it.
        </Text>
      ) : (
        <Text mt="1.5" fontSize="12px" color="studio.fgSubtle">
          {uploadLock?.tier ? `Uploading images needs ${PLAN_CATALOG[uploadLock.tier].name}.` : "PNG, JPEG or WebP."}
        </Text>
      )}
    </Box>
  );
}
