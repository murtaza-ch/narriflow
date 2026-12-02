"use client";

import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { PlatformIcon } from "../../_components/platform-icon";
import type { CaptionWord } from "../caption/lazy";
import { useInView } from "../demo";
import { Frame } from "../section-kit";
import {
  type Crop,
  Footage,
  FrameCopy,
  ProductLine,
  restMs,
  rovingKey,
  speak,
  useAutoStep,
  useCaptionClock,
  useMotionOk,
} from "./extras-kit";

export type Audience = { key: "podcasters" | "educators" | "marketers" | "agencies"; title: string; line: string };

/** Plan names resolved on the server for the gates an example shows. */
export type UseCasePlans = { review: string | null };

const STEP_MS = 7000;
const HOLD_MS = 12000;
const LOOP_MS = 4200;

/*
 * Who it's for: four workflows, one shared panel. Each example shows what goes in and what comes out, with
 * real footage (`.scratch/landing-v6/footage/README.md`) and real captions from the product painter. At most
 * two videos decode at once (the active example's); the other views copy their frames to canvases.
 *
 * Product facts each example rests on: the reframe crops and two-up layout (`hero/features/reframe.tsx`,
 * PAGE-V4 feature 03), title text (Studio's Text tool), the clip formats 9:16 and 1:1 (`clipAspectRatioOptions`,
 * `packages/validators/src/clip.ts`), the publishing platforms (`hero/features/publish-data.ts`), Brand
 * Templates per brand profile and client review rooms (`packages/validators/src/pricing.ts`). The episode,
 * its times and scores are the page's sample (`_landing/sample.ts`, `hero/hero-data.ts`).
 */

/** Crops of the wide two-host frame (1280×720): each host in 9:16, and each in a 9:8 half for the two-up. */
const CROP_LEFT: Crop = [0.147, 0, 0.3164, 1];
const CROP_RIGHT: Crop = [0.549, 0, 0.3164, 1];
const HALF_LEFT: Crop = [0.109, 0.135, 0.392, 0.62];
const HALF_RIGHT: Crop = [0.511, 0.1625, 0.392, 0.62];
/** A 16:9 band of a portrait (720×1280) source, around the face. */
const band = (y: number): Crop => [0, y, 1, 0.3164];
const WHOLE: Crop = [0, 0, 1, 1];

export function UseCaseSwitcher({ audiences, plans }: { audiences: readonly Audience[]; plans: UseCasePlans }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const near = useInView(rootRef, "500px", { once: true });
  const inView = useInView(rootRef, "0px", { amount: 0.3 });
  const motion = useMotionOk();
  const [inside, setInside] = useState(false);
  const [focused, setFocused] = useState(false);
  const running = motion && inView;
  const { index, pick, auto } = useAutoStep(audiences.length, running && !inside && !focused, STEP_MS, HOLD_MS);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const active = audiences[index] ?? audiences[0]!;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointer and focus inside the section only pause its automatic step.
    <div
      ref={rootRef}
      className="ucx"
      data-lp-demo=""
      onPointerEnter={(event) => event.pointerType === "mouse" && setInside(true)}
      onPointerLeave={() => setInside(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div className="ucx__list" role="tablist" aria-label="Who it's for" aria-orientation="vertical">
        {audiences.map((audience, i) => {
          const on = i === index;
          return (
            <button
              key={audience.key}
              ref={(node) => {
                tabs.current[i] = node;
              }}
              id={`ucx-tab-${audience.key}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`ucx-panel-${audience.key}`}
              tabIndex={on ? 0 : -1}
              className="ucx__tab sx-rise"
              data-reveal=""
              data-on={on ? "" : undefined}
              data-auto={on && auto ? "" : undefined}
              style={{ "--i": i, "--step": `${STEP_MS}ms` } as CSSProperties}
              onClick={() => pick(i)}
              onKeyDown={(event) => {
                const next = rovingKey(event.key, i, audiences.length, true);
                if (next === null) return;
                event.preventDefault();
                pick(next);
                tabs.current[next]?.focus();
              }}
            >
              <span className="ucx__num">{String(i + 1).padStart(2, "0")}</span>
              <span className="ucx__tab-text">
                <span className="ucx__tab-title">{audience.title}</span>
                <span className="ucx__tab-line">{audience.line}</span>
              </span>
              <span className="ucx__progress" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <p className="ucx__now" aria-hidden="true">
        {active.line}
      </p>

      <div className="ucx__stage sx-rise" data-reveal="" style={{ "--i": 1 } as CSSProperties}>
        <Frame tone="slate" className="ucx__frame">
          {audiences.map((audience, i) => {
            const on = i === index;
            return (
              <div
                key={audience.key}
                id={`ucx-panel-${audience.key}`}
                role="tabpanel"
                aria-labelledby={`ucx-tab-${audience.key}`}
                aria-hidden={on ? undefined : true}
                inert={!on}
                className={`ucs ucs--${audience.key}`}
                data-on={on ? "" : undefined}
              >
                <Example kind={audience.key} near={near} live={on && running} shown={on} plans={plans} />
              </div>
            );
          })}
        </Frame>
      </div>
    </div>
  );
}

function Example({ kind, near, live, shown, plans }: { kind: Audience["key"]; near: boolean; live: boolean; shown: boolean; plans: UseCasePlans }) {
  if (kind === "podcasters") return <Podcasters near={near} live={live} shown={shown} />;
  if (kind === "educators") return <Educators near={near} live={live} shown={shown} />;
  if (kind === "marketers") return <Marketers near={near} live={live} shown={shown} />;
  return <Agencies near={near} live={live} shown={shown} plans={plans} />;
}

type SceneProps = { near: boolean; live: boolean; shown: boolean };

/** The one video a scene decodes, handed to its frame copies once frames are showing. */
function useSource() {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [live, setLive] = useState(false);
  return { video, live, onVideo: useCallback((node: HTMLVideoElement | null) => setVideo(node), []), onLive: useCallback((value: boolean) => setLive(value), []) };
}

function useLine(phrase: string, live: boolean, restartKey: unknown) {
  const words = speak(phrase, LOOP_MS, 240);
  const time = useCaptionClock(live, LOOP_MS, restMs(words), restartKey);
  return { words, time, still: restMs(words) };
}

function Scene({ inLabel, input, outLabel, output }: { inLabel: string; input: ReactNode; outLabel: string; output: ReactNode }) {
  return (
    <>
      <div className="ucs__in">
        <p className="ucs__label">{inLabel}</p>
        {input}
      </div>
      <div className="ucs__flow" aria-hidden="true">
        <span className="ucs__flow-line" />
        <span className="ucs__flow-dot lp-loop" />
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 8h10M9 4l4 4-4 4" />
        </svg>
      </div>
      <div className="ucs__out">
        <p className="ucs__label">{outLabel}</p>
        {output}
      </div>
    </>
  );
}

function Caption({ presetId, line, anchorYPct = 72, boost = 1.6 }: { presetId: string; line: { words: CaptionWord[]; time: ReturnType<typeof useCaptionClock>; still: number }; anchorYPct?: number; boost?: number }) {
  return <ProductLine presetId={presetId} words={line.words} time={line.time} anchorYPct={anchorYPct} boost={boost} stillMs={line.still} />;
}

/* ---------- Podcasters: a wide two-host episode becomes three vertical clips ---------- */

const EPISODE_MOMENTS = [
  { at: "04:12", title: "Nobody warned us about year one", score: 91 },
  { at: "17:01", title: "One email bought us another year", score: 97 },
  { at: "29:47", title: "Post before you feel ready", score: 94 },
] as const;

function Podcasters({ near, live, shown }: SceneProps) {
  const source = useSource();
  const a = useLine("Nobody warned us", live, shown);
  const b = useLine("One email changed it", live, shown);
  const c = useLine("Post it anyway", live, shown);
  return (
    <Scene
      inLabel="In: one episode"
      input={
        <>
          <div className="ucs__wide">
            <Footage
              src="/landing/v6/studio-conversation.mp4"
              poster="/landing/v6/studio-conversation.webp"
              alt="Two podcast hosts talking at a studio desk"
              near={near}
              play={live}
              focus="50% 50%"
              sizes="(max-width: 700px) 40vw, 360px"
              onVideo={source.onVideo}
              onLive={source.onLive}
            />
            <span className="ucs__time">58:40</span>
          </div>
          <p className="ucs__title">Episode 112 · Second albums</p>
          <ul className="ucs__moments">
            {EPISODE_MOMENTS.map((moment, i) => (
              <li key={moment.at} style={{ "--i": i } as CSSProperties}>
                <span className="ucs__at">{moment.at}</span>
                <span className="ucs__moment">{moment.title}</span>
                <span className="ucs__score">{moment.score}</span>
              </li>
            ))}
          </ul>
        </>
      }
      outLabel="Out: three vertical clips"
      output={
        <div className="ucs__row ucs__row--three">
          <Vertical i={0} score={91}>
            <FrameCopy video={source.video} live={source.live} poster="/landing/v6/studio-conversation.webp" crop={CROP_LEFT} />
            <Caption presetId="labels" line={a} anchorYPct={74} />
          </Vertical>
          <Vertical i={1} score={97}>
            <div className="ucs__twoup">
              <FrameCopy video={source.video} live={source.live} poster="/landing/v6/studio-conversation.webp" crop={HALF_LEFT} className="ucs__half" />
              <FrameCopy video={source.video} live={source.live} poster="/landing/v6/studio-conversation.webp" crop={HALF_RIGHT} className="ucs__half ucs__half--b" />
            </div>
            <Caption presetId="boom" line={b} anchorYPct={50} />
          </Vertical>
          <Vertical i={2} score={94}>
            <FrameCopy video={source.video} live={source.live} poster="/landing/v6/studio-conversation.webp" crop={CROP_RIGHT} />
            <Caption presetId="tape" line={c} anchorYPct={74} />
          </Vertical>
        </div>
      }
    />
  );
}

function Vertical({ i, score, children }: { i: number; score?: number; children: ReactNode }) {
  return (
    <div className="ucs__clip" style={{ "--i": i } as CSSProperties}>
      {children}
      {score ? (
        <span className="ucs__chip">
          <b>{score}</b> Virality
        </span>
      ) : null}
    </div>
  );
}

/* ---------- Coaches and educators: one lesson clip with its question as title text ---------- */

function Educators({ near, live, shown }: SceneProps) {
  const source = useSource();
  const line = useLine("Ask before you explain", live, shown);
  return (
    <Scene
      inLabel="In: a recorded lesson"
      input={
        <>
          <div className="ucs__wide">
            <Footage
              src="/landing/v6/teacher.mp4"
              poster="/landing/v6/teacher.webp"
              alt="A teacher in glasses leaning in to explain a point"
              near={near}
              play={live}
              crop={band(0.26)}
              sizes="(max-width: 700px) 40vw, 360px"
              onVideo={source.onVideo}
              onLive={source.onLive}
            />
            <span className="ucs__rec">
              <span aria-hidden="true" /> Q&amp;A
            </span>
          </div>
          <p className="ucs__title">Lesson recording</p>
          <ul className="ucs__transcript">
            <li style={{ "--i": 0 } as CSSProperties}>…and that is where most of the hour goes.</li>
            <li className="ucs__q" style={{ "--i": 1 } as CSSProperties}>
              How do you keep a class listening?
            </li>
            <li style={{ "--i": 2 } as CSSProperties}>Ask before you explain. Let them guess first.</li>
          </ul>
        </>
      }
      outLabel="Out: the answer as a clip"
      output={
        <div className="ucs__row ucs__row--one">
          <div className="ucs__clip ucs__clip--big" style={{ "--i": 0 } as CSSProperties}>
            <FrameCopy video={source.video} live={source.live} poster="/landing/v6/teacher.webp" crop={WHOLE} />
            <span className="ucs__titletext">How do you keep a class listening?</span>
            <Caption presetId="dossier" line={line} anchorYPct={78} />
          </div>
          <ul className="ucs__notes">
            <li style={{ "--i": 1 } as CSSProperties}>
              <b>Title text</b>
              The question, inside the safe zone
            </li>
            <li style={{ "--i": 2 } as CSSProperties}>
              <b>Captions</b>
              Dossier, timed word by word
            </li>
            <li style={{ "--i": 3 } as CSSProperties}>
              <b>Framing</b>
              9:16, the speaker kept in frame
            </li>
          </ul>
        </div>
      }
    />
  );
}

/* ---------- Marketers: the same clip in 9:16 and 1:1, for each platform ---------- */

function Marketers({ near, live, shown }: SceneProps) {
  const source = useSource();
  const line = useLine("We tried it at launch", live, shown);
  return (
    <Scene
      inLabel="In: a customer interview"
      input={
        <>
          <div className="ucs__wide">
            <Footage
              src="/landing/v6/floral-story.mp4"
              poster="/landing/v6/floral-story.webp"
              alt="A speaker in a floral shirt talking to the camera in a bright room"
              near={near}
              play={live}
              crop={band(0.12)}
              sizes="(max-width: 700px) 40vw, 360px"
              onVideo={source.onVideo}
              onLive={source.onLive}
            />
          </div>
          <p className="ucs__title">Customer interview</p>
          <ul className="ucs__moments ucs__moments--plain">
            <li style={{ "--i": 0 } as CSSProperties}>
              <span className="ucs__at">9:16</span>
              <span className="ucs__moment">TikTok, Instagram Reels, YouTube Shorts</span>
            </li>
            <li style={{ "--i": 1 } as CSSProperties}>
              <span className="ucs__at">1:1</span>
              <span className="ucs__moment">LinkedIn, X, Facebook</span>
            </li>
          </ul>
        </>
      }
      outLabel="Out: one clip, two formats"
      output={
        <div className="ucs__row ucs__row--formats">
          <div className="ucs__format" style={{ "--i": 0 } as CSSProperties}>
            <div className="ucs__clip ucs__clip--tall">
              <FrameCopy video={source.video} live={source.live} poster="/landing/v6/floral-story.webp" crop={WHOLE} />
              <Caption presetId="pills" line={line} anchorYPct={72} />
              <span className="ucs__ratio">9:16</span>
            </div>
            <span className="ucs__marks">
              <PlatformIcon id="tiktok" />
              <PlatformIcon id="instagram" />
              <PlatformIcon id="youtube" />
            </span>
          </div>
          <div className="ucs__format" style={{ "--i": 1 } as CSSProperties}>
            <div className="ucs__clip ucs__clip--square">
              <FrameCopy video={source.video} live={source.live} poster="/landing/v6/floral-story.webp" crop={[0, 0.12, 1, 0.5625]} />
              <Caption presetId="pills" line={line} anchorYPct={74} boost={1.3} />
              <span className="ucs__ratio">1:1</span>
            </div>
            <span className="ucs__marks">
              <PlatformIcon id="linkedin" />
              <PlatformIcon id="x" />
              <PlatformIcon id="facebook" />
            </span>
          </div>
        </div>
      }
    />
  );
}

/* ---------- Agencies: two clients, two brand templates, review links ---------- */

const CLIENTS = [
  {
    key: "travel",
    show: "Travel show",
    template: "Travel show template",
    presetId: "velocity",
    swatches: ["#FF4D1A", "#0B0B0B", "#FFFFFF"],
    video: "/landing/v6/street-vlog.mp4",
    poster: "/landing/v6/street-vlog.webp",
    alt: "A vlogger talking to her handheld camera on a city street",
    phrase: "Post it anyway",
    crop: band(0.12),
  },
  {
    key: "podcast",
    show: "Interview podcast",
    template: "Podcast template",
    presetId: "bento",
    swatches: ["#3B5BFF", "#1A1D25", "#F4F0E7"],
    video: "/landing/v6/studio-red-angle.mp4",
    poster: "/landing/v6/studio-red-angle.webp",
    alt: "A podcast host talking to her co-host at a red microphone",
    phrase: "Show up again",
    crop: band(0.18),
  },
] as const;

function Agencies({ near, live, shown, plans }: SceneProps & { plans: UseCasePlans }) {
  const first = useSource();
  const second = useSource();
  const sources = [first, second];
  const lines = [useLine(CLIENTS[0].phrase, live, shown), useLine(CLIENTS[1].phrase, live, shown)];
  // The second client's review comes back while the example is on screen; at rest both are approved.
  const motion = useMotionOk();
  const [approved, setApproved] = useState(!motion);
  useEffect(() => {
    if (!motion) {
      setApproved(true);
      return;
    }
    if (!shown) {
      setApproved(false);
      return;
    }
    const timer = window.setTimeout(() => setApproved(true), 2600);
    return () => window.clearTimeout(timer);
  }, [shown, motion]);

  return (
    <Scene
      inLabel="In: two clients, one workspace"
      input={
        <ul className="ucs__clients">
          {CLIENTS.map((client, i) => (
            <li key={client.key} style={{ "--i": i } as CSSProperties}>
              <div className="ucs__thumb">
                <FrameCopy video={sources[i]?.video ?? null} live={sources[i]?.live ?? false} poster={client.poster} crop={client.crop} />
              </div>
              <span className="ucs__client">
                <b>{client.show}</b>
                <span className="ucs__swatches" aria-hidden="true">
                  {client.swatches.map((colour) => (
                    <span key={colour} style={{ background: colour }} />
                  ))}
                </span>
                {client.template}
              </span>
            </li>
          ))}
          <li className="ucs__note" style={{ "--i": 2 } as CSSProperties}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.7.7M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.7-.7" />
            </svg>
            Each client approves their clips from a review link.
          </li>
        </ul>
      }
      outLabel="Out: on-brand clips, sent for review"
      output={
        <div className="ucs__row ucs__row--two">
          {CLIENTS.map((client, i) => {
            const ok = i === 0 || approved;
            const source = sources[i];
            const line = lines[i];
            return (
              <div key={client.key} className="ucs__agency" style={{ "--i": i } as CSSProperties}>
                <div className="ucs__clip ucs__clip--tall">
                  <Footage
                    src={client.video}
                    poster={client.poster}
                    alt={client.alt}
                    near={near}
                    play={live}
                    sizes="(max-width: 700px) 40vw, 260px"
                    onVideo={source?.onVideo}
                    onLive={source?.onLive}
                  />
                  {line ? <Caption presetId={client.presetId} line={line} anchorYPct={72} /> : null}
                  <span className="ucs__brand">
                    <span className="ucs__swatches" aria-hidden="true">
                      {client.swatches.map((colour) => (
                        <span key={colour} style={{ background: colour }} />
                      ))}
                    </span>
                    {client.template}
                  </span>
                </div>
                <span className="ucs__review" data-ok={ok ? "" : undefined}>
                  <span className="ucs__review-icon" aria-hidden="true">
                    {ok ? (
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path d="m3.5 8.5 3 3 6-7" />
                      </svg>
                    ) : (
                      <span />
                    )}
                  </span>
                  <span className="ucs__review-text">
                    Review link
                    <b>{ok ? "Approved" : "Waiting for the client"}</b>
                  </span>
                  {i === 1 && plans.review ? <span className="ucs__plan">{plans.review}</span> : null}
                </span>
              </div>
            );
          })}
        </div>
      }
    />
  );
}
