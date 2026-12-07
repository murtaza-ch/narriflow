"use client";

import { Box, Flex, Text } from "@chakra-ui/react";
import { Upload } from "lucide-react";
import { type DragEvent, type ReactNode, useRef, useState } from "react";

const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

/**
 * A section of the page that takes dropped files (plan 5.1). While files are dragged over it, and the person may
 * upload here, it gets an accent tint and "Drop to upload". Every drop reaches `onFiles`, so a refusal (a viewer,
 * a locked plan) can say why.
 */
export function DropSection({
  label,
  tint,
  onFiles,
  children,
}: {
  label: string;
  /** Show the drop target while dragging: the person can upload here. */
  tint: boolean;
  onFiles: (files: File[]) => void;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  // dragenter and dragleave fire for every child crossed; the count says when the pointer really left.
  const depth = useRef(0);
  const active = over && tint;
  return (
    <Box
      as="section"
      aria-label={label}
      position="relative"
      mx={{ base: "-2", sm: "-3" }}
      px={{ base: "2", sm: "3" }}
      py="3"
      borderRadius="l3"
      bg={active ? "accent.subtle" : "transparent"}
      transition="background 120ms ease"
      data-dragging={active ? "" : undefined}
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!carriesFiles(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        depth.current = 0;
        setOver(false);
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length > 0) onFiles(files);
      }}
    >
      {children}
      {active ? (
        <Flex position="absolute" inset="0" align="center" justify="center" pointerEvents="none" borderRadius="l3" zIndex="1">
          <Flex align="center" gap="2" px="4" py="2" borderRadius="full" bg="accent.solid" color="accent.contrast" fontSize="13.5px" fontWeight="550">
            <Upload size={15} aria-hidden />
            <Text>Drop to upload</Text>
          </Flex>
        </Flex>
      ) : null}
    </Box>
  );
}
