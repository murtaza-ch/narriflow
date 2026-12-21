"use client";

import { type CSSProperties, type ReactNode, useCallback, useRef, useState } from "react";
import { PlatformIcon } from "../../_components/platform-icon";
import { useInView } from "../demo";
import { Frame } from "../section-kit";
import { type Crop, Footage, FrameCopy, ProductLine, restMs, rovingKey, speak, useCaptionClock, useMotionOk } from "./extras-kit";

/*
 * Who it's for: a row of tabs over one shared frame. Every panel has the same layout: the audience and what it starts
 * from on the left, its finished clips on the right. The clips stand on a stage whose height is that of three vertical
 * clips side by side, so nothing moves when the tab changes. It changes only when someone picks a tab.
 *
 * Captions come from the product's painter, in one quiet style; the agencies' three shows each use their own, as that is
 * the point of a brand template. The footage is the hero ring's (`orbit/`), already loaded by the time this shows.
 * A panel decodes at most three videos, and only while it is the open one.
 *
 * Product facts each example rests on: the reframe crops and two-up layout (`hero/features/reframe.tsx`), title text
 * (Studio's Text tool), the clip formats 9:16 and 1:1 (`clipAspectRatioOptions`, `packages/validators/src/clip.ts`),
 * the publishing platforms (`hero/features/publish-data.ts`), brand templates and client review links
 * (`packages/validators/src/pricing.ts`).
 */

export type Audience = { key: "podcasters" | "educators" | "marketers" | "agencies"; title: string; line: string };

const LOOP_MS = 4200;
const QUIET_STYLE = "focus";

export function UseCaseTabs({ audiences }: { audiences: readonly Audience[] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const near = useInView(rootRef, "500px", { once: true });
  const inView = useInView(rootRef, "0px", { amount: 0.3 });
  const motion = useMotionOk();
  const [index, setIndex] = useState(0);

  const pick = (next: number) => {
    setIndex(next);
    // On a phone the row is wider than the screen: bring the chosen tab, and part of the next one, into it.
    const tab = tabs.current[next];
    const row = tab?.parentElement;
    if (tab && row) row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2, behavior: motion ? "smooth" : "instant" });
  };

  return (
    <div ref={rootRef} data-lp-demo="">
      <div className="uc-tabs sx-rise" data-reveal="">
        <div className="uc-tabs__row" role="tablist" aria-label="Who it's for">
        {audiences.map((audience, i) => (
          <button
            key={audience.key}
            ref={(node) => {
              tabs.current[i] = node;
            }}
            id={`uc-tab-${audience.key}`}
            type="button"
            role="tab"
            aria-selected={i === index}
            tabIndex={i === index ? 0 : -1}
            className="uc-tab"
            onClick={() => pick(i)}
            onKeyDown={(event) => {
              const next = rovingKey(event.key, i, audiences.length);
              if (next === null) return;
              event.preventDefault();
              pick(next);
              tabs.current[next]?.focus({ preventScroll: true });
            }}
          >
            {audience.title}
          </button>
        ))}
        </div>
      </div>

      <div className="sx-rise" data-reveal="" style={{ "--i": 1 } as CSSProperties}>
        <Frame tone="slate" className="lk-frame--lit uc-frame">
          {audiences.map((audience, i) => {
            const on = i === index;
            const Example = EXAMPLES[audience.key];
            return (
              <div
                key={audience.key}
                role="tabpanel"
                aria-labelledby={`uc-tab-${audience.key}`}
                tabIndex={on ? 0 : -1}
                inert={!on}
                className="uc-panel"
                data-on={on ? "" : undefined}
              >
                <Example audience={audience} near={near} play={on && inView && motion} />
              </div>
            );
          })}
        </Frame>
      </div>
    </div>
  );
}

/* ---------- The parts every example is made of ---------- */

type ExampleProps = { audience: Audience; near: boolean; play: boolean };

function Panel({ audience, start, stage, wide }: { audience: Audience; start: ReactNode; stage: ReactNode; wide?: boolean }) {
  return (
    <>
      <div className="uc-side">
        <div className="uc-text">
          <h3>{audience.title}</h3>
          <p>{audience.line}</p>
        </div>
        {start}
      </div>
      <div className="uc-stage" data-wide={wide ? "" : undefined}>
        {stage}
      </div>
    </>
  );
}

const orbit = (name: string) => ({ src: `/landing/v6/orbit/${name}.mp4`, poster: `/landing/v6/orbit/${name}.webp` });

/** One decoded video, handed to the canvases that copy its frames. */
function useSource() {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [live, setLive] = useState(false);
  return { video, live, onVideo: useCallback((node: HTMLVideoElement | null) => setVideo(node), []), onLive: useCallback((value: boolean) => setLive(value), []) };
}

function Caption({ text, play, presetId = QUIET_STYLE, y = 74, boost = 1.6 }: { text: string; play: boolean; presetId?: string; y?: number; boost?: number }) {
  const words = speak(text, LOOP_MS);
  const still = restMs(words);
  const time = useCaptionClock(play, LOOP_MS, still);
  return <ProductLine presetId={presetId} words={words} time={time} anchorYPct={y} boost={boost} stillMs={still} />;
}

/** The whole recording, with the parts that became clips marked along its length (percent from the start, percent long). */
function Recording({ length, parts, children }: { length: string; parts: readonly (readonly [number, number])[]; children: ReactNode }) {
  return (
    <div className="uc-recording">
      {children}
      <div className="uc-recording__bar">
        <span className="uc-recording__track" aria-hidden="true">
          {parts.map(([at, long]) => (
            <span key={at} style={{ left: `${at}%`, width: `${long}%` }} />
          ))}
        </span>
        {length}
      </div>
    </div>
  );
}

/* ---------- Podcasters: one wide episode, three vertical clips ---------- */

const EPISODE = { src: "/landing/v6/studio-conversation.mp4", poster: "/landing/v6/studio-conversation.webp" };
/** Crops of the wide two-host frame (1280×720): each host in 9:16, and each in a 9:8 half for the two-up. */
const HOST_LEFT: Crop = [0.147, 0, 0.3164, 1];
const HOST_RIGHT: Crop = [0.549, 0, 0.3164, 1];
const HALF_LEFT: Crop = [0.109, 0.135, 0.392, 0.62];
const HALF_RIGHT: Crop = [0.511, 0.1625, 0.392, 0.62];

function Podcasters({ audience, near, play }: ExampleProps) {
  const source = useSource();
  const copy = { video: source.video, live: source.live, poster: EPISODE.poster };
  return (
    <Panel
      audience={audience}
      start={
        <Recording
          length="58:40"
          parts={[
            [8, 5],
            [29, 7],
            [52, 6],
          ]}
        >
          <Footage {...EPISODE} alt="Two podcast hosts talking at a studio desk" near={near} play={play} focus="50% 50%" sizes="(max-width: 759px) 90vw, 380px" onVideo={source.onVideo} onLive={source.onLive} />
        </Recording>
      }
      stage={
        <>
          <div className="uc-clip">
            <FrameCopy {...copy} crop={HOST_LEFT} />
            <Caption text="Nobody warned us" play={play} />
          </div>
          <div className="uc-clip uc-clip--two">
            <div>
              <FrameCopy {...copy} crop={HALF_LEFT} />
            </div>
            <div>
              <FrameCopy {...copy} crop={HALF_RIGHT} />
            </div>
            <Caption text="One email changed it" play={play} y={50} />
          </div>
          <div className="uc-clip">
            <FrameCopy {...copy} crop={HOST_RIGHT} />
            <Caption text="Post it anyway" play={play} />
          </div>
        </>
      }
    />
  );
}

/* ---------- Coaches and educators: each question becomes a clip with its title on it ---------- */

const ANSWERS = [
  { question: "How do you keep a class listening?", from: "Lesson", says: "Ask before you explain", footage: orbit("teacher-p"), alt: "A teacher in glasses explaining a point" },
  { question: "When should I raise my price?", from: "Webinar", says: "Sooner than you think", footage: orbit("warm-podcast-p"), alt: "A coach smiling as she answers" },
  { question: "What do I post first?", from: "Q&A", says: "Answer one question", footage: orbit("gold-mic-p"), alt: "A speaker at a studio microphone" },
] as const;

function Educators({ audience, near, play }: ExampleProps) {
  return (
    <Panel
      audience={audience}
      start={
        <ul className="uc-rows">
          {ANSWERS.map((answer) => (
            <li key={answer.question}>
              <span>{answer.question}</span>
              <small>{answer.from}</small>
            </li>
          ))}
        </ul>
      }
      stage={ANSWERS.map((answer) => (
        <div key={answer.question} className="uc-clip">
          <Footage {...answer.footage} alt={answer.alt} near={near} play={play} sizes="(max-width: 759px) 45vw, 230px" />
          <span className="uc-title" aria-hidden="true">
            {answer.question}
          </span>
          <Caption text={answer.says} play={play} y={80} />
        </div>
      ))}
    />
  );
}

/* ---------- Marketers: one moment in two shapes, for every platform ---------- */

const WEBINAR = orbit("webinar-w");
const WEBINAR_CLIP = orbit("webinar-p");
const WHOLE: Crop = [0, 0, 1, 1];
/** The square, cut from the vertical file: it holds more detail of the speaker than the wide one. */
const SQUARE: Crop = [0, 0.13, 1, 0.5625];
const PLATFORMS = ["tiktok", "instagram", "youtube", "linkedin", "x", "facebook"] as const;

function Marketers({ audience, near, play }: ExampleProps) {
  const clip = useSource();
  return (
    <Panel
      audience={audience}
      wide
      start={
        <Recording length="32:05" parts={[[34, 8]]}>
          <Footage {...WEBINAR} alt="A host running a webinar from her desk" near={near} play={play} focus="50% 50%" sizes="(max-width: 759px) 90vw, 380px" />
        </Recording>
      }
      stage={
        <>
          <div className="uc-clip">
            <Footage {...WEBINAR_CLIP} crop={WHOLE} alt="The same host in a vertical clip and a square one" near={near} play={play} sizes="(max-width: 759px) 45vw, 230px" onVideo={clip.onVideo} onLive={clip.onLive} />
            <Caption text="We tried it first" play={play} y={80} boost={2} />
          </div>
          <div className="uc-clip uc-clip--square">
            <FrameCopy video={clip.video} live={clip.live} poster={WEBINAR_CLIP.poster} crop={SQUARE} />
            <Caption text="We tried it first" play={play} y={87} boost={1.3} />
          </div>
          <div className="uc-platforms">
            {PLATFORMS.map((id) => (
              <PlatformIcon key={id} id={id} />
            ))}
          </div>
        </>
      }
    />
  );
}

/* ---------- Agencies: three shows, each in its own brand template, sent to the client ---------- */

const SHOWS = [
  { name: "Street diary", presetId: "velocity", says: "Post it anyway", colours: ["#ff4d1a", "#ffffff"], footage: orbit("street-vlog-p"), alt: "A vlogger filming herself on a city street", review: "Approved" },
  { name: "Kitchen notes", presetId: "bento", says: "Start with salt", colours: ["#3b5bff", "#f4f0e7"], footage: orbit("kitchen-intro-p"), alt: "A cook holding a bag of groceries in a kitchen", review: "Approved" },
  { name: "Open door", presetId: "rise", says: "Say it loud", colours: ["#c6f04a", "#ffffff"], footage: orbit("terracotta-story-p"), alt: "A host speaking to the camera in front of a red wall", review: "In review" },
] as const;

function Agencies({ audience, near, play }: ExampleProps) {
  return (
    <Panel
      audience={audience}
      start={
        <ul className="uc-rows">
          {SHOWS.map((show) => (
            <li key={show.name}>
              <span className="uc-colours" aria-hidden="true">
                {show.colours.map((colour) => (
                  <span key={colour} style={{ background: colour }} />
                ))}
              </span>
              <span>{show.name}</span>
              <small data-ok={show.review === "Approved" ? "" : undefined}>{show.review}</small>
            </li>
          ))}
        </ul>
      }
      stage={SHOWS.map((show) => (
        <div key={show.name} className="uc-clip">
          <Footage {...show.footage} alt={show.alt} near={near} play={play} sizes="(max-width: 759px) 45vw, 230px" />
          <Caption text={show.says} presetId={show.presetId} play={play} />
        </div>
      ))}
    />
  );
}

const EXAMPLES: Record<Audience["key"], (props: ExampleProps) => ReactNode> = {
  podcasters: Podcasters,
  educators: Educators,
  marketers: Marketers,
  agencies: Agencies,
};
