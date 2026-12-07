"use client";

import { Stack, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Dialog, Portal } from "@narriflow/ui/components/dialog";
import { useId, useState } from "react";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { FileNameLine } from "@/lib/asset-library/media-tile";

/** The Brand kit's licence line, word for word: a font is uploaded only once the person confirms it. */
export const FONT_LICENSE_TEXT = "I have permission to use and embed this font in videos.";

/** Asks for the licence confirmation before font files start uploading. */
export function FontLicenseDialog({
  files,
  onConfirm,
  onCancel,
}: {
  files: readonly File[];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const reasonId = useId();
  const many = files.length > 1;
  return (
    <Dialog.Root open={useOpenAfterMount(true)} onOpenChange={(details) => (details.open ? undefined : onCancel())} placement="center">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner px="4">
          <Dialog.Content maxW="md" w="full">
            <Dialog.Header pt="5" pb="0" px="5">
              <Dialog.Title textStyle="title" fontSize="16px" color="fg">
                {many ? `Upload ${files.length} fonts` : "Upload a font"}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body pt="3" pb="4" px="5">
              <Stack gap="4">
                <Stack as="ul" listStyleType="none" m="0" p="0" gap="1" maxH="160px" overflowY="auto">
                  {files.map((file, index) => (
                    <Stack as="li" key={`${file.name}-${index}`} px="3" py="2" borderRadius="l2" bg="bg.soft" minW="0">
                      <FileNameLine name={file.name} />
                    </Stack>
                  ))}
                </Stack>
                <Checkbox checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} size="sm">
                  {FONT_LICENSE_TEXT}
                </Checkbox>
                {!confirmed ? (
                  <Text id={reasonId} fontSize="12px" color="fg.subtle">
                    Confirm you may use {many ? "these fonts" : "this font"} to upload {many ? "them" : "it"}.
                  </Text>
                ) : null}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer px="5" pb="4" pt="0" gap="2">
              <Button size="sm" variant="subtle" onClick={onCancel}>
                Cancel
              </Button>
              <Button size="sm" disabled={!confirmed} aria-describedby={confirmed ? undefined : reasonId} onClick={onConfirm}>
                {many ? "Upload fonts" : "Upload font"}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
