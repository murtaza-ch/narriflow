"use client";

import { useRef, useState, type DragEvent } from "react";
import { Box, Flex, Grid, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { ImageOff, ImageUp, MoreVertical, Upload as UploadIcon, X } from "lucide-react";
import { brandLogoContentTypeSchema, type BrandLogo, type BrandVisualIdentity, type LogoPosition } from "@narriflow/validators";
import { IconButton } from "@narriflow/ui/components/button";
import { ActionMenu, type ActionMenuItem } from "@narriflow/ui/components/menu";
import { Slider } from "@narriflow/ui/components/slider";
import { Spinner } from "@narriflow/ui/components/spinner";
import { toaster } from "@narriflow/ui/components/toaster";
import { LOGO_GRID } from "@/lib/brand-preview-collisions";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import type { UploadLock } from "./upload-lock";
import { useBrandApi } from "./brand-api";
import { createLogoUploader, type LogoUploadDeps } from "./logo-upload";
import { Panel } from "./brand-kit-ui";
import { DEFAULT_LOGO_PLACEMENT, LockedEdit, useProfileEditor, type ProfileEditAccess } from "./profile-editor";

const ACCEPT = brandLogoContentTypeSchema.options.join(",");

const POSITION_LABEL: Record<LogoPosition, string> = {
  "top-left": "Top left",
  "top-center": "Top center",
  "top-right": "Top right",
  "mid-left": "Middle left",
  center: "Center",
  "mid-right": "Middle right",
  "bot-left": "Bottom left",
  "bot-center": "Bottom center",
  "bot-right": "Bottom right",
};

/** Applied to whatever identity is current when the write goes out, so a colour saved meanwhile is kept. */
function withLogo(change: (logo: BrandLogo) => BrandLogo | null) {
  return (identity: BrandVisualIdentity): BrandVisualIdentity => (identity.logo ? { ...identity, logo: change(identity.logo) } : identity);
}

/**
 * The brand's logo: the empty section is the drop target itself; with a logo,
 * its place on the 3x3 grid, size and opacity, each shown in the preview at
 * once (sliders save on release). Upload, replace and moving need the plan;
 * removing is cleanup any manager can do.
 */
export function ProfileLogoPanel({ access, canClear, uploadLock = null }: { access: ProfileEditAccess; canClear: boolean; uploadLock?: UploadLock | null }) {
  const { mutations } = useBrandApi();
  const { identity, logo, uploadingLogo, editIdentity, settleIdentity, showLocalLogo } = useProfileEditor();
  const [dragging, setDragging] = useState(false);
  const canEdit = access.mode === "edit";
  // Without the upload entitlement a new logo can't be added or swapped; the one on the brand keeps its place settings.
  const canUpload = canEdit && uploadLock === null;
  const settings = identity.logo;

  const deps = useRef<LogoUploadDeps | null>(null);
  deps.current = {
    presign: (input) => mutations.presignLogoUpload(input),
    put: (uploadUrl, contentType, file) => fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: file }),
    showLocalLogo,
    editIdentity: (change) => editIdentity(change),
    objectUrl: (file) => URL.createObjectURL(file),
    notify: (title, description) => toaster.create({ type: "error", title, description }),
  };
  // The latest drop or pick wins over an upload still in flight.
  const [upload] = useState(() => createLogoUploader(() => deps.current!, DEFAULT_LOGO_PLACEMENT));

  function remove() {
    showLocalLogo(null);
    void editIdentity((current) => ({ ...current, logo: null }));
  }

  const dropProps = canUpload
    ? {
        onDragOver: (event: DragEvent) => {
          event.preventDefault();
          setDragging(true);
        },
        onDragLeave: () => setDragging(false),
        onDrop: (event: DragEvent) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          if (file) void upload(file);
        },
      }
    : {};

  const fileInput = useRef<HTMLInputElement>(null);
  const picker = (
    <chakra.input
      ref={fileInput}
      type="file"
      accept={ACCEPT}
      disabled={uploadingLogo}
      srOnly
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.currentTarget.value = "";
        if (file) void upload(file);
      }}
    />
  );

  if (!logo && !settings) {
    return (
      <Panel title="Logo" action={<LockedEdit access={access} label="Upload" />}>
        {canEdit && uploadLock ? (
          <PlanLimitNotice message={uploadLock.message} upgrade={uploadLock.upgrade} />
        ) : canEdit ? (
          <Flex
            as="label"
            direction="column"
            align="center"
            justify="center"
            gap="2"
            minH="36"
            px="6"
            borderRadius="l2"
            bg={dragging ? "accent.subtle" : "bg.soft"}
            color={dragging ? "accent.fg" : "fg.muted"}
            textAlign="center"
            cursor="pointer"
            transition="background 160ms ease, color 160ms ease"
            _hover={{ bg: dragging ? "accent.subtle" : "bg.muted", color: "fg" }}
            _focusWithin={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "2px" }}
            {...dropProps}
          >
            {picker}
            <ImageUp size={22} />
            <Text fontSize="14px" fontWeight="500" color="fg">
              Drop your logo here, or choose a file
            </Text>
            <Text fontSize="12px">PNG or SVG with a transparent background · up to 2 MB</Text>
          </Flex>
        ) : (
          <Text fontSize="13px" color="fg.muted">
            No logo yet.
          </Text>
        )}
      </Panel>
    );
  }

  const placement = settings ?? { ...DEFAULT_LOGO_PLACEMENT, storageKey: "" };
  const menuItems: ActionMenuItem[] = [
    ...(canUpload ? [{ value: "replace", label: "Replace", icon: <UploadIcon size={14} />, disabled: uploadingLogo, onSelect: () => fileInput.current?.click() }] : []),
    ...(canClear ? [{ value: "remove", label: "Remove", icon: <X size={14} />, destructive: true, disabled: uploadingLogo, onSelect: remove }] : []),
  ];
  return (
    <Panel title="Logo" action={<LockedEdit access={access} label="Edit" />}>
      {/* One row of equal tiles: the logo, where it sits, then size and opacity. */}
      <Flex gap="5" align="flex-start" wrap={{ base: "wrap", sm: "nowrap" }}>
        <Flex
          position="relative"
          boxSize="120px"
          flexShrink={0}
          align="center"
          justify="center"
          borderRadius="l2"
          overflow="hidden"
          outline={dragging ? "2px solid" : undefined}
          outlineColor="accent.solid"
          style={{ background: identity.secondaryColor }}
          {...dropProps}
        >
          {canUpload ? picker : null}
          {logo ? <Image src={logo.url} alt="Brand logo" maxW="64%" maxH="64%" objectFit="contain" /> : <ImageOff size={20} color="var(--chakra-colors-fg-subtle)" aria-label="Logo file unavailable" />}
          {uploadingLogo ? (
            <Flex position="absolute" inset="0" align="center" justify="center" bg="studio.scrim">
              <Spinner size="sm" color="studio.fg" />
            </Flex>
          ) : null}
          {menuItems.length > 0 ? (
            <Box position="absolute" top="1.5" right="1.5">
              <ActionMenu
                ariaLabel="Logo actions"
                trigger={
                  <IconButton size="xs" variant="ghost" aria-label="Logo actions" bg="blackAlpha.600" color="white" _hover={{ bg: "blackAlpha.700" }}>
                    <MoreVertical size={14} />
                  </IconButton>
                }
                items={menuItems}
              />
            </Box>
          ) : null}
        </Flex>

        {canEdit && settings ? (
          <>
            <Stack gap="2" flexShrink={0} align="center">
              <PositionGrid value={settings.center ? null : settings.position} onChange={(position) => void editIdentity(withLogo((current) => ({ ...current, position, center: null })))} />
              <Text fontSize="12px" color="fg.muted">
                {settings.center ? "Custom" : POSITION_LABEL[settings.position]}
              </Text>
            </Stack>
            <Stack gap="5" flex="1" minW={{ base: "full", sm: "0" }} pt="2">
              <LogoSlider
                label="Size"
                min={5}
                max={40}
                value={placement.scalePct}
                onPreview={(scalePct) => void editIdentity(withLogo((current) => ({ ...current, scalePct })), { commit: false, key: "logo-size" })}
                onCommit={(scalePct, delayMs) => settleIdentity(withLogo((current) => ({ ...current, scalePct })), { key: "logo-size", delayMs })}
              />
              <LogoSlider
                label="Opacity"
                min={10}
                max={100}
                value={placement.opacity}
                onPreview={(opacity) => void editIdentity(withLogo((current) => ({ ...current, opacity })), { commit: false, key: "logo-opacity" })}
                onCommit={(opacity, delayMs) => settleIdentity(withLogo((current) => ({ ...current, opacity })), { key: "logo-opacity", delayMs })}
              />
            </Stack>
          </>
        ) : (
          <Text fontSize="13px" color="fg.muted" pt="2">
            {settings?.center ? "Custom position" : POSITION_LABEL[placement.position]} · {placement.scalePct}% wide · {placement.opacity}% opacity
          </Text>
        )}
      </Flex>
      {/* Replace needs the upload entitlement: the logo in place keeps showing and rendering, and the menu says why it has no Replace. */}
      {canEdit && uploadLock ? (
        <Box pt="4">
          <PlanLimitNotice message={`${uploadLock.message} Your current logo stays on this brand.`} upgrade={uploadLock.upgrade} />
        </Box>
      ) : null}
    </Panel>
  );
}

/** Zag ends a change on every arrow key, so key steps settle into one write; a pointer release writes at once. */
const KEY_STEP_SETTLE_MS = 400;

export function LogoSlider({ label, min, max, value, onPreview, onCommit }: { label: string; min: number; max: number; value: number; onPreview: (value: number) => void; onCommit: (value: number, delayMs: number) => void }) {
  const fromKeyboard = useRef(false);
  return (
    <Slider
      label={label}
      showValueText
      min={min}
      max={max}
      value={value}
      onKeyDownCapture={() => {
        fromKeyboard.current = true;
      }}
      onPointerDownCapture={() => {
        fromKeyboard.current = false;
      }}
      onValueChange={(next) => onPreview(next as number)}
      onValueChangeEnd={(next) => onCommit(next as number, fromKeyboard.current ? KEY_STEP_SETTLE_MS : 0)}
    />
  );
}

/** The 3x3 grid as a small frame: one button per place, the current one in
 *  accent. A null value is a free position: no place is selected. */
function PositionGrid({ value, onChange }: { value: LogoPosition | null; onChange: (position: LogoPosition) => void }) {
  return (
    <Grid role="radiogroup" aria-label="Logo position" templateColumns="repeat(3, 1fr)" gap="1" p="2" boxSize="120px" borderRadius="l2" bg="bg.soft">
      {LOGO_GRID.map((position) => {
        const selected = position === value;
        return (
          <chakra.button
            key={position}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={POSITION_LABEL[position]}
            display="flex"
            alignItems="center"
            justifyContent="center"
            borderRadius="6px"
            cursor="pointer"
            transition="background 120ms ease"
            _hover={{ bg: selected ? undefined : "bg.muted" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "1px" }}
            onClick={() => onChange(position)}
          >
            <Box boxSize={selected ? "3" : "1.5"} borderRadius="full" bg={selected ? "accent.solid" : "fg.subtle"} transition="all 150ms ease" />
          </chakra.button>
        );
      })}
    </Grid>
  );
}
