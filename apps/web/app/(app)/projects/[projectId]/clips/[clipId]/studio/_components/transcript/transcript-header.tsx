"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Box, chakra, Flex, Input, Menu, Portal, Text, Tooltip, VisuallyHidden } from "@chakra-ui/react";
import { toaster } from "@narriflow/ui/components/toaster";
import { ArrowLeftRight, Check, ChevronDown, ChevronUp, Copy, Download, Search, SlidersHorizontal, X } from "lucide-react";
import { PanelSegmented } from "../tool-panels/panel-ui";
import type { TranscriptFileFormat } from "./transcript-export";
import { TranscriptSettings } from "./transcript-settings";

// The transcript panel's header, after Vizard's Transcript tab: the view switch on top; under it a
// quiet Search with Copy, Download and Subtitle settings. Using Search turns that row into one soft
// find block (count, previous, next, Replace, close); Replace adds a second line to it.

export type TranscriptViewMode = "word" | "sentence" | "paragraph";

const VIEWS: readonly { value: TranscriptViewMode; label: string }[] = [
  { value: "word", label: "Word" },
  { value: "sentence", label: "Sentence" },
  { value: "paragraph", label: "Paragraph" },
];

export interface TranscriptFindState {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** The query holds something to look for (not only spaces). */
  readonly hasQuery: boolean;
  /** Occurrences of the query, and the current one (0-based; -1 before the first navigation). */
  readonly total: number;
  readonly current: number;
  readonly onStep: (direction: 1 | -1) => void;
  /** Clears the query and closes Replace. */
  readonly onClose: () => void;
}

export interface TranscriptReplaceState {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onApply: () => void;
  readonly onApplyAll: () => void;
  /** Why the last Apply changed nothing, shown under the field until either field changes. */
  readonly notice?: string | null;
}

export interface TranscriptTools {
  /** The clip has caption words to copy or download. */
  readonly hasWords: boolean;
  readonly copyText: () => string;
  readonly download: (format: TranscriptFileFormat) => void;
}

/** A 30 px header icon button, named by `label` (its tooltip says the same). Spreads trigger props (menus, popovers, tooltips). */
function HeaderIconButton({ label, children, disabled = false, ...rest }: { label: string; children: ReactNode; disabled?: boolean } & ComponentProps<typeof chakra.button>) {
  return (
    <chakra.button
      type="button"
      display="flex"
      aria-label={label}
      alignItems="center"
      justifyContent="center"
      boxSize="30px"
      flexShrink={0}
      borderRadius="8px"
      color="studio.fgMuted"
      transition="background 120ms ease, color 120ms ease"
      _hover={disabled ? undefined : { bg: "studio.subtle", color: "studio.fg" }}
      _expanded={{ bg: "studio.subtle", color: "studio.fg" }}
      _disabled={{ opacity: 0.4, cursor: "default" }}
      focusVisibleRing="none"
      _focusVisible={{ bg: "studio.subtle", color: "studio.fg" }}
      disabled={disabled}
      {...rest}
    >
      {children}
    </chakra.button>
  );
}

/** A 24 px button inside the find block. */
function FindButton({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: ReactNode }) {
  return (
    <Flex
      as="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      align="center"
      justify="center"
      boxSize="24px"
      flexShrink={0}
      borderRadius="6px"
      bg={pressed ? "studio.accentSubtle" : "transparent"}
      color={pressed ? "studio.accentFg" : "studio.fgMuted"}
      _hover={pressed ? undefined : { bg: "studio.borderStrong", color: "studio.fg" }}
      onClick={onClick}
    >
      {children}
    </Flex>
  );
}

function ApplyButton({ children, onClick, disabled, strong = false }: { children: ReactNode; onClick: () => void; disabled: boolean; strong?: boolean }) {
  return (
    <chakra.button
      type="button"
      h="28px"
      px="10px"
      flexShrink={0}
      borderRadius="8px"
      fontSize="12.5px"
      fontWeight="550"
      whiteSpace="nowrap"
      bg={strong ? "studio.borderStrong" : "transparent"}
      color={strong ? "studio.fg" : "studio.fgMuted"}
      transition="background 120ms ease, color 120ms ease"
      _hover={disabled ? undefined : strong ? { filter: "brightness(1.15)" } : { bg: "studio.borderStrong", color: "studio.fg" }}
      _disabled={{ opacity: 0.4, cursor: "default" }}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </chakra.button>
  );
}

const fieldInputProps = {
  h: "full",
  flex: "1",
  minW: "0",
  p: "0",
  border: "0",
  outline: "0",
  bg: "transparent",
  fontSize: "13px",
  color: "studio.fg",
  dir: "auto",
  maxLength: 120,
  focusVisibleRing: "none",
  _focusVisible: { boxShadow: "none" },
  _placeholder: { color: "studio.fgSubtle" },
} as const;

const menuItemProps = { h: "36px", px: "2.5", borderRadius: "8px", fontSize: "13px", color: "studio.fg", bg: "transparent", cursor: "pointer", _hover: { bg: "studio.raised" }, _highlighted: { bg: "studio.raised" } } as const;

const COPIED_MS = 1200;

/**
 * The header's hover label: a small dark-Studio bubble under the button. `triggerId` lets it share its
 * trigger with a menu or popover (Chakra's pattern for a tooltip on a menu trigger). `wrap` puts a
 * popover's trigger OUTSIDE the tooltip's: the popover finds its button by its own
 * `data-scope="popover"` / `data-ownedby` attributes, and the outer trigger's attributes win the merge.
 */
function HeaderTooltip({
  label,
  triggerId,
  wrap,
  children,
}: {
  label: string;
  triggerId?: string;
  wrap?: (tooltipTrigger: ReactElement) => ReactNode;
  children: ReactNode;
}) {
  const tooltipTrigger = <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>;
  return (
    <Tooltip.Root openDelay={300} closeDelay={0} positioning={{ placement: "bottom" }} ids={triggerId ? { trigger: triggerId } : undefined}>
      {wrap ? wrap(tooltipTrigger) : tooltipTrigger}
      <Portal>
        <Tooltip.Positioner className="dark" data-theme="dark">
          <Tooltip.Content bg="studio.raised" color="studio.fg" px="2.5" py="1.5" borderRadius="8px" fontSize="12px" fontWeight="500" boxShadow="none" css={{ "--tooltip-bg": "var(--chakra-colors-studio-raised)" }}>
            <Tooltip.Arrow>
              <Tooltip.ArrowTip />
            </Tooltip.Arrow>
            {label}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

function Tools({ tools }: { tools: TranscriptTools }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(tools.copyText());
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      toaster.create({ type: "error", title: "Couldn't copy the transcript" });
    }
  };
  const downloadId = useId();
  return (
    <Flex align="center" gap="2px" flexShrink={0}>
      <HeaderTooltip label={copied ? "Copied" : "Copy transcript"}>
        <HeaderIconButton label="Copy transcript" disabled={!tools.hasWords} onClick={() => void copy()}>
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </HeaderIconButton>
      </HeaderTooltip>
      <VisuallyHidden aria-live="polite">{copied ? "Transcript copied" : ""}</VisuallyHidden>
      <Menu.Root ids={{ trigger: downloadId }} positioning={{ placement: "bottom-end", gutter: 6 }} lazyMount onSelect={({ value }) => tools.download(value as TranscriptFileFormat)}>
        <HeaderTooltip label="Download transcript" triggerId={downloadId}>
          <Menu.Trigger asChild>
            <HeaderIconButton label="Download transcript" disabled={!tools.hasWords}>
              <Download size={15} />
            </HeaderIconButton>
          </Menu.Trigger>
        </HeaderTooltip>
        <Portal>
          <Menu.Positioner className="dark" data-theme="dark">
            <Menu.Content p="1" minW="170px" bg="studio.surface" color="studio.fg" borderWidth="0" borderRadius="12px" boxShadow="none">
              <Menu.Item value="txt" {...menuItemProps}>Text (.txt)</Menu.Item>
              <Menu.Item value="srt" {...menuItemProps}>SubRip (.srt)</Menu.Item>
              <Menu.Item value="vtt" {...menuItemProps}>WebVTT (.vtt)</Menu.Item>
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      <TranscriptSettings
        trigger={(triggerId, asTrigger) => (
          <HeaderTooltip label="Subtitle settings" triggerId={triggerId} wrap={asTrigger}>
            <HeaderIconButton label="Subtitle settings">
              <SlidersHorizontal size={15} />
            </HeaderIconButton>
          </HeaderTooltip>
        )}
      />
    </Flex>
  );
}

function countLabel(find: TranscriptFindState): { text: string; spoken: string } {
  if (find.total === 0) return { text: "No results", spoken: "No results" };
  if (find.current < 0) return { text: String(find.total), spoken: `${find.total} ${find.total === 1 ? "result" : "results"}` };
  return { text: `${find.current + 1}/${find.total}`, spoken: `Result ${find.current + 1} of ${find.total}` };
}

/**
 * Row 2: a quiet Search beside the tools at rest; while finding (focused or holding text) one soft
 * block of find controls, plus the Replace line when it is open. The find input stays the same
 * element across both, so focus never jumps.
 */
function FindRow({ find, replace, tools }: { find: TranscriptFindState; replace: TranscriptReplaceState | null; tools: TranscriptTools }) {
  const [focused, setFocused] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceOpen = replace?.open === true;
  const finding = focused || find.value !== "" || replaceOpen;
  // Opening Replace (from the toggle or the Paragraph view) focuses its input.
  useEffect(() => {
    if (replaceOpen) replaceInput.current?.focus();
  }, [replaceOpen]);
  const close = () => {
    find.onClose();
    setFocused(false);
    findInput.current?.blur();
  };
  const count = countLabel(find);
  const hasMatches = find.total > 0;
  return (
    <Box
      m={finding ? "-4px" : "0"}
      p={finding ? "4px" : "0"}
      bg={finding ? "studio.subtle" : "transparent"}
      borderRadius="12px"
      onBlur={(event: React.FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <Flex align="center" gap="2px" h="32px">
        <Flex
          flex="1"
          minW="0"
          h="32px"
          align="center"
          gap="7px"
          ps="9px"
          pe="4px"
          borderRadius="9px"
          color="studio.fgSubtle"
          transition="background 120ms ease"
          _hover={finding ? undefined : { bg: "studio.subtle" }}
          _focusWithin={{ bg: "studio.raised" }}
          // Only the find field starts finding: Copy, Download and Settings share this row, and their
          // menus' focus bubbles through React portals, so a focus handler on the whole row would close them.
          onFocus={() => setFocused(true)}
          onClick={(event: React.MouseEvent) => {
            // The field's padding focuses the input; its buttons (close, Replace) keep their own focus.
            if (!(event.target instanceof Element && event.target.closest("button"))) findInput.current?.focus();
          }}
        >
          <Search size={15} style={{ flexShrink: 0 }} />
          <Input
            ref={findInput}
            aria-label="Search captions"
            placeholder="Search"
            value={find.value}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => find.onChange(event.target.value)}
            onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
              // Keep the Studio's shortcuts (Space plays) away from typing.
              event.stopPropagation();
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                find.onStep(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                if (replaceOpen) replace?.onToggle();
                else close();
              }
            }}
            {...fieldInputProps}
          />
          {finding && find.hasQuery ? (
            <Text as="span" fontSize="12px" color="studio.fgMuted" whiteSpace="nowrap" fontVariantNumeric="tabular-nums" aria-live="polite" aria-label={count.spoken}>
              {count.text}
            </Text>
          ) : null}
          {finding && hasMatches ? (
            <>
              <FindButton label="Previous result" onClick={() => find.onStep(-1)}>
                <ChevronUp size={15} />
              </FindButton>
              <FindButton label="Next result" onClick={() => find.onStep(1)}>
                <ChevronDown size={15} />
              </FindButton>
            </>
          ) : null}
          {finding && replace && (hasMatches || replaceOpen) ? (
            <FindButton label="Replace" pressed={replaceOpen} onClick={replace.onToggle}>
              <ArrowLeftRight size={15} />
            </FindButton>
          ) : null}
          {finding ? (
            <FindButton label="Close search" onClick={close}>
              <X size={15} />
            </FindButton>
          ) : null}
        </Flex>
        {finding ? null : <Tools tools={tools} />}
      </Flex>
      {finding && replace && replaceOpen ? (
        <Flex mt="2px" h="32px" align="center" gap="6px" ps="9px" pe="2px" borderRadius="9px" color="studio.fgSubtle" transition="background 120ms ease" _focusWithin={{ bg: "studio.raised" }}>
          <ArrowLeftRight size={15} style={{ flexShrink: 0 }} />
          <Input
            ref={replaceInput}
            aria-label="Replace with"
            placeholder="Replace with"
            value={replace.value}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => replace.onChange(event.target.value)}
            onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (hasMatches) replace.onApply();
              } else if (event.key === "Escape") {
                event.preventDefault();
                replace.onToggle();
                findInput.current?.focus();
              }
            }}
            {...fieldInputProps}
          />
          <ApplyButton disabled={!hasMatches} onClick={replace.onApply}>
            Apply
          </ApplyButton>
          <ApplyButton strong disabled={!hasMatches} onClick={replace.onApplyAll}>
            Apply to all
          </ApplyButton>
        </Flex>
      ) : null}
      {finding && replace && replaceOpen ? (
        <Text role="status" aria-live="polite" fontSize="12px" color="studio.fgMuted" ps="33px" pe="8px" pb={replace.notice ? "4px" : "0"}>
          {replace.notice ?? ""}
        </Text>
      ) : null}
    </Box>
  );
}

/** View switch on top; under it Search (Sentence and Paragraph) and the transcript's tools. */
export function TranscriptHeader({
  view,
  onViewChange,
  find,
  replace,
  tools,
}: {
  view: TranscriptViewMode;
  onViewChange: (mode: TranscriptViewMode) => void;
  /** Null in the Word view, which has no search. */
  find: TranscriptFindState | null;
  /** Null when Replace is not offered (read-only). */
  replace: TranscriptReplaceState | null;
  tools: TranscriptTools;
}) {
  return (
    <Flex px="20px" pt="10px" pb="8px" direction="column" align="stretch" flexShrink={0} gap="10px">
      <PanelSegmented items={VIEWS} value={view} onChange={onViewChange} ariaLabel="Transcript editing view" size="sm" />
      {find ? (
        <FindRow find={find} replace={replace} tools={tools} />
      ) : (
        <Flex h="32px" align="center" justify="flex-end">
          <Tools tools={tools} />
        </Flex>
      )}
    </Flex>
  );
}
