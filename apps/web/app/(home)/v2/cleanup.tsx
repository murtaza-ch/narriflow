"use client";

import { ArrowRight, AudioLines, Check, RotateCcw, Scissors } from "lucide-react";
import { useState } from "react";
import { CLEAN_TOTAL, CLEAN_WORDS, SILENCES } from "../_landing/hero/features/cleanup-data";
import { Wave } from "./wave";
import styles from "./cleanup.module.css";

// The transcript, pauses and miniature timeline all use the same source times.
const tokens = [
  ...CLEAN_WORDS.map((word) => ({ ...word, pause: false })),
  ...SILENCES.map((pause) => ({ ...pause, text: (pause.end - pause.start).toFixed(1) + "s", filler: false, pause: true })),
].sort((a, b) => a.start - b.start);
const groups = [
  { label: "Pauses", icon: AudioLines, ids: tokens.filter((t) => t.pause).map((t) => t.start) },
  { label: "Filler words", icon: Scissors, ids: tokens.filter((t) => t.filler).map((t) => t.start) },
];

export function Cleanup() {
  const [highlight, setHighlight] = useState<number | null>(null);
  const [removed, setRemoved] = useState(() => new Set(groups[1]!.ids));
  const length = tokens.reduce(
    (total, token) => (removed.has(token.start) ? total - (token.end - token.start) : total),
    CLEAN_TOTAL,
  );
  function toggle(ids: number[]) {
    const next = new Set(removed);
    const all = ids.every((id) => removed.has(id));
    for (const id of ids) {
      if (all) next.delete(id);
      else next.add(id);
    }
    setRemoved(next);
  }

  return (
    <section id="cleanup" aria-labelledby="cleanup-title" className={styles.cut}>
      <div>
        <h3 id="cleanup-title">
          Cut the <em>filler.</em>
        </h3>
        <p>Select any word or pause to cut it. Select it again to restore it.</p>
      </div>
      <div>
        <p className={styles.transcript}>
          {tokens.map(({ start, text, pause, filler }) => (
            <button
              type="button"
              key={start}
              aria-pressed={removed.has(start)}
              aria-label={"Cut " + (pause ? text + " pause" : text)}
              data-pause={pause}
              data-filler={filler}
              onPointerEnter={() => setHighlight(start)}
              onPointerLeave={() => setHighlight(null)}
              onFocus={() => setHighlight(start)}
              onBlur={() => setHighlight(null)}
              onClick={() => toggle([start])}
            >
              {pause && <AudioLines size={17} />}
              {text}
            </button>
          ))}
        </p>
        <div className={styles.time}>
          <div className={styles.track} aria-hidden="true">
            {tokens.map(({ start, end, pause }) => (
              <span
                key={start}
                data-pause={pause}
                data-lit={highlight === start}
                style={{ width: (removed.has(start) ? 0 : ((end - start) * 100) / CLEAN_TOTAL) + "%" }}
              >
                {!pause && <Wave bars={Math.max(2, Math.round((end - start) * 9))} seed={start} />}
              </span>
            ))}
          </div>
        </div>
        <div className={styles.transport}>
          <div className={styles.actions}>
            {groups.map(({ ids, label, icon: Icon }) => {
              const active = ids.every((id) => removed.has(id));
              return (
                <button type="button" key={label} aria-pressed={active} onClick={() => toggle(ids)}>
                  {active ? <Check size={16} /> : <Icon size={16} />}
                  {label}
                </button>
              );
            })}
            <button
              type="button"
              disabled={removed.size === 0}
              aria-label="Restore original transcript"
              onClick={() => setRemoved(new Set())}
            >
              <RotateCcw size={16} />
            </button>
          </div>

          <output aria-label="Edited clip duration">
            {CLEAN_TOTAL.toFixed(1)}s <ArrowRight size={13} /> <b>{length.toFixed(1)}s</b>
          </output>
        </div>
      </div>
    </section>
  );
}
