"use client";

import { useRef, useState } from "react";
import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Upload } from "lucide-react";
import Link from "next/link";
import { IconButton } from "@narriflow/ui/components/button";
import { Select } from "@narriflow/ui/components/select";
import { ADD_FONTS_HREF, fontLimitNotice, pickableFonts } from "@/lib/brand-uploads";
import { checkFile } from "@/lib/asset-upload/file-check";
import type { UploadMessage } from "@/lib/asset-upload/upload-messages";
import { FontLicenseDialog } from "../../asset-library/_components/font-license-dialog";
import {
  BrandFontsProvider,
  brandFontStyle,
  useBrandFont,
  type BrandFontChoice,
} from "./brand-fonts";
import { useBrandApi } from "./brand-api";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import type { UpgradePrompt } from "../../_components/upgrade";
import { Panel } from "./brand-kit-ui";
import { LIBRARY_ACCEPT, LibraryUploadStatus, UploadMessageNotice, useLibraryUpload } from "./library-upload";
import { useMembershipChange } from "./profile-membership";

const ROLES = [
  { role: "display", label: "Display", sample: "Headline" },
  { role: "body", label: "Body", sample: "Body text" },
  { role: "caption", label: "Caption", sample: "Caption" },
  { role: "fallback", label: "Fallback", sample: "Fallback" },
] as const;
type Role = (typeof ROLES)[number]["role"];
const SYSTEM = "system";
type Membership = {
  id: string;
  role: string;
  family: string;
  fingerprint: string;
};

function RoleSample({ font, sample }: { font?: Membership; sample: string }) {
  const loaded = useBrandFont(font ? { ...font, kind: "brand_font" } : null);
  return (
    <Text flex="1" minW="0" fontSize="22px" lineHeight="1.25" truncate style={loaded ? brandFontStyle(loaded) : undefined} color={font ? "fg" : "fg.muted"}>
      {sample}
    </Text>
  );
}

/**
 * The kit's font slots. Each picks from the Workspace's one font library (the Asset library); with the upload
 * entitlement a slot also uploads a font into that library (licence first), waits for it to be ready and then puts it
 * in the slot. "Manage fonts" opens the Asset library, where fonts are listed and deleted.
 */
export function ProfileFontRoles({
  profileId,
  memberships,
  fonts,
  canManage,
  requirement,
  upgrade,
  capNote = null,
  tier,
}: {
  profileId: string;
  memberships: Membership[];
  fonts: BrandFontChoice[];
  canManage: boolean;
  requirement: string | null;
  upgrade: UpgradePrompt | null;
  /** The plan's font cap where fonts are uploaded ("Your plan includes up to 3 custom fonts."); null without one. */
  capNote?: string | null;
  /** The Workspace's plan: a slot at the font limit says so before any upload starts. */
  tier: string;
}) {
  const { busy, run, put } = useMembershipChange("Font role could not be saved");
  const { invalidate } = useBrandApi();
  async function assign(role: Role, id: string) {
    const current = memberships.find((font) => font.role === role);
    if (!id && !current) return;
    const resourceId = id || current?.id;
    if (!resourceId) return;
    const saved = await run(() =>
      put(profileId, {
        kind: "font",
        role,
        resourceId,
        position: ROLES.findIndex((item) => item.role === role),
        ...(!id ? { remove: true as const } : {}),
      }),
    );
    // A newly uploaded font is not in this kit's font list yet: read it again so the slot can name it.
    if (saved && id && !fonts.some((font) => font.id === id)) await invalidate();
  }
  const uploads = canManage && !requirement;
  return (
    <BrandFontsProvider fonts={fonts}>
      <Panel
        title="Fonts"
        action={
          <Link href={ADD_FONTS_HREF}>
            <Text as="span" fontSize="13px" fontWeight="500" color="fg.muted" transition="color 120ms ease" _hover={{ color: "fg" }}>
              Manage fonts
            </Text>
          </Link>
        }
      >
        {requirement ? <PlanLimitNotice message={requirement} upgrade={upgrade} /> : null}
        {capNote && uploads ? (
          <Text fontSize="12.5px" color="fg.muted">
            {capNote}
          </Text>
        ) : null}
        <Stack gap="1.5">
          {ROLES.map(({ role, label, sample }) => {
            const current = memberships.find((font) => font.role === role);
            // Uploads leave the picker without the entitlement; the font already in the role stays so it keeps showing.
            const options = pickableFonts(fonts.filter((font) => font.accessUrl || font.id === current?.id), !requirement, current ? [current.id] : []);
            return (
              <FontRoleRow
                key={`${profileId}:${role}`}
                target={`${profileId}:${role}`}
                label={label}
                sample={sample}
                current={current}
                options={options}
                canPick={canManage && options.length > 0}
                disabled={busy || (!!requirement && !current)}
                uploads={uploads}
                limit={() => fontLimitNotice(tier, fonts.length)}
                onPick={(id) => void assign(role, id)}
              />
            );
          })}
        </Stack>
        <Text fontSize="12.5px" color="fg.muted" mt="-1">
          Fonts in a role can be used on this brand&apos;s scenes and come first in the look editor&apos;s font list.
        </Text>
      </Panel>
    </BrandFontsProvider>
  );
}

/** One slot: its sample, its picker, and (with uploads) its own upload with the file's progress or message under it. */
function FontRoleRow({
  target,
  label,
  sample,
  current,
  options,
  canPick,
  disabled,
  uploads,
  limit,
  onPick,
}: {
  target: string;
  label: string;
  sample: string;
  current: Membership | undefined;
  options: BrandFontChoice[];
  canPick: boolean;
  disabled: boolean;
  uploads: boolean;
  limit: () => UploadMessage | null;
  onPick: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [licence, setLicence] = useState<File | null>(null);
  const [limitMessage, setLimitMessage] = useState<UploadMessage | null>(null);
  // The font lands in the library whatever happens; it goes into this slot only while the slot is on screen for this kit.
  const upload = useLibraryUpload(target, (asset) => {
    if (asset.kind === "font") onPick(asset.row.id);
  });
  const choose = () => {
    const reached = limit();
    setLimitMessage(reached);
    if (!reached) input.current?.click();
  };
  return (
    <Stack gap="1.5">
      {/* Narrow screens put the picker and upload on a second line under the role and its sample. */}
      <Flex
        align="center"
        columnGap="4"
        rowGap="2"
        flexWrap={{ base: "wrap", md: "nowrap" }}
        minW="0"
        ps={{ base: "3", md: "4" }}
        pe="2"
        py="2"
        minH="16"
        borderRadius="l2"
        bg="bg.soft"
      >
        <Flex align="center" gap="4" flex="1" minW="0" w={{ base: "full", md: "auto" }}>
          <Text w="16" flexShrink={0} fontSize="12px" fontWeight="500" color="fg.muted">
            {label}
          </Text>
          <RoleSample font={current} sample={sample} />
        </Flex>
        <Flex align="center" gap="2" minW="0" w={{ base: "full", md: "auto" }} flexShrink={0}>
          {canPick ? (
            <Box flex={{ base: "1", md: "none" }} w={{ base: "auto", md: "56" }} minW="0">
              <Select
                ariaLabel={`${label} font`}
                disabled={disabled}
                value={current?.id ?? SYSTEM}
                items={[{ label: "System font", value: SYSTEM }, ...options.map((font) => ({ label: `${font.family} · ${font.style}`, value: font.id }))]}
                onValueChange={(value) => {
                  if (value && value !== (current?.id ?? SYSTEM)) onPick(value === SYSTEM ? "" : value);
                }}
              />
            </Box>
          ) : (
            <Text flex={{ base: "1", md: "none" }} minW="0" maxW={{ md: "56" }} fontSize="12.5px" color="fg.muted" truncate>
              {current?.family ?? "System font"}
            </Text>
          )}
          {uploads ? (
            <>
              <IconButton size="sm" variant="ghost" aria-label={`Upload a ${label} font`} disabled={upload.busy || disabled} onClick={choose}>
                <Upload size={14} />
              </IconButton>
              {/* A plain input: the click above opens it, and its file goes to the licence question first. */}
              <input
                ref={input}
                type="file"
                accept={LIBRARY_ACCEPT.font}
                hidden
                aria-hidden
                tabIndex={-1}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  // A file the engine would refuse is refused now (with its message), not after a licence question.
                  if (checkFile(file, { section: "font" }).ok) setLicence(file);
                  else upload.start([file], { section: "font" });
                }}
              />
            </>
          ) : null}
        </Flex>
      </Flex>
      {limitMessage ? <UploadMessageNotice message={limitMessage} onDismiss={() => setLimitMessage(null)} /> : <LibraryUploadStatus upload={upload} />}
      {licence ? (
        <FontLicenseDialog
          files={[licence]}
          onCancel={() => setLicence(null)}
          onConfirm={() => {
            upload.start([licence], { section: "font", licenseConfirmed: true });
            setLicence(null);
          }}
        />
      ) : null}
    </Stack>
  );
}
