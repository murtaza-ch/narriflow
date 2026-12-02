"use client";

import Image from "next/image";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { formatTimecode, useDemo, usePageMotion, useReducedMotion } from "../demo";
import { Footage } from "../hero/footage";
import { type HeroClip, SOURCE } from "../hero/hero-data";
import type { Sample } from "../types";
import { API_ACCEPTED, API_CALLBACK, API_REQUEST, AUTOPILOT, EARLIER_ASK, EARLIER_CLIPS, EARLIER_REPLY, IDS, NEXT_EPISODE } from "./tools-data";

/*
 * The three automation demos. Each starts in its finished state (the server
 * HTML, and what reduced-motion visitors keep), resets when it scrolls in and
 * plays its sequence on the page's demo clock, so the page pause control,
 * hidden tabs and leaving the viewport all stop it where it is.
 */

const at = (step: number, n: number) => step >= n;

/** Footage may run: page not paused and motion allowed. */
function useFootageRuns(): boolean {
  const { paused } = usePageMotion();
  const reduced = useReducedMotion();
  return !paused && !reduced;
}

function Score({ value }: { value: number }) {
  return (
    <span className="lt-score" title={`Virality score ${value}`}>
      {value}
    </span>
  );
}

/** A new element growing into a stacked column, so what is above moves up smoothly. */
function Grow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={className ? `lt-grow ${className}` : "lt-grow"}>
      <div className="lt-grow__inner">{children}</div>
    </div>
  );
}

/* ---------- Inside Claude and ChatGPT ---------- */

type ToolCall = { name: string; result: string };

const ASSISTANT_TYPE_MS = 1300;

export function AssistantDemo({ sample, clips }: { sample: Sample; clips: readonly HeroClip[] }) {
  const prompt = `Import this episode and show me the best clips: ${sample.episode.link}`;
  const ranked = [...clips].sort((a, b) => b.score - a.score);
  const calls: readonly ToolCall[] = [
    { name: "narriflow_list_workspaces", result: `workspaceId "${IDS.workspace}"` },
    { name: "narriflow_submit_video", result: `${sample.episode.length} episode · importing` },
    { name: "narriflow_get_operation", result: `completed · ${ranked.length} clips` },
    { name: "narriflow_list_clips", result: "ranked by virality" },
  ];
  // Steps: 1 sent; 2..9 the four calls (running, done); 10 calls fold away; 11 the reply; 12 the clip card.
  const LAST = 12;
  const [step, setStep] = useState(LAST);
  const [typed, setTyped] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const runs = useFootageRuns();

  const demo = useDemo({
    amount: 0.25,
    loop: true,
    loopDelay: 400,
    reset: () => {
      setStep(0);
      setTyped(0);
      setOpen(false);
      setActive(0);
    },
    script: async (ctx) => {
      await ctx.wait(500);
      await ctx.frames(ASSISTANT_TYPE_MS, (p) => setTyped(Math.round(p * prompt.length)), (x) => x);
      await ctx.wait(350);
      setTyped(0);
      setStep(1);
      const beats = [650, 450, 300, 750, 300, 1100, 300, 500, 650, 350, 450];
      for (let s = 2; s <= LAST; s++) {
        await ctx.wait(beats[s - 2] ?? 400);
        setStep(s);
      }
      await ctx.wait(1800);
      // Walk the ranked list once, as a reader's eye would.
      for (let i = 1; i < Math.min(3, ranked.length); i++) {
        setActive(i);
        await ctx.wait(1600);
      }
      setActive(0);
      await ctx.wait(2200);
    },
  });

  const folded = at(step, 10) && !open;
  const top = ranked[active] ?? ranked[0];

  return (
    <div className="lt-chat" {...demo.rootProps}>
      <div className="lt-chat__bar">
        <span className="lt-chat__name">New chat</span>
        <span className="lt-chat__conn">
          <span className="lt-chat__conn-dot" aria-hidden="true" />
          Narriflow connector
        </span>
      </div>

      <div className="lt-chat__stream" aria-live="polite">
        <div className="lt-chat__earlier">
          <div className="lt-chat__me">
            <p className="lt-chat__bubble">{EARLIER_ASK}</p>
          </div>
          <div className="lt-tools" data-folded="">
            <span className="lt-tools__head">
              <span className="lt-tools__mark" aria-hidden="true">
                <NarriflowMark />
              </span>
              Used 1 Narriflow tool
            </span>
          </div>
          <p className="lt-chat__reply">{EARLIER_REPLY}</p>
          <ol className="lt-thumbs" aria-label="Clips, best first">
            {EARLIER_CLIPS.map((clip) => (
              <li key={clip.id} className="lt-thumb">
                <Footage poster={clip.poster} video={clip.video} alt={clip.alt} playing={runs && !at(step, 11)} sizes="160px" />
                <Score value={clip.score} />
                <span className="lt-thumb__time">{formatTimecode(clip.durationSec)}</span>
              </li>
            ))}
          </ol>
        </div>

        {at(step, 1) ? (
          <Grow className="lt-chat__me">
            <p className="lt-chat__bubble">
              Import this episode and show me the best clips: <span className="lt-chat__link">{sample.episode.link}</span>
            </p>
          </Grow>
        ) : null}

        {at(step, 2) ? (
          <Grow>
            <div className="lt-tools" data-folded={folded ? "" : undefined}>
              <button
                type="button"
                className="lt-tools__head"
                aria-expanded={!folded}
                disabled={!at(step, 10)}
                onClick={() => setOpen((value) => !value)}
              >
                <span className="lt-tools__mark" aria-hidden="true">
                  <NarriflowMark />
                </span>
                {at(step, 9) ? `Used ${calls.length} Narriflow tools` : "Using Narriflow"}
                <svg className="lt-tools__chev" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4 6l4 4 4-4" />
                </svg>
              </button>
              <div className="lt-tools__fold">
                <ol className="lt-tools__list">
                  {calls.map((call, i) => {
                    const running = 2 + i * 2;
                    if (!at(step, running)) return null;
                    const done = at(step, running + 1);
                    return (
                      <Grow key={call.name}>
                        <li className="lt-tools__row">
                          <span className="lt-tools__state" data-done={done ? "" : undefined} aria-hidden="true" />
                          <span className="lt-tools__call">{call.name}</span>
                          <span className="lt-tools__result" data-in={done ? "" : undefined}>
                            {done ? call.result : "running"}
                          </span>
                        </li>
                      </Grow>
                    );
                  })}
                </ol>
              </div>
            </div>
          </Grow>
        ) : null}

        {at(step, 11) ? (
          <Grow>
            <p className="lt-chat__reply">
              {ranked.length} clips came out of <strong>{sample.episode.title}</strong>. Here they are, best first.
            </p>
          </Grow>
        ) : null}

        {at(step, 12) && top ? (
          <Grow>
            <div className="lt-result">
              <div className="lt-result__preview">
                {ranked.map((clip, i) => (
                  <div key={clip.id} className="lt-result__clip" data-on={i === active ? "" : undefined} aria-hidden={i === active ? undefined : true}>
                    <Footage poster={clip.poster} video={clip.video} alt={clip.alt} playing={runs && i === active} sizes="200px" />
                  </div>
                ))}
                <span className="lt-result__time">{formatTimecode(top.durationSec)}</span>
              </div>
              <ol className="lt-result__list" aria-label="Clips, best first">
                {ranked.map((clip, i) => (
                  <li key={clip.id} style={{ "--i": i } as CSSProperties}>
                    <button
                      type="button"
                      className="lt-result__row"
                      aria-pressed={i === active}
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") setActive(i);
                      }}
                      onFocus={() => setActive(i)}
                      onClick={() => setActive(i)}
                    >
                      <Score value={clip.score} />
                      <span className="lt-result__title">{clip.title}</span>
                      <span className="lt-result__dur">{formatTimecode(clip.durationSec)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          </Grow>
        ) : null}
      </div>

      <div className="lt-chat__composer" aria-hidden="true">
        <span className="lt-chat__input" data-typing={typed > 0 ? "" : undefined}>
          {typed > 0 ? (
            <>
              {prompt.slice(0, typed)}
              <span className="lt-caret" />
            </>
          ) : (
            "Ask anything"
          )}
        </span>
        <span className="lt-chat__send" data-ready={typed > 0 ? "" : undefined}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
          </svg>
        </span>
      </div>
    </div>
  );
}

function NarriflowMark() {
  return (
    <svg viewBox="5 5 22 22" aria-hidden="true">
      <rect x="6" y="12" width="4.5" height="8" rx="2.25" fill="currentColor" />
      <rect x="13.75" y="6" width="4.5" height="20" rx="2.25" fill="var(--lp-accent)" />
      <rect x="21.5" y="10" width="4.5" height="12" rx="2.25" fill="currentColor" />
    </svg>
  );
}

/* ---------- Autopilot ---------- */

const AUTOPILOT_STATUS = ["Checking the feed", "New episode", "Importing", "Finding clips", "Applying your Recipe", "Ready to review"] as const;

export function AutopilotDemo({ sample, clips }: { sample: Sample; clips: readonly HeroClip[] }) {
  const LAST = AUTOPILOT_STATUS.length - 1;
  const [step, setStep] = useState(LAST);
  const runs = useFootageRuns();
  // The new episode's clips, and the last episode's, which hold the tiles until the new ones are ready.
  const made = [1, 4, 3].flatMap((index) => clips[index] ?? []);
  const previous = [0, 2, 4].flatMap((index) => clips[index] ?? []);

  const demo = useDemo({
    amount: 0.3,
    loop: true,
    loopDelay: 400,
    reset: () => setStep(0),
    script: async (ctx) => {
      const beats = [1100, 900, 1100, 1200, 1100];
      for (let s = 1; s <= LAST; s++) {
        await ctx.wait(beats[s - 1] ?? 1000);
        setStep(s);
      }
      await ctx.wait(9000);
    },
  });

  // Every part keeps its place from the first frame: the tiles show the last episode's clips until the new
  // episode's are ready, then those fade up over them.
  const ready = step >= LAST;
  return (
    <div className="lt-auto" {...demo.rootProps}>
      <div className="lt-auto__rule">
        <span className="lt-auto__icon" aria-hidden="true">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3.5a9.5 9.5 0 0 1 9.5 9.5M3 7.5a5.5 5.5 0 0 1 5.5 5.5" />
            <circle cx="3.6" cy="12.4" r="1.1" />
          </svg>
        </span>
        <span className="lt-auto__rule-text">
          <span className="lt-auto__name">
            {AUTOPILOT.rule}
            <span className="lt-auto__active">
              <span aria-hidden="true" />
              Active
            </span>
          </span>
          <span className="lt-auto__feed">{AUTOPILOT.feed}</span>
        </span>
        <span className="lt-auto__chips">
          <span className="lt-chip">{AUTOPILOT.interval}</span>
          <span className="lt-chip">Recipe: {AUTOPILOT.recipe}</span>
        </span>
      </div>

      <div className="lt-ep" data-new="" data-in={step >= 1 ? "" : undefined}>
        <span className="lt-ep__thumb">
          <Image src={SOURCE.poster} alt="" fill sizes="96px" />
        </span>
        <span className="lt-ep__text">
          <span className="lt-ep__title">{step >= 1 ? NEXT_EPISODE : AUTOPILOT.feed}</span>
          <span className="lt-ep__meta">{step >= 1 ? "New in the feed" : "No new episodes yet"}</span>
        </span>
        <span className="lt-status" data-ready={ready ? "" : undefined} aria-live="polite">
          {!ready ? <span className="lt-spin lp-loop" aria-hidden="true" /> : null}
          {AUTOPILOT_STATUS[step]}
        </span>
      </div>

      <div className="lt-ep__latest">
        <p className="lt-ep__from" aria-live="polite">
          Clips from <span>{ready ? NEXT_EPISODE : sample.episode.title}</span>
        </p>
        <ul className="lt-ep__clips" aria-label={`Clips from ${ready ? NEXT_EPISODE : sample.episode.title}`} data-ready={ready ? "" : undefined}>
          {made.map((clip, i) => {
            const before = previous[i];
            return (
              <li key={clip.id} className="lt-tile" style={{ "--i": i } as CSSProperties}>
                {before ? (
                  <span className="lt-tile__media lt-tile__media--before" aria-hidden={ready ? true : undefined}>
                    <Footage poster={before.poster} video={before.video} alt={before.alt} playing={runs && !ready} sizes="180px" />
                    <Score value={before.score} />
                    <span className="lt-tile__title">{before.title}</span>
                  </span>
                ) : null}
                <span className="lt-tile__media" aria-hidden={ready ? undefined : true}>
                  <Footage poster={clip.poster} video={clip.video} alt={clip.alt} playing={runs && ready} sizes="180px" />
                  <Score value={clip.score} />
                  <span className="lt-tile__title">{clip.title}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="lt-ep" data-old="">
        <span className="lt-ep__thumb">
          <Image src={SOURCE.poster} alt="" fill sizes="96px" />
        </span>
        <span className="lt-ep__text">
          <span className="lt-ep__title">{sample.episode.title}</span>
          <span className="lt-ep__meta">{clips.length} clips</span>
        </span>
        <span className="lt-status" data-ready="">
          Ready to review
        </span>
      </div>
    </div>
  );
}

/* ---------- API and webhooks ---------- */

/** Light syntax colour for the request and the JSON: strings, keys, flags. */
function highlight(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /("(?:[^"\\\n]|\\.)*")(\s*:)?|(\s-[A-Za-z]\b|^curl\b)|(\$[A-Z_]+)/gm;
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) out.push(code.slice(last, index));
    const [whole, str, colon, flag, env] = match;
    if (str) {
      out.push(
        <span key={index} className={colon ? "lt-k" : "lt-s"}>
          {str}
        </span>,
      );
      if (colon) out.push(colon);
    } else if (flag) {
      out.push(
        <span key={index} className="lt-f">
          {flag}
        </span>,
      );
    } else if (env) {
      out.push(
        <span key={index} className="lt-e">
          {env}
        </span>,
      );
    } else out.push(whole);
    last = index + whole.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

const API_TYPE_MS = 2100;

export function ApiDemo() {
  // 0 typing, 1 sending, 2 accepted, 3 waiting for the callback, 4 callback arrived.
  const LAST = 4;
  const [step, setStep] = useState(LAST);
  const [typed, setTyped] = useState(API_REQUEST.length);
  const [tab, setTab] = useState<"response" | "callback">("callback");
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const demo = useDemo({
    amount: 0.3,
    loop: true,
    loopDelay: 400,
    reset: () => {
      setStep(0);
      setTyped(0);
      setTab("response");
    },
    script: async (ctx) => {
      await ctx.wait(400);
      await ctx.frames(API_TYPE_MS, (p) => setTyped(Math.round(p * API_REQUEST.length)), (x) => x);
      await ctx.wait(300);
      setStep(1);
      await ctx.wait(700);
      setStep(2);
      await ctx.wait(2400);
      setStep(3);
      await ctx.wait(1600);
      setStep(4);
      setTab("callback");
      await ctx.wait(6500);
    },
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(API_REQUEST);
    } catch {
      return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  const typing = typed < API_REQUEST.length;
  const showing = step >= 4 ? tab : "response";
  return (
    <div className="lt-api" {...demo.rootProps}>
      <div className="lt-code">
        <div className="lt-code__head">
          <span className="lt-method">POST</span>
          <span className="lt-code__path">/api/v1/projects</span>
          <button type="button" className="lt-code__copy" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre className="lt-code__pre">
          <code>
            <span className="lp-sr">{API_REQUEST}</span>
            <span aria-hidden="true">
              {highlight(API_REQUEST.slice(0, typed))}
              {typing ? <span className="lt-caret" /> : null}
            </span>
          </code>
        </pre>
      </div>

      <div className="lt-code lt-code--out" data-in={step >= 1 ? "" : undefined}>
        <div className="lt-code__head" role="tablist" aria-label="What comes back">
          <button
            type="button"
            role="tab"
            className="lt-code__tab"
            aria-selected={showing === "response"}
            disabled={step < 2}
            onClick={() => setTab("response")}
          >
            {step >= 2 ? <span className="lt-code__ok">202</span> : <span className="lt-spin lp-loop" aria-hidden="true" />}
            {step >= 2 ? "Accepted" : "Sending"}
          </button>
          <button
            type="button"
            role="tab"
            className="lt-code__tab"
            aria-selected={showing === "callback"}
            disabled={step < 4}
            onClick={() => setTab("callback")}
            data-waiting={step === 3 ? "" : undefined}
          >
            {step === 3 ? <span className="lt-spin lp-loop" aria-hidden="true" /> : <span className="lt-code__ok">POST</span>}
            {step >= 4 ? "Callback" : step === 3 ? "Waiting for callback" : "Callback"}
          </button>
        </div>
        <pre className="lt-code__pre" role="tabpanel" key={step >= 2 ? showing : "none"} data-in={step >= 2 ? "" : undefined}>
          <code>{step >= 2 ? highlight(showing === "callback" ? API_CALLBACK : API_ACCEPTED) : null}</code>
        </pre>
      </div>
    </div>
  );
}
