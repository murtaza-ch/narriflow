"use client";

import { ArrowUpRight, Film, AudioLines, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useRef, useState } from "react";
import { Wave } from "./wave";
import styles from "./suite.module.css";

const shots = [
  ["live", "A singer on stage", "The first time"],
  ["set", "A camera operator filming on set", "I hit record"],
  ["run", "A runner on a city street", "I kept going."],
] as const;

export function EditingSuite({ children, timelinePlan }: { children: ReactNode; timelinePlan?: string }) {
  const [scrub, setScrub] = useState<number | null>(null);
  const position = scrub ?? 18;
  const [open, setOpen] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const active = Math.min(shots.length - 1, Math.floor((position * shots.length) / 100));

  return (
    <section className={styles.suite} id="editor" aria-labelledby="studio-title">
      <div className={styles.stage}>
        {shots.map(([file, alt], i) => (
          <img
            key={file}
            src={"/landing/v2/" + file + ".webp"}
            alt={alt}
            aria-hidden={active !== i}
            data-active={active === i}
            loading="lazy"
            width="1200"
            height="800"
          />
        ))}
        {scrub !== null && <span className={styles.subtitle}>{shots[active]![2]}</span>}
      </div>
      <div className={styles.body}>
        <div className={styles.copy}>
          <h2 id="studio-title">Inside Studio</h2>
          <p>
            Edit the transcript to cut fillers or bleep a word. Add AI B‑roll, music and sound effects. Keep titles, emojis and
            motion graphics inside the safe zone.
          </p>
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setOpen(true);
              modal.current?.showModal();
            }}
          >
            <SlidersHorizontal size={17} />
            Try the sample editor
          </button>
          <Link href="/docs/editor-timelines">
            Export to Premiere Pro or DaVinci Resolve{timelinePlan ? " on " + timelinePlan : ""} <ArrowUpRight size={16} />
          </Link>
        </div>
        <div className={styles.timeline}>
          <div className={styles.clock}>
            <span>Drag to preview</span>
            <output>
              00:0{(position * 0.09).toFixed(2)} <span>/ 00:09.00</span>
            </output>
          </div>
          <div className={styles.lanes}>
            <Film size={17} />
            <div className={styles.frames}>
              {shots.map(([file], i) => (
                <div key={file} data-active={i === active} style={{ backgroundImage: "url(/landing/v2/" + file + ".webp)" }} />
              ))}
            </div>
            <span>T</span>
            <div className={styles.lines}>
              {shots.map(([file, , line], i) => (
                <div key={file} data-active={i === active}>
                  {line}
                </div>
              ))}
            </div>
            <AudioLines size={17} />
            <div className={styles.audio}>
              <Wave seed="live" bars={230} />
            </div>
            <div className={styles.cursor}>
              <div style={{ left: position + "%" }} />
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                aria-label="Scrub Studio montage"
                aria-valuetext={(position * 0.09).toFixed(2) + " seconds, " + shots[active]![2]}
                value={position}
                onChange={(e) => setScrub(e.target.valueAsNumber)}
              />
            </div>
          </div>
        </div>
      </div>
      <dialog ref={modal} className={styles.modal} aria-label="Narriflow Studio sample" onClose={() => setOpen(false)}>
        <button className={styles.close} type="button" aria-label="Close Studio" onClick={() => modal.current?.close()}>
          <X size={19} />
        </button>
        {open && children}
      </dialog>
    </section>
  );
}
