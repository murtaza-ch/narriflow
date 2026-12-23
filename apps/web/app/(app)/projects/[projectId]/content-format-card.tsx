"use client";

import type { ReactNode } from "react";
import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import {
  AtSign,
  FileText,
  Mail,
  MessageCircle,
  Newspaper,
  NotebookText,
  Quote,
  Repeat2,
  Send,
  ThumbsUp,
} from "lucide-react";
import { Spinner } from "@narriflow/ui/components/spinner";
import { TEXT_OUTPUT_TYPE_LABELS, type TextOutputType } from "@narriflow/validators";

/** What each output is, shown before and while it is written. Each line states what the writer is asked for. */
export const OUTPUT_DETAILS: Record<TextOutputType, { icon: ReactNode; description: string }> = {
  blog_post: {
    icon: <FileText size={16} />,
    description: "An article built on the best story in the video.",
  },
  x_thread: {
    icon: <AtSign size={16} />,
    description: "Separate posts, each within X's limit.",
  },
  linkedin_post: {
    icon: <Newspaper size={16} />,
    description: "One decision or mistake worth telling, in short paragraphs.",
  },
  newsletter: {
    icon: <Mail size={16} />,
    description: "An email with a subject and preview line.",
  },
  show_notes: {
    icon: <NotebookText size={16} />,
    description: "A summary, chapters with times and takeaways.",
  },
  quote_cards: {
    icon: <Quote size={16} />,
    description: "Lines worth quoting, in the speaker's own words.",
  },
};

/** The clip-tile gradients, reused for avatars and covers in the mockups. */
const COVER = "linear-gradient(140deg,#c1d2f2,#5c6c96)";
const QUOTE_FRONT = "linear-gradient(135deg,#8cace0,#31486f)";
const QUOTE_BACK = "linear-gradient(140deg,#c9bcf0,#74619e)";

/** A line of text inside a mockup: a darker headline or a lighter body line. */
function Line(props: { w: string; headline?: boolean }) {
  return (
    <Box
      h={props.headline ? "7px" : "5px"}
      w={props.w}
      borderRadius="full"
      bg={props.headline ? "fg" : "bg.muted"}
      opacity={props.headline ? 0.8 : 1}
      flexShrink={0}
    />
  );
}

/** The white page every text format is drawn on. */
function Page({ children }: { children: ReactNode }) {
  return (
    <Box h="full" bg="bg.panel" borderRadius="l2" p="3.5" overflow="hidden">
      {children}
    </Box>
  );
}

const THREAD_POSTS = [
  { n: 1, widths: ["100%", "72%"] },
  { n: 2, widths: ["96%", "58%"] },
  { n: 3, widths: ["100%", "66%"] },
] as const;

const SHOW_NOTE_MOMENTS = [
  { time: "00:14", w: "78%" },
  { time: "02:31", w: "64%" },
  { time: "05:08", w: "86%" },
] as const;

/** A small mockup of what each output looks like when it is written. */
function FormatSketch({ type }: { type: TextOutputType }) {
  switch (type) {
    case "blog_post":
      return (
        <Page>
          <Stack gap="2">
            <Box h="46px" borderRadius="l1" background={COVER} />
            <Line w="86%" headline />
            <Stack gap="1.5" pt="0.5">
              <Line w="100%" />
              <Line w="94%" />
              <Line w="68%" />
            </Stack>
          </Stack>
        </Page>
      );
    case "x_thread":
      return (
        <Page>
          <Stack gap="0">
            {THREAD_POSTS.map((post, index) => (
              <Flex key={post.n} gap="2.5">
                <Flex direction="column" align="center" flexShrink={0}>
                  <Box boxSize="5" borderRadius="full" background={COVER} />
                  {index < THREAD_POSTS.length - 1 ? <Box flex="1" w="1.5px" my="1" bg="accent.muted" /> : null}
                </Flex>
                <Stack gap="1.5" flex="1" minW="0" pt="0.5" pb={index < THREAD_POSTS.length - 1 ? "2.5" : "0"}>
                  <Flex align="center" gap="1.5">
                    <Text
                      fontSize="10px"
                      fontWeight="600"
                      lineHeight="1"
                      color="accent.fg"
                      fontVariantNumeric="tabular-nums"
                    >
                      {post.n}/
                    </Text>
                    <Line w="40%" headline />
                  </Flex>
                  {post.widths.map((width) => (
                    <Line key={width} w={width} />
                  ))}
                </Stack>
              </Flex>
            ))}
          </Stack>
        </Page>
      );
    case "linkedin_post":
      return (
        <Page>
          <Stack gap="2.5">
            <Flex gap="2" align="center">
              <Box boxSize="6" borderRadius="full" background={COVER} flexShrink={0} />
              <Stack gap="1.5" flex="1">
                <Line w="48%" headline />
                <Line w="30%" />
              </Stack>
            </Flex>
            <Stack gap="1.5">
              <Line w="100%" />
              <Line w="96%" />
              <Line w="82%" />
              <Line w="54%" />
            </Stack>
            <Flex gap="3.5" align="center" color="fg.subtle" pt="0.5">
              <Box color="accent.fg">
                <ThumbsUp size={12} />
              </Box>
              <MessageCircle size={12} />
              <Repeat2 size={13} />
              <Send size={12} />
            </Flex>
          </Stack>
        </Page>
      );
    case "newsletter":
      return (
        <Page>
          <Stack gap="2.5">
            <Flex gap="2" align="center" color="fg.subtle">
              <Mail size={13} />
              <Line w="58%" headline />
            </Flex>
            <Line w="74%" />
            <Box bg="bg.subtle" borderRadius="l1" p="2.5">
              <Stack gap="1.5">
                <Line w="100%" />
                <Line w="92%" />
                <Line w="97%" />
                <Line w="46%" />
              </Stack>
            </Box>
          </Stack>
        </Page>
      );
    case "show_notes":
      return (
        <Page>
          <Stack gap="2.5">
            <Line w="52%" headline />
            <Stack gap="1.5">
              <Line w="100%" />
              <Line w="82%" />
            </Stack>
            <Stack gap="2">
              {SHOW_NOTE_MOMENTS.map((moment) => (
                <Flex key={moment.time} align="center" gap="2">
                  <Text
                    textStyle="data"
                    fontSize="9.5px"
                    lineHeight="1"
                    px="1.5"
                    py="1"
                    borderRadius="sm"
                    bg="accent.subtle"
                    color="accent.fg"
                  >
                    {moment.time}
                  </Text>
                  <Line w={moment.w} />
                </Flex>
              ))}
            </Stack>
          </Stack>
        </Page>
      );
    case "quote_cards":
      return (
        <Box position="relative" h="full">
          <Box
            position="absolute"
            top="3"
            bottom="0"
            insetStart="9"
            insetEnd="0"
            borderRadius="l2"
            background={QUOTE_BACK}
          />
          <Flex
            position="absolute"
            top="0"
            bottom="3"
            insetStart="0"
            insetEnd="9"
            direction="column"
            justify="space-between"
            px="3.5"
            py="3"
            borderRadius="l2"
            background={QUOTE_FRONT}
            color="white"
          >
            <Text aria-hidden="true" fontSize="44px" fontWeight="700" lineHeight="0.8" opacity={0.85}>
              &ldquo;
            </Text>
            <Stack gap="1.5">
              <Box h="8px" w="92%" borderRadius="full" bg="white" opacity={0.92} />
              <Box h="8px" w="64%" borderRadius="full" bg="white" opacity={0.92} />
              <Box h="4px" w="32%" mt="1" borderRadius="full" bg="white" opacity={0.5} />
            </Stack>
          </Flex>
        </Box>
      );
  }
}

/** One card per output format — before generation, and while it is written. */
export function FormatCard({ type, writing }: { type: TextOutputType; writing: boolean }) {
  return (
    <Stack gap="3" bg="bg.subtle" borderRadius="l3" p="3" transition="background 120ms ease" _hover={{ bg: "bg.muted" }}>
      <Box position="relative" h="156px">
        <Box h="full" animation={writing ? "pulse" : undefined}>
          <FormatSketch type={type} />
        </Box>
        {writing ? (
          <Flex
            position="absolute"
            top="2"
            insetEnd="2"
            align="center"
            gap="1.5"
            px="2"
            py="1"
            borderRadius="full"
            bg="accent.subtle"
            color="accent.fg"
            fontSize="11px"
          >
            <Spinner size="xs" />
            Writing…
          </Flex>
        ) : null}
      </Box>
      <Stack gap="1" px="2" pb="1.5">
        <Flex align="center" gap="2">
          <Box color="fg.muted" aria-hidden="true">
            {OUTPUT_DETAILS[type].icon}
          </Box>
          <Text fontSize="14px" fontWeight="550" color="fg">
            {TEXT_OUTPUT_TYPE_LABELS[type]}
          </Text>
        </Flex>
        <Text fontSize="13px" color="fg.muted" lineHeight="1.5">
          {OUTPUT_DETAILS[type].description}
        </Text>
      </Stack>
    </Stack>
  );
}

export const FORMAT_COLUMNS = {
  base: "1fr",
  sm: "repeat(2, minmax(0, 1fr))",
  lg: "repeat(3, minmax(0, 1fr))",
} as const;
