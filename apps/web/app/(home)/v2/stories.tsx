"use client";

import { Pause, Play } from "lucide-react";
import { useState } from "react";
import { SampleVideo } from "./sample-video";
import { Cleanup } from "./cleanup";
import { Workspace } from "./workspace";

import page from "./page.module.css";
import styles from "./stories.module.css";

const stories = [
  ["Podcasters", "podcast", "Turn a new episode into a week of clips. Follow each speaker or keep both hosts in the frame."],
  [
    "Educators",
    "class",
    "Turn a class or coaching session into short lessons. Pull out the demonstration, the explanation and the Q&A.",
  ],
  [
    "Marketers",
    "run",
    "Cut social posts from interviews, product demos and webinars. Apply one brand template across the campaign.",
  ],
  [
    "Agencies",
    "set",
    "Keep client templates in one workspace. Send a review link for comments and approval before publishing.",
  ],
] as const;

const examples = [
  { file: "orbit/interview-p", line: "Our first listener", preset: "headline" },
  { file: "teacher", line: "Start with a question", preset: "marker" },
  { file: "floral-story", line: "Behind the launch", preset: "editorial" },
  { file: "street-vlog", line: "On location", preset: "boom" },
] as const;

export function Stories({ review }: { review?: string }) {
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  return (
    <section className={styles.audiences} id="audiences" aria-labelledby="stories-title">
      <div className={styles.spread} data-playing={playing}>
        <div className={styles.backdrop}>
          <img
            className={styles.still}
            key={active}
            src={"/landing/v2/" + stories[active]![1] + ".webp"}
            alt=""
            width="900"
            height="600"
            loading="lazy"
          />
        </div>
        {playing && <SampleVideo className={styles.example} {...examples[active]!} />}
        <div className={styles.index}>
          <h2 id="stories-title">
            Narriflow for <span>{stories[active]![0].toLowerCase()}</span>
          </h2>
          <p id="story-description" aria-live="polite">
            {stories[active]![2]}
            {active === 3 && review ? " Review rooms start on " + review + "." : ""}
          </p>
          <button
            type="button"
            onClick={() => setPlaying(!playing)}
            aria-label={(playing ? "Stop" : "Play") + " example for " + stories[active]![0].toLowerCase()}
          >
            <span>{playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</span>
            {playing ? "Stop preview" : "Play example"}
          </button>
        </div>
      </div>
      <div className={styles.chooser}>
        {stories.map(([name, file], i) => (
          <button
            key={name}
            type="button"
            aria-pressed={active === i}
            aria-controls="story-description"
            onClick={() => {
              setPlaying(false);
              setActive(i);
            }}
          >
            <img src={"/landing/v2/" + file + ".webp"} alt="" width="80" height="54" loading="lazy" />
            {name}
          </button>
        ))}
      </div>
    </section>
  );
}

export function Workflow({ platforms, plan }: { platforms: { id: string; name: string }[]; plan: string | null }) {
  return (
    <section className={page.section + " " + styles.how} id="how">
      <div className={styles.heading}>
        <h2>
          One episode. <span>A week of posts.</span>
        </h2>
        <p>
          Upload up to three hours of video on Pro. Pick a scored moment on the waveform, frame the speaker and schedule the
          clip.
        </p>
      </div>
      <Workspace />
      <div className={styles.publish}>
        <div>
          {platforms.map(({ name, id }) => (
            <img
              key={id}
              src={"/images/social/" + id + (id === "tiktok" || id === "x" ? "-dark" : "") + ".svg"}
              alt={name}
              loading="lazy"
              width="22"
              height="22"
            />
          ))}
        </div>
        <p>
          Download the clips or schedule posts on {platforms.length} platforms{plan ? " with " + plan + " and above" : ""}.
        </p>
      </div>
      <Cleanup />
    </section>
  );
}
