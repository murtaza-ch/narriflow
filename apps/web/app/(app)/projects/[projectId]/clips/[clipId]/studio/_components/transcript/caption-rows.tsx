"use client";

import { memo, useCallback } from "react";
import { Box, Flex, Text } from "@chakra-ui/react";
import { Combine, Plus, Trash2 } from "lucide-react";
import type { CaptionRow as CaptionRowSource } from "../subtitle-lines";
import { seekOnFocus } from "../studio-shortcut-target";
import { RowTextField, textAttributes } from "./row-text-field";
import type { SearchMatchRef } from "./transcript-search";
import { formatCaptionTime, type CaptionRowModel } from "./transcript-rows";

export interface CaptionRowActions {
  /** Composition seconds. */
  readonly seek: (sec: number) => void;
  /** Starts editing a row's text; the returned commit applies to the transcript the row was read from. */
  readonly edit: (row: CaptionRowSource) => (text: string) => void;
  readonly addAfter: (row: CaptionRowSource) => void;
  readonly remove: (row: CaptionRowSource) => void;
  readonly mergeNext: (row: CaptionRowSource, next: CaptionRowSource) => void;
}

/** The row's emoji buttons; the panel supplies the Studio's, the tests their own. */
export type RowEmojiSlot = (row: CaptionRowModel, direction: "ltr" | "rtl") => React.ReactNode;

function RowAction({ label, onClick, disabled = false, reason, children }: { label: string; onClick: () => void; disabled?: boolean; reason?: string | null; children: React.ReactNode }) {
  return (
    <Flex
      as="button"
      align="center"
      justify="center"
      boxSize="24px"
      borderRadius="6px"
      color="studio.fgSubtle"
      aria-label={label}
      title={disabled && reason ? reason : label}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onClick}
      _hover={{ bg: "studio.raised", color: "studio.fg" }}
      _disabled={{ opacity: 0.35, cursor: "default", bg: "transparent", color: "studio.fgSubtle" }}
    >
      {children}
    </Flex>
  );
}

const isControl = (target: EventTarget | null) => target instanceof Element && target.closest("button, textarea, input, [role=dialog]") !== null;

/**
 * One caption as it appears on the video: its time range on top, its text below, and its emoji
 * button at the right edge (the same side in right-to-left text, as in Vizard's list). Clicking the
 * time or the row's empty space seeks to the caption; so does focusing its text.
 */
export const CaptionRow = memo(function CaptionRow({
  row,
  active,
  readOnly,
  language,
  query,
  activeMatch = null,
  actions,
  emoji,
}: {
  row: CaptionRowModel;
  active: boolean;
  readOnly: boolean;
  language: string | null;
  query: string;
  /** The current search occurrence's range in the row's text, when it is in this row. */
  activeMatch?: readonly [number, number] | null;
  actions: CaptionRowActions;
  emoji: RowEmojiSlot;
}) {
  const { seek, edit, addAfter, remove, mergeNext } = actions;
  const beginEdit = useCallback(() => {
    seekOnFocus(() => seek(row.startSec));
    return edit(row.source);
  }, [edit, row.source, row.startSec, seek]);
  const direction = textAttributes(row.text, language).dir;
  return (
    <Flex
      data-row-key={row.id}
      role="listitem"
      aria-current={active || undefined}
      dir="ltr"
      align="center"
      gap="12px"
      mx="8px"
      px="12px"
      py="8px"
      borderRadius="10px"
      bg={active ? "studio.accentSubtle" : "transparent"}
      transition="background 150ms ease"
      cursor="pointer"
      css={{
        contentVisibility: "auto",
        containIntrinsicSize: "auto 64px",
        "& [data-row-actions]": { opacity: 0, transition: "opacity 120ms ease" },
        "&:hover [data-row-actions], &:focus-within [data-row-actions]": { opacity: 1 },
      }}
      onClick={(event: React.MouseEvent) => {
        if (!isControl(event.target)) seek(row.startSec);
      }}
    >
      <Box flex="1" minW="0">
        <Flex align="center" gap="6px" h="24px">
          <Text
            as="span"
            fontSize="10.5px"
            color={active ? "studio.accentFg" : "studio.fgSubtle"}
            fontVariantNumeric="tabular-nums"
            whiteSpace="nowrap"
          >
            {formatCaptionTime(row.startSec)} – {formatCaptionTime(row.endSec)}
          </Text>
          {readOnly ? null : (
            <Flex data-row-actions align="center" gap="1px">
              <RowAction label="Add caption after" onClick={() => addAfter(row.source)}>
                <Plus size={14} />
              </RowAction>
              <RowAction label="Merge with next" disabled={row.mergeBlocked !== null} reason={row.mergeBlocked} onClick={() => row.next && mergeNext(row.source, row.next)}>
                <Combine size={14} />
              </RowAction>
              <RowAction label="Delete caption" onClick={() => remove(row.source)}>
                <Trash2 size={13} />
              </RowAction>
            </Flex>
          )}
        </Flex>
        <RowTextField
          value={row.text}
          label={`Caption at ${formatCaptionTime(row.startSec)}`}
          language={language}
          readOnly={readOnly}
          query={query}
          activeMatch={activeMatch}
          lineHeight="1.6"
          submit="enter"
          beginEdit={beginEdit}
        />
      </Box>
      <Flex flexShrink={0} minW="32px" justify="flex-end">
        {emoji(row, direction)}
      </Flex>
    </Flex>
  );
});

/** The Sentence view: one row per caption, top to bottom as they play. */
export function CaptionRowList({
  rows,
  active,
  readOnly,
  language,
  query,
  activeMatch = null,
  actions,
  emoji,
}: {
  rows: readonly CaptionRowModel[];
  /** The active row's id, or null. */
  active: string | null;
  readOnly: boolean;
  language: string | null;
  query: string;
  /** The current search occurrence: its row's id and range. */
  activeMatch?: SearchMatchRef | null;
  actions: CaptionRowActions;
  emoji: RowEmojiSlot;
}) {
  return (
    <Box role="list" aria-label="Captions">
      {rows.map((row) => (
        <CaptionRow
          key={row.id}
          row={row}
          active={row.id === active}
          readOnly={readOnly}
          language={language}
          query={query}
          activeMatch={activeMatch?.rowId === row.id ? activeMatch.range : null}
          actions={actions}
          emoji={emoji}
        />
      ))}
    </Box>
  );
}
