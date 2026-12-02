"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ProductCaptionLazy } from "../caption/lazy";
import type { CaptionClock, CaptionWord } from "../caption/types";
import { type Demo, type DemoContext, DemoCursor, easeInOut, type MediaTime, cuesForStyle, useDemo, useDemoTime } from "../demo";
import { CaptionGuard } from "./caption-guard";
import type { CaptionCue, CaptionStyle, ExportFacts, Sample, SampleCues } from "../types";
import { StudioFootage } from "./footage";
import { Icon } from "./icons";
import {
  activeRowIndex,
  CHAPTER_LINES,
  CHAPTERS,
  type Chapter,
  chapterEdits,
  chapterSeekMs,
  type Edits,
  editedCues,
  findMisheard,
  formatSeconds,
  MUSIC_LEN_MS,
  MUSIC_MOVED_START_MS,
  REST_MS,
  type StudioPreset,
  TITLE_END_MS,
  TITLE_START_MS,
  type ToolId,
  TYPED_TITLE,
  ZOOMS,
} from "./model";
import { CaptionRows, ExportPanel, type FakeSelection, ToolPanel, ToolRail } from "./panels";
import { Timeline } from "./timeline";
import "./studio.css";

export type StudioFootageSource = { src: string; poster: string; alt: string; loopMs: number };

export type StudioProps = {
  sample: Sample;
  cues: SampleCues;
  /** The Classic presets: the transcript rows group words as `bold-pop` does. */
  classicStyles: readonly CaptionStyle[];
  /** "720p with watermark on Free · 1080p, no watermark on Creator and up", from the catalog. */
  exportFacts: ExportFacts;
  /** The modern presets the Captions panel offers, first one is the clip's look. */
  presets: readonly StudioPreset[];
  /** The clip's vertical footage. */
  footage: StudioFootageSource;
};

/** Planned length of each chapter's script, for the step chips' progress fill. */
const PLAN_MS = [5200, 5600, 9800, 9600] as const;
/** The Classic preset whose grouping the transcript rows follow (one row per caption). */
const ROW_STYLE = "bold-pop";

type Fake = { kind: "row"; row: number; sel: FakeSelection } | { kind: "title"; sel: FakeSelection } | null;

const narrowQuery = "(max-width: 699px)";
function subscribeNarrow(onChange: () => void) {
  const media = window.matchMedia(narrowQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
function useNarrow() {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(narrowQuery).matches,
    () => false,
  );
}

/**
 * Studio (spec 5.4, `#studio`): a working editor window modelled on the real Studio. One
 * demo clock drives the playhead, the preview caption, the lit caption row and word chip,
 * the title's visibility and the music's entrance. A four-chapter script edits it (play,
 * fix a word, add a title, move the music, then export); every edit persists, and the
 * visitor can take over at any point and keep editing.
 */
export function Studio({ sample, cues: sampleCues, classicStyles, exportFacts, presets, footage }: StudioProps) {
  const cut = sample.cuts[0];
  const rowStyle = classicStyles.find((style) => style.id === ROW_STYLE) ?? classicStyles[0]!;
  const basePreset = presets[0]?.id ?? "headline";
  const cues = useMemo(() => cuesForStyle(sampleCues[cut.id], rowStyle), [sampleCues, cut.id, rowStyle]);
  const misheard = useMemo(() => findMisheard(cues), [cues]);

  // Server HTML and reduced motion: the finished, edited clip.
  const [edits, setEdits] = useState<Edits>(() => chapterEdits(3, cues, basePreset));
  const [chapter, setChapter] = useState<Chapter>(3);
  const [panel, setPanel] = useState<ToolId | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [resolution, setResolution] = useState<"free" | "paid">("free");
  const [fake, setFake] = useState<Fake>(null);
  const [musicDragging, setMusicDragging] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [snap, setSnap] = useState(true);
  const [mobileTab, setMobileTab] = useState<"captions" | "tools">("captions");
  const [announce, setAnnounce] = useState("");
  const narrow = useNarrow();
  const pps = ZOOMS[zoom]!;

  const editsRef = useRef(edits);
  editsRef.current = edits;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const chapterClock = useRef({ startedAt: 0, plan: PLAN_MS[0] as number });

  const shown = useMemo(() => editedCues(cues, edits.rows), [cues, edits.rows]);

  const setRow = useCallback((row: number, text: string) => {
    setEdits((current) => {
      const rows = current.rows.slice();
      rows[row] = text;
      return { ...current, rows };
    });
  }, []);
  const setTitle = useCallback((title: string | null) => setEdits((current) => ({ ...current, title })), []);
  const setMusicStart = useCallback((musicStartMs: number) => setEdits((current) => ({ ...current, musicStartMs })), []);

  const startState = useCallback(() => {
    setEdits(chapterEdits(0, cues, basePreset));
    setChapter(0);
    setPanel(null);
    setExportOpen(false);
    setFake(null);
    setMusicDragging(false);
    setFlash(null);
    setMobileTab("captions");
  }, [cues, basePreset]);

  const script = useCallback(
    async (ctx: DemoContext) => {
      const begin = (next: Chapter) => {
        setChapter(next);
        chapterClock.current = { startedAt: ctx.elapsed(), plan: PLAN_MS[next] };
      };
      const typeInto = async (text: string, from: string, start: number, end: number, write: (value: string) => void, fakeFor: (sel: FakeSelection) => Fake, perChar: number) => {
        const before = from.slice(0, start);
        const after = from.slice(end);
        for (let i = 1; i <= text.length; i++) {
          write(before + text.slice(0, i) + after);
          setFake(fakeFor({ start: start + i, end: start + i }));
          await ctx.wait(perChar);
        }
      };

      // 1. Play: the playhead runs, captions advance, the playing row lights.
      begin(0);
      ctx.seek(0);
      ctx.play();
      await ctx.wait(PLAN_MS[0]);

      // 2. Fix a word: the misheard word in its caption row becomes the spoken one.
      begin(1);
      if (misheard) {
        const { row, word } = misheard;
        ctx.pause();
        setMobileTab("captions");
        await ctx.wait(240);
        await ctx.cursor.click(`[data-studio="row-${row}"] [data-w="${word}"]`, { ms: 620 });
        ctx.seek(cues[row]!.startMs);
        const text = editsRef.current.rows[row] ?? "";
        const words = text.split(" ");
        const start = words.slice(0, word).join(" ").length + (word > 0 ? 1 : 0);
        const end = start + (words[word]?.length ?? 0);
        setFake({ kind: "row", row, sel: { start, end } });
        await ctx.wait(520);
        const target = cues[row]!.words[word]!.text;
        await typeInto(target, text, start, end, (value) => setRow(row, value), (sel) => ({ kind: "row", row, sel }), 120);
        setFake(null);
        setFlash(`${row}:${word}`);
        setAnnounce(`Caption fixed: ${cues[row]!.text}`);
        await ctx.wait(700);
        ctx.play();
        await ctx.wait(2600);
      }

      // 3. Title: open Text, add the title, type over it; it shows while the playhead is in its block.
      begin(2);
      ctx.pause();
      setMobileTab("tools");
      await ctx.wait(200);
      await ctx.cursor.click('[data-tool="text"]', { ms: 700 });
      setPanel("text");
      await ctx.wait(520);
      await ctx.cursor.click('[data-studio="add-title"]', { ms: 520 });
      ctx.seek(TITLE_START_MS);
      setTitle(cut.title);
      setAnnounce(`Title added: ${cut.title}`);
      await ctx.wait(900);
      await ctx.cursor.click('[data-studio="title-field"]', { ms: 480 });
      setFake({ kind: "title", sel: { start: 0, end: cut.title.length } });
      await ctx.wait(420);
      await typeInto(TYPED_TITLE, cut.title, 0, cut.title.length, setTitle, (sel) => ({ kind: "title", sel }), 55);
      setFake(null);
      setAnnounce(`Title changed: ${TYPED_TITLE}`);
      await ctx.wait(600);
      ctx.cursor.hide();
      ctx.seek(2600);
      ctx.play();
      await ctx.wait(3400);

      // 4. Music: drag the block's start to the title's end, then play through the new entrance.
      begin(3);
      ctx.pause();
      await ctx.cursor.click('[data-tool="music"]', { ms: 620 });
      setPanel("music");
      await ctx.wait(480);
      const block = ctx.root.querySelector<HTMLElement>('[data-studio="music-block"]');
      if (block) {
        const anchor = { x: 0.05, y: 0.5 };
        await ctx.cursor.moveTo(block, { ms: 650, anchor });
        await ctx.wait(160);
        const box = block.getBoundingClientRect();
        const frame = ctx.root.getBoundingClientRect();
        const from = editsRef.current.musicStartMs;
        const dx = ((MUSIC_MOVED_START_MS - from) / 1000) * ZOOMS[zoomRef.current]!;
        const cursorNode = ctx.root.querySelector(".lp-cursor");
        cursorNode?.setAttribute("data-pressed", "");
        setMusicDragging(true);
        try {
          await Promise.all([
            ctx.cursor.moveTo(
              { x: box.left - frame.left + box.width * anchor.x + dx, y: box.top - frame.top + box.height * anchor.y },
              { ms: 1000 },
            ),
            ctx.frames(1000, (t) => setMusicStart(from + (MUSIC_MOVED_START_MS - from) * t), easeInOut),
          ]);
          await ctx.wait(380);
        } finally {
          cursorNode?.removeAttribute("data-pressed");
          setMusicDragging(false);
        }
        setAnnounce(`Music starts at ${formatSeconds(MUSIC_MOVED_START_MS)}`);
      }
      await ctx.wait(420);
      ctx.cursor.hide();
      ctx.seek(MUSIC_MOVED_START_MS - 1500);
      ctx.play();
      await ctx.wait(3000);

      // Export: the finished state, with the catalog's export quality per plan.
      await ctx.cursor.click('[data-studio="export"]', { ms: 700 });
      setPanel(null);
      setExportOpen(true);
      await ctx.wait(2800);
      ctx.cursor.hide();
    },
    [cues, misheard, cut.title, setRow, setTitle, setMusicStart],
  );

  const demo = useDemo({
    media: { durationMs: cut.durationMs, startMs: REST_MS },
    script,
    reset: startState,
  });

  // Clients that play the script start from the unedited clip; nothing has been seen yet
  // (the section is far below the fold), so this never shows as a jump.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    startState();
    demo.seek(0);
  }, [startState, demo.seek]);

  // Phones show less of the timeline: open it one zoom step out.
  useEffect(() => {
    if (narrow) setZoom(0);
  }, [narrow]);

  // Takeover keeps every edit; only the script's drawn caret and drag state go.
  useEffect(() => {
    if (demo.status !== "taken") return;
    setFake(null);
    setMusicDragging(false);
  }, [demo.status]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 1400);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const goToChapter = (next: Chapter) => {
    demo.takeOver();
    setEdits({ ...chapterEdits(next, cues, edits.presetId) });
    setChapter(next);
    setPanel(next === 2 ? "text" : next === 3 ? "music" : null);
    setMobileTab(next >= 2 ? "tools" : "captions");
    setExportOpen(false);
    setFake(null);
    demo.seek(chapterSeekMs(next, cues));
    demo.play();
    setAnnounce(`${CHAPTERS[next]}`);
  };

  const openTool = (tool: ToolId | null) => {
    setPanel(tool);
    if (tool) setExportOpen(false);
  };
  const addTitle = () => {
    if (editsRef.current.title === null) {
      setTitle(cut.title);
      setAnnounce(`Title added: ${cut.title}`);
    }
    demo.seek(TITLE_START_MS);
  };
  const selectTitle = () => {
    setPanel("text");
    setMobileTab("tools");
    demo.seek(TITLE_START_MS);
  };
  const selectMusic = () => {
    setPanel("music");
    setMobileTab("tools");
  };
  const togglePlay = () => (demo.playing ? demo.pause() : demo.play());
  const maxMusicStartMs = Math.max(0, cut.durationMs - MUSIC_LEN_MS);

  const done = demo.status === "done" || demo.reduced;
  const toolsId = "lp-studio-tools";
  const rowsId = "lp-studio-rows";

  return (
    <div className="lp-studio" {...demo.rootProps}>
      <div className="lp-studio__steps-row">
        <Steps demo={demo} chapter={chapter} done={done} clock={chapterClock} onPick={goToChapter} />
      </div>

      <div className="lp-studio__window" data-mtab={mobileTab}>
        <header className="lp-st-top">
          <div className="lp-st-top__clip">
            <span className="lp-st-top__name">{cut.title}</span>
          </div>
          <div className="lp-st-top__actions">
            <button
              type="button"
              className="lp-st-top__export"
              data-studio="export"
              aria-expanded={exportOpen}
              onClick={() => {
                setExportOpen((open) => !open);
                setPanel(null);
              }}
            >
              <Icon name="download" size={17} />
              Export
            </button>
          </div>
          {exportOpen ? (
            <ExportPanel facts={exportFacts} resolution={resolution} onResolution={setResolution} onClose={() => setExportOpen(false)} />
          ) : null}
        </header>

        <div className="lp-st-main" data-panel={panel ? "" : undefined}>
          <div className="lp-st-left" id={rowsId} {...(narrow ? { role: "tabpanel", "aria-labelledby": `${rowsId}-tab` } : {})}>
            <RowsWithTime
              time={demo.time}
              cues={cues}
              shown={shown}
              rows={edits.rows}
              fake={fake?.kind === "row" ? { row: fake.row, sel: fake.sel } : null}
              hidden={narrow && mobileTab !== "captions"}
              onEdit={setRow}
              onSeek={demo.seek}
            />
          </div>

          <div className="lp-st-canvas">
            <Preview
              time={demo.time}
              footage={footage}
              cues={shown}
              presetId={edits.presetId}
              title={edits.title}
              titleSelected={panel === "text"}
              playing={demo.playing}
              onLayout={() => openTool(panel === "layout" ? null : "layout")}
            />
          </div>

          <div className="lp-st-mtabs" role="tablist" aria-label="Editor side">
            {(
              [
                ["captions", "Transcript", rowsId],
                ["tools", "Tools", toolsId],
              ] as const
            ).map(([id, label, controls]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`${controls}-tab`}
                aria-selected={mobileTab === id}
                aria-controls={controls}
                tabIndex={mobileTab === id ? 0 : -1}
                className="lp-st-mtabs__tab"
                onClick={() => setMobileTab(id)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
                    event.preventDefault();
                    const next = mobileTab === "captions" ? "tools" : "captions";
                    setMobileTab(event.key === "Home" ? "captions" : event.key === "End" ? "tools" : next);
                    const sibling = event.currentTarget.parentElement?.querySelector<HTMLElement>(`[aria-controls="${next === "tools" ? toolsId : rowsId}"]`);
                    sibling?.focus();
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="lp-st-tools" id={toolsId} {...(narrow ? { role: "tabpanel", "aria-labelledby": `${toolsId}-tab` } : {})}>
            {panel ? (
              <ToolPanel
                key={panel}
                tool={panel}
                cut={cut}
                presets={presets}
                presetId={edits.presetId}
                title={edits.title}
                titleFake={fake?.kind === "title" ? fake.sel : null}
                musicStartMs={edits.musicStartMs}
                maxMusicStartMs={maxMusicStartMs}
                onClose={() => setPanel(null)}
                onPreset={(presetId) => setEdits((current) => ({ ...current, presetId }))}
                onAddTitle={addTitle}
                onTitle={setTitle}
                onMusicStart={setMusicStart}
              />
            ) : null}
            <ToolRail open={panel} onOpen={openTool} />
          </div>
        </div>

        <Timeline
          time={demo.time}
          durationMs={cut.durationMs}
          playing={demo.playing}
          cues={shown}
          flash={flash}
          title={edits.title}
          titleSelected={panel === "text"}
          musicStartMs={edits.musicStartMs}
          musicSelected={panel === "music"}
          musicDragging={musicDragging}
          pps={pps}
          snap={snap}
          stillSrc={footage.poster}
          onSeek={demo.seek}
          onTogglePlay={togglePlay}
          onZoom={(step) => setZoom((level) => Math.max(0, Math.min(ZOOMS.length - 1, level + step)))}
          onSnap={setSnap}
          onMusicStart={setMusicStart}
          onSelectTitle={selectTitle}
          onSelectMusic={selectMusic}
        />
      </div>

      <p className="lp-sr" aria-live="polite">
        {announce}
      </p>
      <DemoCursor {...demo.cursor} />
    </div>
  );
}

/**
 * The steps above the window: a soft row of tabs (one per chapter; the current one carries a progress line that fills
 * over the chapter's planned length while the script runs, click to jump), and under them one line that says what the
 * current chapter does. The four lines share one grid cell, so the row keeps the tallest line's height and the window
 * never jumps; the current one fades in over the last.
 */
function Steps({
  demo,
  chapter,
  done,
  clock,
  onPick,
}: {
  demo: Demo;
  chapter: Chapter;
  done: boolean;
  clock: React.RefObject<{ startedAt: number; plan: number }>;
  onPick(chapter: Chapter): void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const running = demo.status === "playing";
  useEffect(() => {
    if (!running) return;
    let frame = 0;
    const tick = () => {
      const fill = listRef.current?.querySelector<HTMLElement>(".lp-studio__step-fill");
      const { startedAt, plan } = clock.current;
      const t = Math.max(0, Math.min(1, (demo.elapsed() - startedAt) / plan));
      if (fill) fill.style.transform = `scaleX(${t.toFixed(4)})`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, demo, clock]);

  const scripted = demo.status === "playing" || demo.status === "paused";
  return (
    <>
      <ol className="lp-studio__steps" aria-label="Studio chapters" ref={listRef}>
        {CHAPTERS.map((name, i) => {
          const state = done || i < chapter ? "done" : i === chapter ? "current" : "next";
          return (
            <li key={name}>
              <button
                type="button"
                className="lp-studio__step"
                data-state={state}
                aria-current={i === chapter ? "step" : undefined}
                aria-label={`${i + 1}. ${name}`}
                onClick={() => onPick(i as Chapter)}
              >
                {name}
                {i === chapter && (scripted || done) ? (
                  <span className="lp-studio__step-bar" aria-hidden="true">
                    <span key={done ? "full" : "run"} className="lp-studio__step-fill" data-full={done ? "" : undefined} />
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="lp-studio__step-lines">
        {CHAPTER_LINES.map((line, i) => (
          <p key={CHAPTERS[i]} className="lp-studio__step-line" data-on={i === chapter ? "" : undefined} aria-hidden={i === chapter ? undefined : true}>
            {line}
          </p>
        ))}
      </div>
    </>
  );
}

/** Caption rows, lit by the clock (re-renders only when the playing row changes). */
function RowsWithTime({
  time,
  cues,
  shown,
  rows,
  fake,
  hidden,
  onEdit,
  onSeek,
}: {
  time: MediaTime;
  cues: readonly CaptionCue[];
  shown: readonly CaptionCue[];
  rows: readonly string[];
  fake: { row: number; sel: FakeSelection } | null;
  hidden: boolean;
  onEdit(row: number, text: string): void;
  onSeek(ms: number): void;
}) {
  const active = useDemoTime(time, (ms) => activeRowIndex(shown, ms));
  return <CaptionRows cues={cues} rows={rows} active={active} fake={fake} hidden={hidden} onEdit={onEdit} onSeek={onSeek} />;
}

/** The one persistent 9:16 preview: real footage, the clip's caption preset (the product's painter) and the title while its block plays. */
function Preview({
  time,
  footage,
  cues,
  presetId,
  title,
  titleSelected,
  playing,
  onLayout,
}: {
  time: MediaTime;
  footage: StudioFootageSource;
  cues: readonly CaptionCue[];
  presetId: string;
  title: string | null;
  titleSelected: boolean;
  playing: boolean;
  onLayout(): void;
}) {
  const inTitle = useDemoTime(time, (ms) => ms >= TITLE_START_MS && ms < TITLE_END_MS);
  const showTitle = title !== null && title.trim() !== "" && inTitle;
  const words = useMemo<CaptionWord[]>(() => cues.flatMap((cue) => cue.words.map((word) => ({ ...word }))), [cues]);
  const clock = useMemo<CaptionClock>(() => ({ get: () => time.now(), subscribe: (listener) => time.subscribe(listener) }), [time]);
  // The painter mounts after hydration (`ProductCaptionLazy` renders at once when its code is already loaded).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <div className="lp-st-preview">
      <div className="lp-st-preview__bar">
        <span className="lp-st-preview__chip" aria-hidden="true">
          <Icon name="phone" size={16} />
          9:16
          <Icon name="down" size={14} />
        </span>
        <button type="button" className="lp-st-preview__chip" onClick={onLayout}>
          <Icon name="scenes" size={16} />
          Layout
        </button>
      </div>
      <div className="lp-st-preview__stage">
        <div className="lp-st-preview__frame">
          <StudioFootage time={time} src={footage.src} poster={footage.poster} alt={footage.alt} loopMs={footage.loopMs} sizes="(max-width: 700px) 60vw, 360px" />
          <div className="lp-st-preview__caption" aria-hidden="true">
            {mounted ? (
              <CaptionGuard resetKey={presetId}>
                <ProductCaptionLazy presetId={presetId} words={words} time={clock} playing={playing} stillMs={REST_MS} />
              </CaptionGuard>
            ) : null}
          </div>
          <div className="lp-st-title" data-on={showTitle ? "" : undefined} data-selected={showTitle && titleSelected ? "" : undefined} aria-hidden={!showTitle}>
            <span className="lp-st-title__text">{title}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
