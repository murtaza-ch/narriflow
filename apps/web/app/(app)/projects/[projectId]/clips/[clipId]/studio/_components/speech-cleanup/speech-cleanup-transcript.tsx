"use client";

import { Fragment, useEffect, useMemo, useRef } from "react";
import { Box, Flex, Text } from "@chakra-ui/react";
import { X } from "lucide-react";
import { hasSpaceBefore, joinTranscriptWords } from "@narriflow/validators";
import { useStudio } from "../studio-shell";
import { textAttributes } from "../transcript/row-text-field";
import type { SpeechCleanupReview } from "./speech-cleanup-provider";
import { PauseChip } from "./speech-cleanup-panel";
import { CATEGORY_STYLES, categoryRows, reviewParagraphs, type ReviewToken } from "./speech-cleanup-review";

// The transcript while the Speech cleanup panel is open: read-only running text where every proposed
// item is marked by category (struck when it goes, underlined when it stays) and pauses show as
// chips. A click puts the item under review; the panel and J / K follow the same cursor.

export function SpeechCleanupTranscript({ review }: { review: SpeechCleanupReview }) {
  const { setActiveTool, clipInfo } = useStudio("setActiveTool", "clipInfo");
  const { proposal, removed, skipped, current } = review;
  const scrollRef = useRef<HTMLDivElement>(null);
  const paragraphs = useMemo(() => (proposal ? reviewParagraphs(proposal) : []), [proposal]);
  const legend = useMemo(() => (proposal ? categoryRows(proposal, removed) : []), [proposal, removed]);
  const currentId = current?.item.id ?? null;
  const language = clipInfo.captionLanguage;

  // The item under review stays in view, wherever the cursor was moved from.
  useEffect(() => {
    if (!currentId) return;
    const target = scrollRef.current?.querySelector(`[data-cleanup-item="${CSS.escape(currentId)}"]`);
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [currentId]);

  if (!proposal) return null;
  return (
    <Flex direction="column" flex="1" minH="0">
      <Flex px="5" pt="4" pb="3" align="center" gap="2" borderBottomWidth="1px" borderColor="studio.border" flexShrink={0}>
        <Box flex="1" minW="0">
          <Text fontSize="14px" fontWeight="500" color="studio.fg">
            Reviewing cleanup
          </Text>
          <Flex mt="1.5" gap="1.5" wrap="wrap" aria-label="Legend">
            {legend.map((row) => (
              <Flex key={row.category} align="center" gap="1" h="20px" px="1.5" borderRadius="6px" bg="studio.subtle">
                <Box boxSize="6px" borderRadius="full" bg={CATEGORY_STYLES[row.category].color} aria-hidden />
                <Text fontSize="11px" color="studio.fgMuted" fontVariantNumeric="tabular-nums">
                  {CATEGORY_STYLES[row.category].label} {row.removed}/{row.total}
                </Text>
              </Flex>
            ))}
          </Flex>
        </Box>
        <Flex
          as="button"
          aria-label="Close the review"
          title="Close the review"
          boxSize="28px"
          flexShrink={0}
          alignSelf="flex-start"
          align="center"
          justify="center"
          borderRadius="8px"
          border="none"
          bg="transparent"
          color="studio.fgMuted"
          cursor="pointer"
          _hover={{ bg: "studio.raised", color: "studio.fg" }}
          _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
          onClick={() => setActiveTool(null)}
        >
          <X size={15} />
        </Flex>
      </Flex>
      <Box
        ref={scrollRef}
        flex="1"
        overflowY="auto"
        overflowX="hidden"
        py="2"
        role="list"
        aria-label="Transcript with proposed cuts"
        css={{
          "&::-webkit-scrollbar": { width: "4px" },
          "&::-webkit-scrollbar-thumb": { background: "var(--chakra-colors-studio-raised)", borderRadius: "4px" },
        }}
      >
        {paragraphs.map((paragraph) => (
          <Box key={paragraph.key} role="listitem" {...textAttributes(paragraph.text, language)} mx="2" px="3" py="1.5" fontSize="14px" lineHeight="2" color="studio.fg">
            {paragraph.tokens.map((token, index) => (
              <Fragment key={token.kind === "word" ? `w-${token.word.startSec}-${index}` : `${token.item.id}-${index}`}>
                {spaceBefore(paragraph.tokens, index) ? " " : null}
                <Token token={token} removed={token.kind !== "word" && removed.has(token.item.id) && !skipped.has(token.item.id)} current={token.kind !== "word" && token.item.id === currentId} review={review} />
              </Fragment>
            ))}
          </Box>
        ))}
        <Box h="6" />
      </Box>
    </Flex>
  );
}

const firstWord = (token: ReviewToken) => (token.kind === "word" ? token.word : token.kind === "item" ? token.words[0] : undefined);
const lastWord = (token: ReviewToken) => (token.kind === "word" ? token.word : token.kind === "item" ? token.words.at(-1) : undefined);

/** The joining space before a token, as `joinTranscriptWords` would put it (none in CJK text); pause chips carry their own margin. */
function spaceBefore(tokens: readonly ReviewToken[], index: number): boolean {
  const word = firstWord(tokens[index]!);
  if (!word) return false;
  for (let i = index - 1; i >= 0; i -= 1) {
    const previous = lastWord(tokens[i]!);
    if (previous) return hasSpaceBefore(previous.word, word);
  }
  return false;
}

function Token({ token, removed, current, review }: { token: ReviewToken; removed: boolean; current: boolean; review: SpeechCleanupReview }) {
  if (token.kind === "word") {
    return token.cut ? (
      <Text as="span" color="studio.fgSubtle" opacity={0.6} textDecoration="line-through" title="Already cut">
        {token.word.word}
      </Text>
    ) : (
      token.word.word
    );
  }
  const { item } = token;
  const style = CATEGORY_STYLES[item.category];
  const focusProps = {
    "data-cleanup-item": item.id,
    role: "button",
    tabIndex: current ? 0 : -1,
    "aria-pressed": removed,
    "aria-current": current ? ("true" as const) : undefined,
    cursor: "pointer",
    outline: current ? "2px solid" : undefined,
    outlineColor: current ? "studio.ring" : undefined,
    outlineOffset: "2px",
    _focusVisible: { outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" },
    onClick: () => review.focus(item.id),
  } as const;
  if (token.kind === "pause") {
    return (
      <Box as="span" display="inline" borderRadius="6px" aria-label={`Pause, ${removed ? "removed" : "kept"}`} {...focusProps}>
        <PauseChip item={item} removed={removed} />
      </Box>
    );
  }
  const text = joinTranscriptWords(token.words);
  return (
    <Box
      as="span"
      px="0.5"
      mx="-0.5"
      borderRadius="3px"
      bg={removed ? `${style.color}/15` : "transparent"}
      color={removed ? "studio.fgSubtle" : "studio.fg"}
      textDecoration={removed ? "line-through" : "underline dotted"}
      textDecorationColor={style.color}
      textDecorationThickness={removed ? "2px" : "1.5px"}
      textUnderlineOffset="4px"
      transition="background 120ms ease, color 120ms ease"
      _hover={{ bg: `${style.color}/25` }}
      aria-label={`${style.label}: ${text}, ${removed ? "removed" : "kept"}`}
      title={`${style.label} · ${removed ? "removed" : "kept"}`}
      {...focusProps}
    >
      {text}
    </Box>
  );
}
