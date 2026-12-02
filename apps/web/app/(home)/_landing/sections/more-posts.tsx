"use client";

import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { useInView } from "../demo";
import { rovingKey, useAutoStep, useMotionOk } from "./extras-kit";

/*
 * Written posts: the content suite's text formats, with the product's own names
 * (`TEXT_OUTPUT_TYPE_LABELS`, `packages/validators/src/content-asset.ts`) and the shape the
 * writer is asked for (`OUTPUT_DETAILS` in `app/(app)/projects/[projectId]/content-suite-panel.tsx`):
 * an article with a title and sections; a numbered thread, one idea per post; a short post that
 * ends with a question; a summary, timestamps and key takeaways. Quote cards are an image format
 * and are left out. Every piece is written from the page's one sample episode (`_landing/sample.ts`),
 * and the show-notes times are the sample clips' start times (`hero/hero-data.ts`).
 */

type Block =
  | { kind: "title"; text: string }
  | { kind: "head"; text: string }
  | { kind: "para"; text: string }
  | { kind: "post"; n: number; of: number; text: string }
  | { kind: "time"; at: string; text: string }
  | { kind: "point"; text: string }
  | { kind: "ask"; text: string };

type Format = { key: string; label: string; short: string; blocks: readonly Block[] };

const FORMATS: readonly Format[] = [
  {
    key: "blog",
    label: "Blog post",
    short: "Blog post",
    blocks: [
      { kind: "title", text: "We almost quit the show in year one" },
      {
        kind: "para",
        text: "Year one had maybe forty listeners, and half of them were family. After one recording I sat in the car and stared at the wheel.",
      },
      { kind: "head", text: "The email that kept us going" },
      {
        kind: "para",
        text: "Then a teacher in Ohio wrote in. She had played an episode for her whole class. That one note bought us another year.",
      },
      { kind: "head", text: "What we tell new hosts now" },
      { kind: "para", text: "You do not need a big audience. You need one person who shows up every week." },
    ],
  },
  {
    key: "thread",
    label: "X / Twitter thread",
    short: "X thread",
    blocks: [
      { kind: "post", n: 1, of: 4, text: "We nearly ended our podcast in year one. Forty listeners, half of them family. Here is what kept us going." },
      { kind: "post", n: 2, of: 4, text: "One email. A teacher played an episode for her whole class. That note bought us another year." },
      { kind: "post", n: 3, of: 4, text: "Ship before it feels ready. Every episode we sat on for an extra week got worse." },
      { kind: "post", n: 4, of: 4, text: "You do not need a big audience. You need one person who shows up every week." },
    ],
  },
  {
    key: "linkedin",
    label: "LinkedIn / newsletter post",
    short: "LinkedIn post",
    blocks: [
      { kind: "para", text: "Year one of our podcast: forty listeners, and half of them were family." },
      { kind: "para", text: "I almost quit. Then a teacher wrote to say she had played an episode for her class." },
      {
        kind: "para",
        text: "That one note bought us another year, and it changed how I think about audience size. You need one person who shows up every week.",
      },
      { kind: "ask", text: "Who was your first real listener?" },
    ],
  },
  {
    key: "notes",
    label: "Show notes",
    short: "Show notes",
    blocks: [
      { kind: "title", text: "Episode 112 · Second albums" },
      {
        kind: "para",
        text: "Why we nearly quit in year one, the email that kept us going, and what listeners taught us about ad reads.",
      },
      { kind: "time", at: "04:12", text: "Nobody warned us about year one" },
      { kind: "time", at: "17:01", text: "One email bought us another year" },
      { kind: "time", at: "29:47", text: "Post before you feel ready" },
      { kind: "point", text: "Only read ads for things you already use." },
    ],
  },
];

const STEP_MS = 5600;

/** Plain text of a format, for the copy button and the live region. */
function plainText(format: Format): string {
  return format.blocks
    .map((block) => {
      if (block.kind === "post") return `${block.n}/${block.of} ${block.text}`;
      if (block.kind === "time") return `${block.at} ${block.text}`;
      return block.text;
    })
    .join("\n\n");
}

export function PostsDemo() {
  const rootRef = useRef<HTMLDivElement>(null);
  const inView = useInView(rootRef, "0px", { amount: 0.35 });
  const motion = useMotionOk();
  const [inside, setInside] = useState(false);
  const [focused, setFocused] = useState(false);
  const { index, pick, auto } = useAutoStep(FORMATS.length, motion && inView && !inside && !focused, STEP_MS);
  const format = FORMATS[index] ?? FORMATS[0]!;
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [copied, setCopied] = useState(false);
  // Lines write in when the tab changes, and the first time the frame scrolls in.
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (inView) setSeen(true);
  }, [inView]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    void navigator.clipboard
      ?.writeText(plainText(format))
      .then(() => setCopied(true))
      .catch(() => {
        // Clipboard refused: nothing to show.
      });
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointer and focus inside the demo only pause its automatic step.
    <div
      ref={rootRef}
      className="mp"
      data-lp-demo=""
      onPointerEnter={(event) => event.pointerType === "mouse" && setInside(true)}
      onPointerLeave={() => setInside(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div className="mp__tabs" role="tablist" aria-label="Written formats">
        {FORMATS.map((entry, i) => {
          const on = i === index;
          return (
            <button
              key={entry.key}
              ref={(node) => {
                tabs.current[i] = node;
              }}
              id={`mp-tab-${entry.key}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls="mp-panel"
              tabIndex={on ? 0 : -1}
              className="mp__tab"
              data-on={on ? "" : undefined}
              data-auto={on && auto ? "" : undefined}
              style={{ "--step": `${STEP_MS}ms` } as CSSProperties}
              onClick={() => pick(i)}
              onKeyDown={(event) => {
                const next = rovingKey(event.key, i, FORMATS.length);
                if (next === null) return;
                event.preventDefault();
                pick(next);
                tabs.current[next]?.focus();
              }}
            >
              <span className="mp__tab-long">{entry.label}</span>
              <span className="mp__tab-short">{entry.short}</span>
              <span className="mp__progress" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <div className="mp__doc" id="mp-panel" role="tabpanel" aria-labelledby={`mp-tab-${format.key}`}>
        <div className="mp__bar">
          <span className="mp__source">
            <span className="mp__source-dot" aria-hidden="true" />
            From Episode 112 · Second albums
          </span>
          <button type="button" className="mp__copy" onClick={copy} data-done={copied ? "" : undefined}>
            {copied ? (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m3.5 8.5 3 3 6-7" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" />
              </svg>
            )}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <div key={`${format.key}-${seen ? 1 : 0}`} className="mp__body" data-format={format.key} data-write={seen ? "" : undefined}>
          {format.blocks.map((block, i) => (
            <Line key={`${format.key}-${i}`} block={block} index={i} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Line({ block, index }: { block: Block; index: number }) {
  const style = { "--i": index } as CSSProperties;
  let content: ReactNode;
  switch (block.kind) {
    case "title":
      content = <h4 className="mp__title">{block.text}</h4>;
      break;
    case "head":
      content = <h5 className="mp__head">{block.text}</h5>;
      break;
    case "post":
      content = (
        <div className="mp__post">
          <span className="mp__avatar" aria-hidden="true" />
          <p>
            <span className="mp__n">
              {block.n}/{block.of}
            </span>{" "}
            {block.text}
          </p>
        </div>
      );
      break;
    case "time":
      content = (
        <p className="mp__time">
          <span>{block.at}</span>
          {block.text}
        </p>
      );
      break;
    case "point":
      content = <p className="mp__point">{block.text}</p>;
      break;
    case "ask":
      content = <p className="mp__ask">{block.text}</p>;
      break;
    default:
      content = <p className="mp__para">{block.text}</p>;
  }
  return (
    <div className="mp__line" style={style}>
      {content}
    </div>
  );
}
