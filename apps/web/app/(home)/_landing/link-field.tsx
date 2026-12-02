"use client";

import { createContext, type FormEvent, type ReactNode, useContext, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { ROUTES, signUpHref, uploadHref } from "./routes";
import "./link-field.css";

/*
 * Entry points to the app, with the same routing as the old homepage's
 * `_components/actions.tsx`: signed-out visitors go through the auth modal
 * (`/?auth=…`), whose `redirect_url` lands them where they were headed.
 */

type LinkUrl = { url: string; setUrl(url: string): void };

const LinkUrlContext = createContext<LinkUrl | null>(null);

const URL_KEY = "lp-link-url";

/**
 * The one URL the hero and closing fields share (rendered by `Shell`), so a typed link survives the handoff,
 * and a reload or a trip to sign-up and back within the visit.
 */
export function LinkUrlProvider({ children }: { children: ReactNode }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    try {
      const kept = window.sessionStorage.getItem(URL_KEY);
      if (kept) setUrl(kept);
    } catch {
      // Storage blocked: the field starts empty.
    }
  }, []);
  const value = useMemo(
    () => ({
      url,
      setUrl(next: string) {
        setUrl(next);
        try {
          if (next) window.sessionStorage.setItem(URL_KEY, next);
          else window.sessionStorage.removeItem(URL_KEY);
        } catch {
          // Storage blocked: kept for this page only.
        }
      },
    }),
    [url],
  );
  return <LinkUrlContext.Provider value={value}>{children}</LinkUrlContext.Provider>;
}

/** The shared link-field URL. Outside a `LinkUrlProvider` it falls back to local state. */
export function useLinkUrl(): LinkUrl {
  const shared = useContext(LinkUrlContext);
  const [url, setUrl] = useState("");
  return shared ?? { url, setUrl };
}

/** Signed out: opens sign-up with `children` as the label. Signed in: "Open workspace" to /home. */
export function StartLink({ className, children }: { className?: string; children: ReactNode }) {
  const { isSignedIn } = useUser();
  return (
    <Link href={isSignedIn ? ROUTES.workspace : signUpHref()} scroll={false} className={className}>
      {isSignedIn ? "Open workspace" : children}
    </Link>
  );
}

/** "Log in" to the sign-in modal; shown from the first paint (most visitors are signed out), gone once signed in. */
export function SignInLink({ className, children = "Log in" }: { className?: string; children?: ReactNode }) {
  const { isLoaded, isSignedIn } = useUser();
  if (isLoaded && isSignedIn) return null;
  return (
    <Link href={ROUTES.signIn} scroll={false} className={className}>
      {children}
    </Link>
  );
}

/** "Upload a file": /upload when signed in, otherwise sign-up that lands on /upload. */
export function UploadLink({ className, children = "or upload a file" }: { className?: string; children?: ReactNode }) {
  const { isSignedIn } = useUser();
  return (
    <Link href={isSignedIn ? ROUTES.upload : signUpHref(ROUTES.upload)} scroll={false} className={className ? `lp-tap ${className}` : "lp-tap"}>
      {children}
    </Link>
  );
}

export type LinkFieldProps = {
  /** `hero` is 60px tall; `compact` (closing) is 52px. */
  size?: "hero" | "compact";
  placeholder?: string;
  /** Submit label, default "Get clips". */
  cta?: string;
  /** Line under the field, linked to the input by aria-describedby. */
  hint?: ReactNode;
  /** Extra content after the field (e.g. `<UploadLink />`). */
  children?: ReactNode;
  className?: string;
};

/**
 * Paste-a-link form ("Paste a video link" + "Get clips"). Every instance
 * reads and writes the Shell's shared URL. On submit it goes to
 * `/upload?url=…` (signed in) or to sign-up with that as its `redirect_url`,
 * so the link survives account creation. An empty field goes to `/upload`.
 */
export function LinkField({
  size = "hero",
  placeholder = "Paste a video link",
  cta = "Get clips",
  hint,
  children,
  className,
}: LinkFieldProps) {
  const router = useRouter();
  const { isSignedIn } = useUser();
  const { url, setUrl } = useLinkUrl();
  const inputId = useId();
  const hintId = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const upload = uploadHref(url);
    router.push(isSignedIn ? upload : signUpHref(upload), { scroll: false });
  }

  return (
    <div className={className ? `lp-field lp-field--${size} ${className}` : `lp-field lp-field--${size}`}>
      <form className="lp-field__form" onSubmit={submit}>
        <svg className="lp-field__icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
          <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
        </svg>
        <label htmlFor={inputId} className="lp-sr">
          Video link
        </label>
        <input
          id={inputId}
          className="lp-field__input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          aria-describedby={hint ? hintId : undefined}
        />
        <button type="submit" className="lp-btn lp-btn--primary lp-field__go">
          {cta}
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      </form>
      {children}
      {hint ? (
        <p id={hintId} className="lp-field__hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
