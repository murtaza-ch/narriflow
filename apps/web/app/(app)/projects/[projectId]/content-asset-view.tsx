"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Check, Copy } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import {
  captionTextDirection,
  contentAssetText,
  contentChapterLines,
  contentClock,
  contentQuoteText,
  X_POST_LIMIT,
  xWeightedLength,
  type ContentAsset,
} from "@narriflow/validators";
import { markdownBlocks, markdownHtml, markdownSpans, titledHtml } from "./content-markdown";

type Copied = { text: string; html?: string };
type AssetOf<T extends ContentAsset["type"]> = Extract<ContentAsset, { type: T }>;

/** What the whole piece copies as: plain text everywhere, and HTML where an editor would show the headings. */
export function assetClipboard(asset: ContentAsset): Copied {
  const text = contentAssetText(asset);
  return asset.type === "blog_post" ? { text, html: titledHtml(asset.content.title, asset.content.body) } : { text };
}

export function CopyButton({ copy, label = "Copy", quiet = false }: { copy: Copied; label?: string; quiet?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const run = useCallback(async () => {
    try {
      if (copy.html && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": new Blob([copy.text], { type: "text/plain" }),
          "text/html": new Blob([copy.html], { type: "text/html" }),
        })]);
      } else {
        await navigator.clipboard.writeText(copy.text);
      }
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — ignore */
    }
  }, [copy.html, copy.text]);

  return (
    <Button
      size={quiet ? "xs" : "sm"}
      variant={quiet ? "ghost" : "subtle"}
      onClick={run}
      flexShrink={0}
      aria-live="polite"
      bg={copied ? "accent.subtle" : undefined}
      color={copied ? "accent.fg" : quiet ? "fg.muted" : undefined}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? "Copied" : label}
    </Button>
  );
}

function Marked({ text }: { text: string }) {
  return markdownSpans(text).map(({ text: part, mark }, index) =>
    mark === "strong" ? (
      <Box as="strong" key={index} fontWeight="600">{part}</Box>
    ) : mark === "em" ? (
      <em key={index}>{part}</em>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

/** The way a line reads. By its words, not `dir="auto"`: an Urdu paragraph may open on an English name. */
const reads = captionTextDirection;

function Prose({ markdown }: { markdown: string }) {
  return (
    <Stack gap="4" fontSize="15px" lineHeight="1.7" color="fg">
      {markdownBlocks(markdown).map((block, index) =>
        block.kind === "heading" ? (
          <Text as="h4" key={index} dir={reads(block.text)} fontSize="17px" fontWeight="600" lineHeight="1.35" pt="2">
            <Marked text={block.text} />
          </Text>
        ) : block.kind === "paragraph" ? (
          <Text key={index} dir={reads(block.text)} whiteSpace="pre-line">
            <Marked text={block.text} />
          </Text>
        ) : (
          <Points key={index} items={block.items} ordered={block.ordered} />
        ),
      )}
    </Stack>
  );
}

function Points({ items, ordered = false }: { items: readonly string[]; ordered?: boolean }) {
  return (
    <Stack as={ordered ? "ol" : "ul"} dir={reads(items.join(" "))} gap="2" ps="5" listStyleType={ordered ? "decimal" : "disc"}>
      {items.map((item, index) => (
        <Box as="li" key={index} _marker={{ color: "fg.subtle" }}>
          <Marked text={item} />
        </Box>
      ))}
    </Stack>
  );
}

function Title({ children }: { children: string }) {
  return (
    <Text as="h3" dir={reads(children)} fontSize={{ base: "21px", md: "24px" }} fontWeight="600" letterSpacing="-0.015em" lineHeight="1.25" color="fg">
      {children}
    </Text>
  );
}

/** A named part of a piece with its own copy button. */
function Part({ label, copy, copyLabel, children }: { label: string; copy?: Copied; copyLabel?: string; children: ReactNode }) {
  return (
    <Box as="section">
      <Flex align="center" justify="space-between" gap="3" minH="8" mb="1">
        <Text as="h4" fontSize="13px" fontWeight="550" color="fg.muted">
          {label}
        </Text>
        {copy ? <CopyButton quiet copy={copy} label={copyLabel} /> : null}
      </Flex>
      {children}
    </Box>
  );
}

/** One post or quote on its own surface, to be copied on its own. */
function Piece({ children, note, copy }: { children: ReactNode; note: ReactNode; copy: Copied }) {
  return (
    <Box as="li" bg="bg.panel" borderRadius="l2" px={{ base: "4", md: "5" }} pt="4" pb="2.5">
      {children}
      <Flex align="center" justify="space-between" gap="3" mt="2" minH="8">
        <Box fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums" minW="0">
          {note}
        </Box>
        <CopyButton quiet copy={copy} />
      </Flex>
    </Box>
  );
}

function Thread({ asset }: { asset: AssetOf<"x_thread"> }) {
  const { posts } = asset.content;
  return (
    <Stack as="ol" gap="2.5" listStyleType="none">
      {posts.map((post, index) => {
        const length = xWeightedLength(post);
        return (
          <Piece
            key={index}
            copy={{ text: post }}
            note={
              <>
                Post {index + 1} of {posts.length}
                <Box as="span" color={length > X_POST_LIMIT ? "danger.fg" : undefined}>
                  {` · ${length} / ${X_POST_LIMIT} characters`}
                </Box>
              </>
            }
          >
            <Text dir={reads(post)} fontSize="15px" lineHeight="1.6" color="fg" whiteSpace="pre-line">
              {post}
            </Text>
          </Piece>
        );
      })}
    </Stack>
  );
}

function Quotes({ asset }: { asset: AssetOf<"quote_cards"> }) {
  return (
    <Stack as="ul" gap="2.5" listStyleType="none">
      {asset.content.quotes.map((quote, index) => (
        <Piece key={index} copy={{ text: contentQuoteText(quote) }} note={[quote.speaker, contentClock(quote.startSec)].filter(Boolean).join(" · ")}>
          <Text dir={reads(quote.text)} fontSize="17px" fontWeight="500" lineHeight="1.45" color="fg">
            &ldquo;{quote.text}&rdquo;
          </Text>
        </Piece>
      ))}
    </Stack>
  );
}

function Email({ asset }: { asset: AssetOf<"newsletter"> }) {
  const { subject, preview, body } = asset.content;
  return (
    <Stack gap="4">
      <Part label="Subject" copy={{ text: subject }}>
        <Text dir={reads(subject)} fontSize="17px" fontWeight="600" color="fg">
          {subject}
        </Text>
      </Part>
      {preview ? (
        <Part label="Preview line" copy={{ text: preview }}>
          <Text dir={reads(preview)} fontSize="15px" color="fg">
            {preview}
          </Text>
        </Part>
      ) : null}
      <Part label="Email" copy={{ text: body, html: markdownHtml(body) }}>
        <Prose markdown={body} />
      </Part>
    </Stack>
  );
}

function ShowNotes({ asset }: { asset: AssetOf<"show_notes"> }) {
  const { title, summary, chapters, takeaways, mentioned } = asset.content;
  return (
    <Stack gap="6" fontSize="15px" lineHeight="1.65" color="fg">
      <Stack gap="3">
        <Title>{title}</Title>
        <Text dir={reads(summary)}>{summary}</Text>
      </Stack>
      {chapters.length > 0 ? (
        <Part label="Chapters" copy={{ text: contentChapterLines(chapters) }} copyLabel="Copy chapters">
          <Stack as="ol" gap="1.5" listStyleType="none">
            {chapters.map((chapter) => (
              <Flex as="li" key={chapter.startSec} gap="4">
                <Text as="span" minW="14" flexShrink={0} color="fg.muted" fontVariantNumeric="tabular-nums">
                  {contentClock(chapter.startSec)}
                </Text>
                <Text as="span" dir={reads(chapter.title)}>
                  {chapter.title}
                </Text>
              </Flex>
            ))}
          </Stack>
        </Part>
      ) : null}
      {takeaways.length > 0 ? (
        <Part label="Takeaways">
          <Points items={takeaways} />
        </Part>
      ) : null}
      {mentioned.length > 0 ? (
        <Part label="Mentioned">
          <Text dir={reads(mentioned.join(" "))}>{mentioned.join(", ")}</Text>
        </Part>
      ) : null}
    </Stack>
  );
}

/** One written piece as it will read where it is published. */
export function ContentAssetView({ asset }: { asset: ContentAsset }) {
  switch (asset.type) {
    case "blog_post":
      return (
        <Stack gap="5">
          <Title>{asset.content.title}</Title>
          <Prose markdown={asset.content.body} />
        </Stack>
      );
    case "x_thread":
      return <Thread asset={asset} />;
    case "linkedin_post":
      return <Prose markdown={asset.content.body} />;
    case "newsletter":
      return <Email asset={asset} />;
    case "show_notes":
      return <ShowNotes asset={asset} />;
    case "quote_cards":
      return <Quotes asset={asset} />;
  }
}
