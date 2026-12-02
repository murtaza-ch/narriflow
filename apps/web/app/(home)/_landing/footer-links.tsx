"use client";

import { type ReactNode, useId, useState } from "react";
import Link from "next/link";
import { SignInLink, StartLink, UploadLink } from "./link-field";
import { FOOTER_GROUPS, type RouteLink } from "./routes";

function FooterLink({ item }: { item: RouteLink }) {
  // Section links are plain anchors (native scrolling); pages use Link.
  if (item.href.startsWith("#")) {
    return (
      <a href={item.href} className="lp-foot__link">
        {item.label}
      </a>
    );
  }
  return (
    <Link href={item.href} className="lp-foot__link">
      {item.label}
    </Link>
  );
}

type Group = { title: string; items: { key: string; node: ReactNode }[] };

const GROUPS: Group[] = [
  ...FOOTER_GROUPS.map((group) => ({
    title: group.title,
    items: group.links.map((item) => ({ key: item.href, node: <FooterLink item={item} /> })),
  })),
  {
    // Sign-in aware: "Open workspace" replaces "Create account" once signed in, and "Log in" disappears.
    title: "Account",
    items: [
      { key: "start", node: <StartLink className="lp-foot__link">Create account</StartLink> },
      { key: "sign-in", node: <SignInLink className="lp-foot__link" /> },
      { key: "upload", node: <UploadLink className="lp-foot__link">Upload a video</UploadLink> },
    ],
  },
];

function Column({ group }: { group: Group }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="lp-foot__group" data-open={open ? "" : undefined}>
      {/* Wide screens show a plain column title; under 1024 px the title is the accordion button. */}
      <h3 className="lp-foot__title">{group.title}</h3>
      <button
        type="button"
        className="lp-foot__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {group.title}
        <span className="lp-foot__plus" aria-hidden="true" />
      </button>
      <div id={panelId} className="lp-foot__panel">
        <div className="lp-foot__clip">
          <ul className="lp-foot__list">
            {group.items.map((item) => (
              <li key={item.key}>{item.node}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

/** The card's link columns: Product, Resources and Account; separate accordion rows under 1024 px. */
export function FooterLinks() {
  return (
    <nav className="lp-foot__links" aria-label="Footer">
      {GROUPS.map((group) => (
        <Column key={group.title} group={group} />
      ))}
    </nav>
  );
}
