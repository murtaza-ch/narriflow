"use client";

import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { Box, Field, Flex, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { ImageUp, X } from "lucide-react";
import { brandLogoContentTypeSchema } from "@narriflow/validators";
import type { CreateBrandProfileInput } from "@narriflow/api-client/brand";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { Input } from "@narriflow/ui/components/input";
import { failureMessage, useBrandApi, useIntent } from "./brand-api";
import { logoFileProblem } from "./logo-upload";
import { createNewBrandSubmitter, NEW_BRAND_COLORS, newBrandDismissal, startNewBrand, type NewBrandDeps, type NewBrandDraft } from "./new-brand";
import { BrandColorTiles } from "./profile-fields";

const ACCEPT = brandLogoContentTypeSchema.options.join(",");

/**
 * New brand: a name, three colours and an optional logo. Create makes the
 * brand and opens its studio, where everything else is set. It may mount
 * already open (`/brand-kit?new=1`).
 */
export function NewBrandDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const dismissal = newBrandDismissal(busy, onOpenChange);
  return (
    <Dialog.Root
      open={useOpenAfterMount(open)}
      onOpenChange={(details) => dismissal.onOpenChange(details.open)}
      closeOnEscape={dismissal.closeOnEscape}
      closeOnInteractOutside={dismissal.closeOnInteractOutside}
      onExitComplete={() => setBusy(false)}
      placement="center"
      lazyMount
      unmountOnExit
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="440px" mx="4">
            <NewBrandForm onCancel={() => dismissal.onOpenChange(false)} onBusyChange={setBusy} />
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

export function NewBrandForm({ onCancel, onBusyChange }: { onCancel: () => void; onBusyChange?: (busy: boolean) => void }) {
  const router = useRouter();
  const { mutations, invalidate } = useBrandApi();
  const intent = useIntent<CreateBrandProfileInput>();
  const [name, setName] = useState("");
  const [colors, setColors] = useState<NewBrandDraft["colors"]>(NEW_BRAND_COLORS);
  const [logo, setLogo] = useState<{ file: File; url: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // The studio opens once the brand exists; the dialog stays busy until then.
  const [opening, setOpening] = useState(false);

  const deps = useRef<NewBrandDeps | null>(null);
  deps.current = {
    presign: (input) => mutations.presignLogoUpload(input),
    put: (uploadUrl, contentType, file) => fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: file }),
    create: (input) => mutations.createProfile(input, intent.keyFor(input)),
  };
  const [submit] = useState(() => createNewBrandSubmitter(() => deps.current!));

  useEffect(() => () => {
    if (logo) URL.revokeObjectURL(logo.url);
  }, [logo]);

  const create = useMutation({
    mutationFn: submit,
    onSuccess: (created) => {
      intent.complete();
      setOpening(true);
      router.push(`/brand-kit/${created.id}`);
      void invalidate();
    },
    onError: (error) => {
      setProblem(failureMessage(error, "The brand could not be created."));
      onBusyChange?.(false);
    },
  });
  // The studio opens once the brand exists, so a success stays busy.
  const busy = create.isPending || opening;

  function pick(file: File | undefined) {
    if (!file || busy) return;
    const fileProblem = logoFileProblem(file);
    if (fileProblem) {
      setProblem(fileProblem);
      return;
    }
    setProblem(null);
    setLogo({ file, url: URL.createObjectURL(file) });
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    startNewBrand({ name, colors, logo: logo?.file ?? null }, busy, {
      lock: () => {
        setProblem(null);
        onBusyChange?.(true);
      },
      start: (draft) => create.mutate(draft),
    });
  }

  const dropProps = {
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setDragging(false);
      pick(event.dataTransfer.files?.[0]);
    },
  };

  return (
    <chakra.form onSubmit={onSubmit} display="contents">
      <Dialog.Header>
        <Dialog.Title>New brand</Dialog.Title>
      </Dialog.Header>
      <Dialog.Body>
        <Stack gap="6">
          <Flex gap="4" align="flex-end">
            <Box position="relative" flexShrink={0}>
              <Flex
                as="label"
                aria-label={logo ? "Replace the logo" : "Add a logo"}
                position="relative"
                boxSize="72px"
                borderRadius="14px"
                cursor={busy ? "default" : "pointer"}
                outline="2px solid"
                outlineColor={dragging ? "accent.solid" : "transparent"}
                outlineOffset="2px"
                transition="outline-color 150ms ease"
                _focusWithin={{ outlineColor: "border.focus" }}
                className="group"
                {...dropProps}
              >
                <chakra.input
                  type="file"
                  accept={ACCEPT}
                  srOnly
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.currentTarget.value = "";
                    pick(file);
                  }}
                />
                {logo ? (
                  <>
                    <Flex boxSize="full" align="center" justify="center" borderRadius="14px" overflow="hidden" style={{ background: colors.secondaryColor }}>
                      <Image src={logo.url} alt="" w="78%" h="78%" objectFit="contain" />
                    </Flex>
                    {/* Over a logo, the glyph appears on hover or drag to say it can be replaced. */}
                    <Flex
                      position="absolute"
                      inset="0"
                      borderRadius="14px"
                      align="center"
                      justify="center"
                      bg="studio.scrim"
                      color="studio.fg"
                      opacity={dragging ? 1 : 0}
                      transition="opacity 150ms ease"
                      _groupHover={{ opacity: busy ? 0 : 1 }}
                    >
                      <ImageUp size={20} aria-hidden />
                    </Flex>
                  </>
                ) : (
                  <Flex
                    boxSize="full"
                    align="center"
                    justify="center"
                    borderRadius="14px"
                    bg={dragging ? "bg.softHover" : "bg.soft"}
                    color="fg.muted"
                    transition="background 150ms ease, color 150ms ease"
                    _groupHover={busy ? undefined : { bg: "bg.softHover", color: "fg" }}
                  >
                    <ImageUp size={22} strokeWidth={1.75} aria-hidden />
                  </Flex>
                )}
              </Flex>
              {logo && !busy ? (
                <IconButton
                  aria-label="Remove the logo"
                  size="2xs"
                  variant="solid"
                  colorPalette="gray"
                  borderRadius="full"
                  position="absolute"
                  top="-1.5"
                  right="-1.5"
                  onClick={() => setLogo(null)}
                >
                  <X size={11} />
                </IconButton>
              ) : null}
            </Box>
            <Field.Root required flex="1" minW="0">
              <Field.Label fontSize="13px">Name</Field.Label>
              <Input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={80} placeholder="Northstar Coffee" autoFocus disabled={busy} />
            </Field.Root>
          </Flex>
          <Text fontSize="12px" color="fg.subtle" mt="-3">
            {logo ? logo.file.name : "Drop or choose a logo · PNG, SVG, JPEG or WebP · up to 2\u00a0MB"}
          </Text>
          <BrandColorTiles colors={colors} onChange={(next) => setColors({ ...next, accentColor: next.accentColor ?? NEW_BRAND_COLORS.accentColor })} disabled={busy} portalled={false} />
          {problem ? (
            <Text role="alert" fontSize="13px" color="danger.fg">
              {problem}
            </Text>
          ) : null}
        </Stack>
      </Dialog.Body>
      <Dialog.Footer>
        <Button type="button" variant="subtle" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim()} loading={busy}>
          Create brand
        </Button>
      </Dialog.Footer>
      <Dialog.CloseTrigger asChild>
        <CloseButton size="sm" disabled={busy} />
      </Dialog.CloseTrigger>
    </chakra.form>
  );
}
