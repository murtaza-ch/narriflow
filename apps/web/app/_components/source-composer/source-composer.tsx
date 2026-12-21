"use client";

import { type GenerationMode, type LinkProviderId, MAX_UPLOAD_SIZE_LABEL, uploadMimeTypeByExtension, uploadMimeTypes } from "@narriflow/validators";
import { ArrowRight, Link2, Upload } from "lucide-react";
import Link from "next/link";
import { type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type ComposerTone, followPointer, ModeCards } from "./mode-cards";
import { checkSourceFile, checkSourceLink, type LinkProblem } from "./source-checks";
import styles from "./source-composer.module.css";

export type { ComposerTone };

type Tab = "link" | "file";

const FILE_ACCEPT = [...uploadMimeTypes, ...Object.keys(uploadMimeTypeByExtension)].join(",");

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

function hasFiles(event: DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

export interface SourceComposerProps {
  tone: ComposerTone;
  mode: GenerationMode;
  onModeChange: (mode: GenerationMode) => void;
  onLink: (link: { url: string; provider: LinkProviderId }) => void;
  onFile: (file: File) => void;
  /** The link, when the page keeps it (the landing page shares it between its fields). */
  url?: string;
  onUrlChange?: (url: string) => void;
  /** Everything waits, and the button says why. */
  busy?: string | null;
  /** A refusal for a link this Workspace can't import now, such as YouTube while its importer is offline. */
  refuseLink?: (provider: LinkProviderId) => string | null;
  /** A note above the field, such as a file that has to be chosen again. */
  notice?: ReactNode;
  /** A row under the field, such as the cloud pickers. */
  below?: ReactNode;
  /** Paste a link or a file anywhere on the page outside another field. */
  capturePaste?: boolean;
  startWith?: Tab;
}

/**
 * The one way in: what to make (AI clips or captions only), then a link or a file. Every page that starts an import
 * uses it, in its own colors; the page decides where the chosen source goes.
 */
export function SourceComposer({
  tone,
  mode,
  onModeChange,
  onLink,
  onFile,
  url: sharedUrl,
  onUrlChange,
  busy = null,
  refuseLink,
  notice,
  below,
  capturePaste = true,
  startWith = "link",
}: SourceComposerProps) {
  const [tab, setTab] = useState<Tab>(startWith);
  const [ownUrl, setOwnUrl] = useState("");
  const url = sharedUrl ?? ownUrl;
  const setUrl = onUrlChange ?? setOwnUrl;
  const [problem, setProblem] = useState<LinkProblem | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const linkId = useId();
  const problemId = useId();
  const disabled = busy !== null;

  // Callbacks read through a ref, so the page-wide paste listener is added once.
  const live = useRef({ disabled, takeFile, setUrl });
  live.current = { disabled, takeFile, setUrl };

  function takeFile(file: File) {
    const refusal = checkSourceFile(file);
    setTab("file");
    if (refusal) {
      setProblem({ message: refusal });
      return;
    }
    setProblem(null);
    onFile(file);
  }

  function takeLink(value: string) {
    const check = checkSourceLink(value);
    if (!check.ok) {
      setProblem(check.problem);
      inputRef.current?.focus();
      return;
    }
    const refusal = refuseLink?.(check.provider) ?? null;
    if (refusal) {
      setProblem({ message: refusal });
      return;
    }
    setProblem(null);
    onLink({ url: check.url, provider: check.provider });
  }

  useEffect(() => {
    if (!capturePaste) return;
    function onPaste(event: ClipboardEvent) {
      if (live.current.disabled || isEditable(event.target)) return;
      const file = event.clipboardData?.files?.[0];
      const text = event.clipboardData?.getData("text")?.trim();
      if (file) {
        event.preventDefault();
        live.current.takeFile(file);
      } else if (text && !/\s/.test(text) && text.includes(".")) {
        event.preventDefault();
        setTab("link");
        live.current.setUrl(text);
        setProblem(null);
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [capturePaste]);

  function switchTo(next: Tab) {
    setTab(next);
    setProblem(null);
    if (next === "link") requestAnimationFrame(() => inputRef.current?.focus());
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    if (tab === "file") fileRef.current?.click();
    else takeLink(url);
  }

  function onRailKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const next = tab === "link" ? "file" : "link";
    switchTo(next);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  }

  const dragProps = {
    onDragEnter(event: DragEvent<HTMLFormElement>) {
      if (!hasFiles(event) || disabled) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver(event: DragEvent<HTMLFormElement>) {
      if (hasFiles(event)) event.preventDefault();
    },
    onDragLeave(event: DragEvent<HTMLFormElement>) {
      if (!hasFiles(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop(event: DragEvent<HTMLFormElement>) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const file = event.dataTransfer.files?.[0];
      if (file && !disabled) takeFile(file);
    },
  };

  const action = mode === "clip" ? "Get clips" : "Add captions";

  return (
    // A page that accepts drops anywhere leaves the ones on this composer to it (`data-source-composer`).
    <div className={styles.root} data-tone={tone} data-source-composer="">
      <ModeCards value={mode} onChange={onModeChange} tone={tone} disabled={disabled} />
      {notice ? <div className={styles.notice}>{notice}</div> : null}
      <form
        className={styles.box}
        data-tab={dragging ? "file" : tab}
        data-dragging={dragging || undefined}
        data-invalid={problem ? "" : undefined}
        aria-busy={disabled || undefined}
        onSubmit={submit}
        onPointerMove={followPointer}
        {...dragProps}
      >
        <fieldset className={styles.rail} disabled={disabled}>
          <legend className={styles.sr}>Source</legend>
          <span className={styles.railThumb} aria-hidden="true" />
          <button
            type="button"
            data-tab="link"
            aria-pressed={tab === "link"}
            aria-label="Paste a link"
            onClick={() => switchTo("link")}
            onKeyDown={onRailKey}
          >
            <Link2 size={16} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            data-tab="file"
            aria-pressed={tab === "file"}
            aria-label="Upload a file"
            onClick={() => switchTo("file")}
            onKeyDown={onRailKey}
          >
            <Upload size={16} strokeWidth={1.9} />
          </button>
        </fieldset>

        <div className={styles.panes}>
          <div className={styles.pane} data-pane="link" inert={tab !== "link" || dragging || undefined}>
            <label htmlFor={linkId} className={styles.sr}>
              Video link
            </label>
            <input
              ref={inputRef}
              id={linkId}
              className={styles.url}
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste a YouTube or Dropbox link"
              value={url}
              disabled={disabled}
              aria-invalid={problem && tab === "link" ? true : undefined}
              aria-describedby={problem ? problemId : undefined}
              onChange={(event) => {
                setUrl(event.target.value);
                if (problem) setProblem(null);
              }}
            />
          </div>
          <button
            type="button"
            className={styles.pane}
            data-pane="file"
            inert={(tab !== "file" && !dragging) || undefined}
            disabled={disabled}
            onClick={() => fileRef.current?.click()}
          >
            <span className={styles.dropText}>
              {dragging ? (
                "Drop to upload"
              ) : (
                <>
                  Drop a video or audio file, or <u>browse</u>
                </>
              )}
            </span>
            <span className={styles.dropHint}>Video or audio · up to {MAX_UPLOAD_SIZE_LABEL}</span>
          </button>
        </div>

        <button type="submit" className={styles.go} disabled={disabled}>
          <span>{busy ?? (tab === "file" && !dragging ? "Choose file" : action)}</span>
          {busy ? null : <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />}
        </button>
      </form>

      {problem ? (
        <p id={problemId} role="alert" className={styles.problem}>
          {problem.message}
          {problem.action ? (
            <>
              {" "}
              <Link href={problem.action.href}>{problem.action.label}</Link>
            </>
          ) : null}
        </p>
      ) : null}

      {below}

      <input
        ref={fileRef}
        className={styles.sr}
        type="file"
        accept={FILE_ACCEPT}
        aria-label="Choose a video or audio file"
        tabIndex={-1}
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) takeFile(file);
        }}
      />
    </div>
  );
}
