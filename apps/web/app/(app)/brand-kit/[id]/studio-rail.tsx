"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Flex, Stack, Text, chakra } from "@chakra-ui/react";
import { Check } from "lucide-react";
import { STUDIO_SECTIONS, studioSectionElementId, type StudioSectionId } from "./studio-sections";

/** A section counts as current once its top passes this share of the viewport. */
const CURRENT_LINE = 0.3;

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Scrolls to a section and names it in the address, so a reload or a shared link lands there. */
export function scrollToStudioSection(id: StudioSectionId, behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth") {
  document.getElementById(studioSectionElementId(id))?.scrollIntoView({ behavior, block: "start" });
  const url = new URL(window.location.href);
  url.searchParams.set("section", id);
  window.history.replaceState(window.history.state, "", url);
}

/** The section under the reading line as the page scrolls. */
export function useCurrentStudioSection(): StudioSectionId {
  const [current, setCurrent] = useState<StudioSectionId>(STUDIO_SECTIONS[0].id);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = window.innerHeight * CURRENT_LINE;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let next: StudioSectionId = STUDIO_SECTIONS[0].id;
      for (const section of STUDIO_SECTIONS) {
        const element = document.getElementById(studioSectionElementId(section.id));
        if (element && element.getBoundingClientRect().top <= line) next = section.id;
      }
      setCurrent(atBottom ? STUDIO_SECTIONS[STUDIO_SECTIONS.length - 1]!.id : next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return current;
}

/** "5 of 9" around a ring that fills with the done sections; a full ring becomes a solid check, never an empty-looking circle. */
function CompletenessRing({ done, total }: { done: number; total: number }) {
  const radius = 15;
  const length = 2 * Math.PI * radius;
  if (done >= total) {
    return (
      <Flex align="center" gap="3">
        <Flex boxSize="9" flexShrink={0} align="center" justify="center" borderRadius="full" bg="accent.solid" color="accent.contrast" aria-hidden>
          <Check size={17} strokeWidth={2.75} />
        </Flex>
        <Text fontSize="13px" fontWeight="500" fontVariantNumeric="tabular-nums">
          {done} of {total}
        </Text>
      </Flex>
    );
  }
  return (
    <Flex align="center" gap="3">
      <chakra.svg boxSize="9" viewBox="0 0 36 36" flexShrink={0} aria-hidden>
        <circle cx="18" cy="18" r={radius} fill="none" strokeWidth="3" stroke="var(--chakra-colors-bg-muted)" />
        <chakra.circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          stroke="accent.solid"
          transform="rotate(-90 18 18)"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - done / total)}
          transition="stroke-dashoffset 400ms cubic-bezier(0.22, 1, 0.36, 1)"
        />
      </chakra.svg>
      <Text fontSize="13px" fontWeight="500" fontVariantNumeric="tabular-nums">
        {done} of {total}
      </Text>
    </Flex>
  );
}

/** The wide-screen rail: progress, then every section with its done mark; it follows the scroll. */
export function StudioRail({ done, current }: { done: Record<StudioSectionId, boolean>; current: StudioSectionId }) {
  const count = STUDIO_SECTIONS.filter((section) => done[section.id]).length;
  return (
    <Stack as="nav" aria-label="Brand sections" gap="4" position="sticky" top="6">
      <CompletenessRing done={count} total={STUDIO_SECTIONS.length} />
      <Stack gap="0.5">
        {STUDIO_SECTIONS.map((section) => {
          const active = section.id === current;
          return (
            <chakra.button
              key={section.id}
              type="button"
              aria-current={active ? "location" : undefined}
              onClick={() => scrollToStudioSection(section.id)}
              display="flex"
              alignItems="center"
              justifyContent="space-between"
              gap="2"
              h="9"
              px="3"
              borderRadius="l2"
              fontSize="13.5px"
              fontWeight="500"
              textAlign="left"
              cursor="pointer"
              bg={active ? "bg.soft" : "transparent"}
              color={active ? "fg" : "fg.muted"}
              transition="background 150ms ease, color 150ms ease"
              _hover={{ color: "fg", bg: active ? "bg.soft" : "bg.subtle" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "1px" }}
            >
              <Text as="span" truncate>
                {section.label}
              </Text>
              {done[section.id] ? (
                <Box as="span" color="accent.fg" display="inline-flex" aria-label="Done">
                  <Check size={14} strokeWidth={2.5} />
                </Box>
              ) : null}
            </chakra.button>
          );
        })}
      </Stack>
    </Stack>
  );
}

/** Narrower screens: the sections as a chip row that scrolls sideways and stays under the top bar. */
export function StudioChips({ done, current }: { done: Record<StudioSectionId, boolean>; current: StudioSectionId }) {
  const count = STUDIO_SECTIONS.filter((section) => done[section.id]).length;
  const row = useRef<HTMLDivElement>(null);
  // Keep the current chip in view as the page scrolls, moving only the row (never the page).
  useEffect(() => {
    const container = row.current;
    const chip = document.getElementById(`brand-chip-${current}`);
    if (!container || !chip) return;
    const left = chip.offsetLeft - (container.clientWidth - chip.offsetWidth) / 2;
    container.scrollTo({ left: Math.max(0, left), behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [current]);
  return (
    <Flex
      ref={row}
      as="nav"
      aria-label="Brand sections"
      position="sticky"
      top={{ base: "48px", lg: "0" }}
      zIndex="docked"
      bg="bg"
      mx={{ base: "-4", md: "-10" }}
      px={{ base: "4", md: "10" }}
      py="2.5"
      gap="1.5"
      align="center"
      overflowX="auto"
      css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
    >
      <Text flexShrink={0} fontSize="12px" fontWeight="500" color="fg.muted" fontVariantNumeric="tabular-nums" pe="1">
        {count} of {STUDIO_SECTIONS.length}
      </Text>
      {STUDIO_SECTIONS.map((section) => {
        const active = section.id === current;
        return (
          <chakra.button
            key={section.id}
            id={`brand-chip-${section.id}`}
            type="button"
            aria-current={active ? "location" : undefined}
            onClick={() => scrollToStudioSection(section.id)}
            display="inline-flex"
            alignItems="center"
            gap="1"
            flexShrink={0}
            h="8"
            px="3"
            borderRadius="full"
            fontSize="13px"
            fontWeight="500"
            whiteSpace="nowrap"
            cursor="pointer"
            bg={active ? "bg.muted" : "bg.subtle"}
            color={active ? "fg" : "fg.muted"}
            transition="background 150ms ease, color 150ms ease"
            _focusVisible={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "1px" }}
          >
            {done[section.id] ? (
              <Box as="span" color="accent.fg" display="inline-flex" aria-label="Done">
                <Check size={12} strokeWidth={2.5} />
              </Box>
            ) : null}
            {section.label}
          </chakra.button>
        );
      })}
    </Flex>
  );
}
