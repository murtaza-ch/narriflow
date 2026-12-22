"use client";

import Link from "next/link";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { easeOut } from "../demo";
import { signUpHref } from "../routes";
import type { CaptionCue, ExportFacts, SampleCut } from "../types";
import { Icon, type IconName } from "./icons";
import {
  exportLine,
  formatCaptionTime,
  formatSeconds,
  MUSIC_LEN_MS,
  MUSIC_STEP_MS,
  type StudioPreset,
  TITLE_END_MS,
  TITLE_START_MS,
  TOOLS,
  type ToolId,
} from "./model";

/** A scripted edit drawn in a field without focusing it: a selection, or a caret where start === end. */
export type FakeSelection = { start: number; end: number };

/**
 * A text field the script can "type" into: a transparent textarea over a mirror of its
 * text. The mirror is what you see (word spans the cursor can aim at, plus a drawn
 * selection or caret while the script edits); the textarea takes real typing, caret and
 * selection. Both share font, padding and wrapping, so the field grows with its text.
 */
export function MirrorField({
  value,
  label,
  fake,
  maxLength,
  studio,
  className,
  onChange,
  onPointerDown,
  tabIndex,
  onArrow,
}: {
  value: string;
  label: string;
  fake: FakeSelection | null;
  maxLength: number;
  studio: string;
  className?: string;
  onChange(value: string): void;
  onPointerDown?(): void;
  tabIndex?: number;
  /** Up/Down on a one-line field: move to the neighbouring field (roving focus in a list). */
  onArrow?(direction: -1 | 1): void;
}) {
  let mirror: ReactNode;
  if (fake) {
    const before = value.slice(0, fake.start);
    const picked = value.slice(fake.start, fake.end);
    const after = value.slice(fake.end);
    mirror = (
      <>
        {before}
        {picked ? <mark className="lp-st-field__sel">{picked}</mark> : <span className="lp-st-field__caret lp-loop" />}
        {after}
      </>
    );
  } else {
    let word = 0;
    mirror = value.split(/(\s+)/).map((part, i) =>
      /^\s*$/.test(part) ? (
        part
      ) : (
        <span key={i} data-w={word++}>
          {part}
        </span>
      ),
    );
  }
  return (
    <div className={className ? `lp-st-field ${className}` : "lp-st-field"} data-studio={studio} data-fake={fake ? "" : undefined}>
      <div className="lp-st-field__mirror" aria-hidden="true">
        {mirror}
        {"​"}
      </div>
      <textarea
        className="lp-st-field__input"
        value={value}
        rows={1}
        maxLength={maxLength}
        spellCheck={false}
        aria-label={label}
        tabIndex={tabIndex}
        onPointerDown={onPointerDown}
        onChange={(event) => onChange(event.target.value.replace(/\n/g, " "))}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (onArrow && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            onArrow(event.key === "ArrowUp" ? -1 : 1);
          }
        }}
      />
    </div>
  );
}

/** Scrolls `el` so `top` shows, with a short eased glide (never moves the page). */
function glideScroll(el: HTMLElement, to: number, frame: { current: number }) {
  cancelAnimationFrame(frame.current);
  const from = el.scrollTop;
  const target = Math.max(0, Math.min(to, el.scrollHeight - el.clientHeight));
  if (Math.abs(target - from) < 1) return;
  const start = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / 360);
    el.scrollTop = from + (target - from) * easeOut(t);
    frame.current = t < 1 ? requestAnimationFrame(step) : 0;
  };
  frame.current = requestAnimationFrame(step);
}

/**
 * The transcript's Sentence view (`transcript/caption-rows.tsx`): one row per caption with
 * its times, the playing row lit, every row editable.
 */
export const CaptionRows = memo(function CaptionRows({
  cues,
  rows,
  active,
  fake,
  hidden,
  onEdit,
  onSeek,
}: {
  /** The list is out of view (the phone's Tools tab): skip following until it shows again. */
  hidden: boolean;
  /** The cues as derived on the server: row timing. */
  cues: readonly CaptionCue[];
  rows: readonly string[];
  active: number;
  fake: { row: number; sel: FakeSelection } | null;
  onEdit(row: number, text: string): void;
  onSeek(ms: number): void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const glide = useRef(0);
  // One Tab stop for the whole list (the focused row, else the playing one); Up/Down move between rows.
  const [focused, setFocused] = useState<number | null>(null);
  const stop = focused ?? Math.max(0, active);
  const move = (from: number, direction: -1 | 1) => {
    const next = Math.max(0, Math.min(cues.length - 1, from + direction));
    listRef.current?.children[next]?.querySelector("textarea")?.focus();
  };

  // Keep the playing row in view, unless the visitor is typing in the list.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[active] as HTMLElement | undefined;
    if (hidden || !list || !row || list.contains(document.activeElement)) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop + 8 || top + row.offsetHeight > list.scrollTop + list.clientHeight - 8) {
      glideScroll(list, top - list.clientHeight * 0.28, glide);
    }
  }, [active, hidden]);
  useEffect(() => () => cancelAnimationFrame(glide.current), []);

  return (
    <div className="lp-st-rows">
      <div className="lp-st-rows__head" aria-hidden="true">
        <span className="lp-st-rows__views">
          <span>Word</span>
          <span data-on="">Sentence</span>
          <span>Paragraph</span>
        </span>
        <span className="lp-st-rows__search">
          <Icon name="search" size={16} />
          Search
        </span>
      </div>
      <ol className="lp-st-rows__list" ref={listRef} aria-label="Captions, up and down arrows move between rows">
        {cues.map((cue, i) => (
          <li
            key={cue.startMs}
            className="lp-st-row"
            data-on={i === active ? "" : undefined}
            aria-current={i === active || undefined}
            onPointerDown={() => onSeek(cue.startMs)}
            onFocus={() => setFocused(i)}
          >
            <span className="lp-st-row__time lp-mono">
              {formatCaptionTime(cue.startMs)} – {formatCaptionTime(cue.endMs)}
            </span>
            <MirrorField
              value={rows[i] ?? cue.text}
              label={`Caption at ${formatCaptionTime(cue.startMs)}`}
              fake={fake?.row === i ? fake.sel : null}
              maxLength={120}
              studio={`row-${i}`}
              className="lp-st-row__text"
              onChange={(text) => onEdit(i, text)}
              tabIndex={i === stop ? 0 : -1}
              onArrow={(direction) => move(i, direction)}
            />
          </li>
        ))}
      </ol>
    </div>
  );
});

/** The rail on the window's right edge (`tool-sidebar.tsx`): the Studio's tools, in its order. */
export function ToolRail({ open, onOpen }: { open: ToolId | null; onOpen(tool: ToolId | null): void }) {
  return (
    <div className="lp-st-rail" role="toolbar" aria-label="Studio tools" aria-orientation="vertical">
      {TOOLS.map((tool) => (
        <button
          key={tool.id}
          type="button"
          className="lp-st-rail__tool"
          data-tool={tool.id}
          aria-pressed={open === tool.id}
          aria-label={tool.label}
          title={tool.label}
          onClick={() => onOpen(open === tool.id ? null : tool.id)}
        >
          <Icon name={tool.id} size={21} />
          <span className="lp-st-rail__label">{tool.railLabel}</span>
        </button>
      ))}
    </div>
  );
}

export type ToolPanelProps = {
  tool: ToolId;
  cut: SampleCut;
  presets: readonly StudioPreset[];
  presetId: string;
  title: string | null;
  titleFake: FakeSelection | null;
  musicStartMs: number;
  maxMusicStartMs: number;
  onClose(): void;
  onPreset(id: string): void;
  onAddTitle(): void;
  onTitle(text: string): void;
  onMusicStart(ms: number): void;
};

/** The open tool's panel, floating beside the rail as in the Studio. */
export function ToolPanel(props: ToolPanelProps) {
  const { tool } = props;
  const label = TOOLS.find((t) => t.id === tool)?.label ?? "";
  return (
    <section className="lp-st-panel" aria-label={label} data-panel={tool}>
      <div className="lp-st-panel__head">
        <h3>{label}</h3>
        <button type="button" className="lp-st-panel__close" aria-label="Close tool panel" onClick={props.onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <div className="lp-st-panel__body">{panelBody(props)}</div>
    </section>
  );
}

/** A Studio panel row: icon, name and a one-line note, optionally a value at the end. */
function PanelList({ rows }: { rows: readonly { icon?: IconName; name: string; note: string; value?: string }[] }) {
  return (
    <ul className="lp-st-list">
      {rows.map((row) => (
        <li key={row.name}>
          {row.icon ? (
            <span className="lp-st-list__icon">
              <Icon name={row.icon} size={18} />
            </span>
          ) : null}
          <span className="lp-st-list__name">{row.name}</span>
          <span className="lp-st-list__note">{row.note}</span>
          {row.value ? <span className="lp-st-list__value">{row.value}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** Presets in their catalog groups, in order: `[["Dynamic", […]], ["Motion", […]]]`. */
function groupPresets(presets: readonly StudioPreset[]): [string, StudioPreset[]][] {
  const groups = new Map<string, StudioPreset[]>();
  for (const preset of presets) groups.set(preset.group, [...(groups.get(preset.group) ?? []), preset]);
  return [...groups];
}

function panelBody(props: ToolPanelProps): ReactNode {
  switch (props.tool) {
    case "ai": {
      const fillers = props.cut.words.filter((word) => word.filler).length;
      const silences = props.cut.silences.length;
      return (
        <PanelList
          rows={[
            { icon: "smile", name: "Add emojis", note: "Emojis that match what is said" },
            {
              icon: "wave",
              name: "Speech cleanup",
              note:
                silences || fillers
                  ? [silences ? `${silences} ${silences === 1 ? "pause" : "pauses"}` : null, fillers ? `${fillers} filler ${fillers === 1 ? "word" : "words"}` : null]
                      .filter(Boolean)
                      .join(" and ") + " to review"
                  : "Nothing to clean up",
            },
            { icon: "scan", name: "Auto reframe", note: "Keep the speaker in frame", value: "On" },
            { icon: "shield", name: "Auto-censor", note: "No sensitive words found" },
          ]}
        />
      );
    }
    case "captions":
      return (
        <>
          <div className="lp-st-tabs" aria-hidden="true">
            <span data-on="">Presets</span>
            <span>Customize</span>
          </div>
          {groupPresets(props.presets).map(([group, presets]) => (
            <div key={group} className="lp-st-presetgroup">
              <p className="lp-st-panel__label">{group}</p>
              <div className="lp-st-presets">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="lp-st-preset"
                    data-preset={preset.id}
                    aria-pressed={preset.id === props.presetId}
                    onClick={() => props.onPreset(preset.id)}
                  >
                    <span className="lp-st-preset__thumb">
                      <img src={preset.poster} alt="" loading="lazy" decoding="async" width={108} height={192} />
                    </span>
                    <span className="lp-st-preset__name">{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </>
      );
    case "brand":
      return <p className="lp-st-panel__note">Apply a saved look from your Brand kit: the caption style, the title and the brand colours, in one step.</p>;
    case "broll":
      return (
        <PanelList
          rows={[
            { icon: "broll", name: "Suggested searches", note: "From what is said" },
            { icon: "search", name: "Stock library", note: "Search stock B-roll" },
          ]}
        />
      );
    case "motion":
      return (
        <PanelList
          rows={[
            { icon: "motion", name: "Transitions", note: "At every cut and layout change" },
            { icon: "scan", name: "Animations", note: "Zoom and fade on the timeline" },
            { icon: "scan", name: "Auto zoom", note: "Punch in on the key lines", value: "On" },
          ]}
        />
      );
    case "graphics":
      return <p className="lp-st-panel__note">Search motion graphic templates: callouts, lower thirds and counters. Drop one on the timeline and type your words.</p>;
    case "layout":
      return (
        <PanelList
          rows={[
            { name: "Auto", note: "Follows whoever is speaking", value: "On" },
            { name: "Center, Fit, Split, Screen", note: "Pick one for the scene at the playhead" },
          ]}
        />
      );
    case "scenes":
      return (
        <PanelList
          rows={[
            { icon: "scenes", name: "Brand scenes", note: "Your intro and outro" },
            { icon: "text", name: "Quick scene", note: "A text or colour card" },
          ]}
        />
      );
    case "text":
      return (
        <>
          <button type="button" className="lp-st-add" data-studio="add-title" onClick={props.onAddTitle}>
            <Icon name="heading" size={18} />
            {props.title !== null ? "Edit the title" : "Add a title"}
          </button>
          {props.title !== null ? (
            <div className="lp-st-textset">
              <p className="lp-st-panel__label">Text</p>
              <MirrorField
                value={props.title}
                label="Title text"
                fake={props.titleFake}
                maxLength={80}
                studio="title-field"
                className="lp-st-textset__field"
                onChange={props.onTitle}
              />
              <p className="lp-st-panel__meta lp-mono">
                {(TITLE_START_MS / 1000).toFixed(1)} s to {(TITLE_END_MS / 1000).toFixed(1)} s
              </p>
            </div>
          ) : (
            <p className="lp-st-panel__note">The title starts with the clip&apos;s own title and shows for its first five seconds.</p>
          )}
        </>
      );
    case "music": {
      const start = props.musicStartMs;
      return (
        <>
          <div className="lp-st-track">
            <span className="lp-st-track__icon">
              <Icon name="music" size={16} />
            </span>
            <span className="lp-st-track__text">
              <span className="lp-st-list__name">Music</span>
              <span className="lp-st-panel__meta lp-mono">
                {formatSeconds(start)} – {formatSeconds(start + MUSIC_LEN_MS)}
              </span>
            </span>
          </div>
          <p className="lp-st-panel__label">Start</p>
          <div className="lp-st-nudge">
            <button
              type="button"
              className="lp-st-nudge__btn"
              aria-label="Earlier, move the music half a second earlier"
              disabled={start <= 0}
              onClick={() => props.onMusicStart(Math.max(0, start - MUSIC_STEP_MS))}
            >
              <Icon name="left" size={15} />
              Earlier
            </button>
            <span className="lp-st-nudge__value lp-mono" aria-live="polite">
              {formatSeconds(start)}
            </span>
            <button
              type="button"
              className="lp-st-nudge__btn"
              aria-label="Later, move the music half a second later"
              disabled={start >= props.maxMusicStartMs}
              onClick={() => props.onMusicStart(Math.min(props.maxMusicStartMs, start + MUSIC_STEP_MS))}
            >
              Later
              <Icon name="right" size={15} />
            </button>
          </div>
          <p className="lp-st-panel__note">Drag the block on the Music lane to move it. It snaps to the title&apos;s end.</p>
        </>
      );
    }
  }
}

/** The export menu's finished state: resolution per plan, from the catalog. */
export function ExportPanel({
  facts,
  resolution,
  onResolution,
  onClose,
}: {
  facts: ExportFacts;
  resolution: "free" | "paid";
  onResolution(value: "free" | "paid"): void;
  onClose(): void;
}) {
  const options = [
    { id: "free" as const, plan: facts.free, note: `${facts.free.watermark ? "With watermark" : "No watermark"} · ${facts.free.planName}` },
    { id: "paid" as const, plan: facts.paid, note: `${facts.paid.watermark ? "With watermark" : "No watermark"} · ${facts.paid.planName} and up` },
  ];
  return (
    <section className="lp-st-export" aria-label="Export" data-studio="export-panel">
      <div className="lp-st-panel__head">
        <h3>Export</h3>
        <button type="button" className="lp-st-panel__close" aria-label="Close export" onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <p className="lp-st-panel__label">Export resolution</p>
      <div className="lp-st-export__options">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={resolution === option.id}
            className="lp-st-export__option"
            onClick={() => onResolution(option.id)}
          >
            <span className="lp-st-export__res">{option.plan.resolution}</span>
            <span className="lp-st-export__note">{option.note}</span>
          </button>
        ))}
      </div>
      <p className="lp-st-export__line">{exportLine(facts)}</p>
      <Link href={signUpHref()} className="lp-btn lp-btn--primary lp-st-export__cta">
        Start free
      </Link>
    </section>
  );
}
