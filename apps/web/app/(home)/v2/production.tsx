"use client";

import { ArrowUpRight, Check, ChevronDown, Copy, Braces, MessageSquareText, Pause, Play, Rss } from "lucide-react";
import { useRef, useState } from "react";
import { ProductCaptionLazy } from "../_landing/caption/lazy";
import { useReducedMotion } from "../_landing/demo/hooks";
import { MediaWell } from "../_landing/demo/media-well";
import { speakWords } from "../_landing/hero/hero-data";
import { GALLERY_CLIP_SECONDS } from "../_landing/sections/gallery-tiles";
import { ROUTES } from "../_landing/routes";
import { API_ACCEPTED, API_CALLBACK, API_REQUEST, AUTOPILOT, EARLIER_CLIPS } from "../_landing/sections/tools-data";
import type { PlanTags } from "../_landing/types";

import { CaptionGuard } from "../_landing/studio/caption-guard";
import { usePreviewClock, useAutoplayAvailable } from "./playback";

import { Wave } from "./wave";
import page from "./page.module.css";
import styles from "./production.module.css";

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState("Copy");
  const fallback = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <button
        className={styles.copy}
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("Copied");
            window.setTimeout(() => setState("Copy"), 1800);
          } catch {
            setState("Select text");
            fallback.current?.removeAttribute("hidden");
            fallback.current?.select();
          }
        }}
      >
        {state === "Copied" ? <Check size={15} /> : <Copy size={15} />}
        {state}
      </button>
      <textarea hidden readOnly aria-label="Text to copy" ref={fallback} value={text} />
    </>
  );
}

const languages = [
  ["English", "This changed everything for me"],
  ["Español", "Esto me lo cambió todo"],
  ["Français", "Tout a changé pour moi"],
  ["Deutsch", "Das hat alles verändert"],
  ["Português", "Isso mudou tudo para mim"],
  ["हिन्दी", "इसने सब कुछ बदल दिया"],
  ["اردو", "اس نے سب کچھ بدل دیا"],
  ["日本語", "これで すべてが 変わった"],
] as const;
const posts = [
  [
    "LinkedIn",
    "Forty listeners. Half of them were family. Just as we were about to quit our podcast, a teacher in Ohio emailed us. She’d played our show to her whole class. Who was your first real listener?",
  ],
  [
    "X thread",
    "1/2 We recorded our first episode on a phone. By the end of year one we had forty listeners and were ready to quit.\n\n2/2 Then one of those forty wrote in. She’d played our episode to her students. Her email bought the show another year.",
  ],
  [
    "Show notes",
    "04:12   Nobody warned us about year one\n11:38   Recording a pilot on a phone\n17:01   The email that kept us going\n29:47   Post before you feel ready\n41:09   The week we almost stopped",
  ],
  [
    "Blog post",
    "One email bought us another year\n\nOur show had forty listeners. The night we almost quit, a teacher in Ohio wrote in. She’d played our latest episode to her students.\n\nWe went back into the studio that week with a whole classroom in mind.",
  ],
] as const;
const looks = [
  ["After hours", "editorial", "#fae2c7"],
  ["Daybreak", "headline", "#77dea6"],
  ["On the record", "boom", "#ff9cac"],
] as const;
export function Outputs({ tags }: { tags: PlanTags }) {
  const [language, setLanguage] = useState(1);
  const [post, setPost] = useState(0);
  const [brand, setBrand] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const available = useAutoplayAvailable();
  const [voice, line] = languages[language]!;
  const [title, body] = posts[post]!;
  const [look, preset] = looks[brand]!;
  return (
    <section id="outputs" className={page.section} aria-labelledby="outputs-title">
      <div className={styles.heading}>
        <h2 id="outputs-title">Beyond the clip</h2>
        <p>Transcribe in 100+ languages. Add a timed voice-over or turn the transcript into a post.</p>
      </div>
      <div className={styles.outputs}>
        <div className={styles.translate}>
          <fieldset className={styles.languages} aria-label="Preview translated captions">
            {languages.map(([name], i) => (
              <button type="button" key={name} onClick={() => setLanguage(i)} aria-pressed={i === language}>
                {name}
              </button>
            ))}
          </fieldset>
          <a href="#pricing">
            Dubbing from {tags.dubbing.name} <ArrowUpRight size={16} />
          </a>
        </div>
        <div className={styles.example}>
          <MediaWell
            className={styles.person}
            ratio="9 / 16"
            src="/landing/v6/terracotta-story.webp"
            alt="A storyteller speaking to camera"
            video="/landing/v6/terracotta-story.mp4"
            playing={!paused && available}
          >
            <CaptionGuard key={voice + preset} resetKey={voice + preset} fallback={line}>
              <ProductCaptionLazy
                presetId={preset}
                playing={!paused && available && !reduced}
                time={paused || reduced || !available ? 3000 : undefined}
                words={speakWords(line, 4400, 0, 320, 4400)}
                loopMs={4400}
                anchorYPct={69}
                boost={1.65}
              />
            </CaptionGuard>
            <div className={styles.sound}>
              <div>
                <span>{voice}</span> Silent preview
              </div>
              <Wave bars={74} seed={voice} />
            </div>
            {!reduced && (
              <button
                className={styles.play}
                type="button"
                aria-label={paused ? "Play sample video" : "Pause sample video"}
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
              </button>
            )}
          </MediaWell>
          <fieldset className={styles.kits} aria-label="Brand templates">
            {looks.map(([name, id, swatch], i) => (
              <button
                key={id}
                type="button"
                title={name}
                aria-label={"Apply " + name}
                aria-pressed={i === brand}
                style={{ background: swatch }}
                onClick={() => setBrand(i)}
              >
                {i === brand && <Check size={15} />}
              </button>
            ))}
            <span aria-live="polite">{look}</span>
          </fieldset>
        </div>
        <div className={styles.writing}>
          <div className={styles.draft}>
            <label>
              {title}
              <ChevronDown size={16} />
              <select value={post} aria-label="Written post format" onChange={(e) => setPost(Number(e.target.value))}>
                {posts.map(([name], i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <blockquote key={title}>{body}</blockquote>
            <CopyButton key={title + "-copy"} text={body} />
          </div>
          <a href="#pricing">
            Written posts from {tags["content.repurposing"].name}
            <ArrowUpRight size={16} />
          </a>
        </div>
      </div>
      <p className={styles.brand}>
        Save your fonts and colours in a <a href="/docs/brand-kit">brand template</a> on {tags["brand.customTemplates"].name}.
      </p>
    </section>
  );
}

const routes = [
  {
    name: "Podcast Autopilot",
    icon: Rss,
    feature: "automation.autopilot",
    href: ROUTES.docsRecipes,
    link: "Explore recipes",
    text: "Check your feed for new episodes and queue the highlights for review.",
    clips: ["copper-mic", "headphones", "light-blazer"],
  },
  {
    name: "AI assistants",
    icon: MessageSquareText,
    feature: "integrations.mcp",
    href: ROUTES.docsAi,
    link: "Set up MCP",
    text: "Ask your assistant for your top clips and review them in the conversation.",
    clips: ["round-glasses", "pink-booth"],
  },
  {
    name: "API and webhooks",
    icon: Braces,
    feature: "integrations.api",
    href: ROUTES.docsApi,
    link: "API reference",
    text: "Send a video from your app and receive a callback when the clips are ready.",
    clips: ["desk-headphones", "yellow-hoodie", "tan-overshirt"],
  },
] as const;

function Deliveries({ route }: { route: number }) {
  const [selected, setSelected] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const clock = usePreviewClock(ref, GALLERY_CLIP_SECONDS * 1000, {
    loop: true,
    selected: selected !== null,
    autoplay: selected !== null,
  });
  return (
    <div className={styles.delivery} ref={ref}>
      {routes[route]!.clips.map((file, i) => {
        const src = "/landing/v6/gallery/" + file;
        const playing = selected === i;
        const score = route === 1 ? EARLIER_CLIPS[i]?.score : undefined;
        return (
          <button
            type="button"
            key={file}
            aria-pressed={playing}
            aria-label={(playing ? "Pause" : "Play") + " sample clip " + (i + 1)}
            onClick={() => {
              clock.seek(0);
              setSelected(playing ? null : i);
            }}
          >
            <MediaWell
              ratio="9 / 16"
              src={src + ".webp"}
              video={playing ? src + ".mp4" : undefined}
              time={playing ? clock : undefined}
              alt=""
              sizes="220px"
              className={styles.result}
            >
              {score && <b>Score {score}</b>}
              <span>{playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</span>
            </MediaWell>
          </button>
        );
      })}
    </div>
  );
}

export function Automation({ tags }: { tags: PlanTags }) {
  const [route, setRoute] = useState(0);
  const [request, setRequest] = useState(0);
  const mode = routes[route]!;
  const code = [API_REQUEST, API_ACCEPTED, API_CALLBACK][request]!;
  return (
    <section className={page.section + " " + styles.automate} id="automation" aria-labelledby="automation-title">
      <h2 id="automation-title">Automate the next one</h2>
      <div className={styles.pipeline}>
        <div className={styles.inputs}>
          {routes.map(({ name, icon: Icon }, i) => (
            <button
              type="button"
              key={name}
              onClick={() => setRoute(i)}
              aria-pressed={i === route}
              aria-controls="delivery-examples"
            >
              <Icon size={24} strokeWidth={1.65} />
              {name}
            </button>
          ))}
        </div>
        <div className={styles.routing} aria-hidden="true">
          <svg viewBox="0 0 300 240" aria-hidden="true" preserveAspectRatio="none">
            {["M0 40H28 C98 40 55 120 140 120", "M0 120H140", "M0 200H28 C98 200 55 120 140 120", "M156 120H300"].map(
              (d, i) => (
                <g key={d} data-lit={i === route || i === 3}>
                  <path d={d} />
                  <path pathLength="100" d={d} />
                </g>
              ),
            )}
          </svg>
          <span className={styles.mark}>
            <i />
            <i />
            <i />
          </span>
        </div>
        <div id="delivery-examples" className={styles.examples}>
          <Deliveries route={route} key={route} />
        </div>
        <div className={styles.detail}>
          <p>
            {mode.text} Available on {tags[mode.feature].name}.
          </p>
          <a href={mode.href}>
            {mode.link} <ArrowUpRight size={16} />
          </a>
        </div>
        <div className={styles.context}>
          {route === 0 ? (
            <div className={styles.feed}>
              <Rss size={16} />
              {AUTOPILOT.feed}
              <span>{AUTOPILOT.interval}</span>
            </div>
          ) : route === 1 ? (
            <div className={styles.assistant}>
              <blockquote>Which clips should I post first?</blockquote>
              <div className={styles.docs}>
                {["Claude", "ChatGPT", "Codex", "Cursor"].map((name) => (
                  <a key={name} href={"/docs/ai/" + name.toLowerCase()}>
                    {name}
                  </a>
                ))}
              </div>
            </div>
          ) : (
            <div className={styles.code}>
              <label>
                {["POST /projects", "202 Accepted", "Webhook"][request]}
                <ChevronDown size={15} />
                <select value={request} aria-label="API example" onChange={(e) => setRequest(Number(e.target.value))}>
                  {["POST /projects", "202 Accepted", "Webhook"].map((name, i) => (
                    <option key={name} value={i}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <CopyButton key={request} text={code} />
              <pre>
                <code>{code}</code>
              </pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
