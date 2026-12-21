import { CAPTION_PRESETS, minimumAnnualSavingsPercent, planLimits } from "@narriflow/validators";
import { ArrowUp, ArrowUpRight, FileVideo, Plus, Rss, Upload } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CAPTION_LINE_Y } from "../_components/caption-styles";
import { FAQS, PLATFORMS } from "../_components/landing-data";
import { LinkField, SignInLink, StartLink, UploadLink } from "../_landing/link-field";
import { Nav, Wordmark } from "../_landing/nav";
import { classicStyles, exportFacts, landingPlans, planTags, sampleCues } from "../_landing/prepare";
import { FOOTER_GROUPS, LEGAL_LINKS, ROUTES } from "../_landing/routes";
import { SAMPLE } from "../_landing/sample";
import { planBadgeFor } from "../_landing/sections/plan-badge";
import { Shell } from "../_landing/shell";
import { Studio } from "../_landing/studio/studio";
import { EditingSuite } from "./suite";
import { Features } from "./features";
import { CaptionLab } from "./examples";

import { PreviewGroup } from "./playback";
import { Plans } from "./plans";
import { Automation, Outputs } from "./production";
import { Reel } from "./reel";
import { Ribbon } from "./ribbon";
import { Stories, Workflow } from "./stories";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Turn long videos into short clips",
  robots: { index: false },
};

const presetIds = ["editorial", "boom", "overdrive", "dossier", "headline", "stack", "marker", "track", "pills", "arc"];

export default function LandingV2() {
  const presets = presetIds.flatMap((id) => {
    const preset = CAPTION_PRESETS.find((item) => item.id === id);
    return preset ? [{ id, name: preset.name, group: preset.group, poster: `/caption-cards/${id}.webp` }] : [];
  });
  const tags = planTags();
  const presetCount = CAPTION_PRESETS.length;
  const plans = landingPlans().map((plan) => ({
    ...plan,
    minutes: planLimits(plan.tier).monthlyCredits,
    maxLength: planLimits(plan.tier).maxSourceSeconds / 60,
  }));
  const timelines = planBadgeFor("export.timelines");
  const freeCredits = planLimits("free").monthlyCredits;

  return (
    <Shell captionLineY={CAPTION_LINE_Y}>
      <div className={styles.design}>
        <Nav />
        <main className={styles.page}>
          <PreviewGroup>
            <Reel>
              <div className={styles.intro}>
                <h1 id="hero-title">
                  Turn long videos <br />
                  into <span>short clips</span>
                </h1>
                <p>
                  Narriflow finds your best moments, reframes the shot and adds captions for TikTok, Reels and YouTube Shorts.
                </p>
                <LinkField className={styles.field} placeholder="Paste a video link">
                  <div className={styles.alternate}>
                    <UploadLink className={styles.upload}>
                      <Upload size={15} aria-hidden="true" /> Upload a file
                    </UploadLink>
                    <span>{freeCredits} free minutes every month</span>
                  </div>
                </LinkField>
              </div>
            </Reel>

            <section className={styles.sources} id="sources" aria-label="Supported video sources">
              <p>Import from</p>
              <div className={styles.providers}>
                <span>
                  <img src="/images/social/youtube.svg" alt="" width="28" height="22" />
                  YouTube
                </span>
                <span>
                  <img src="/images/sources/dropbox.svg" alt="" width="26" height="24" />
                  Dropbox
                </span>
                <span>
                  <img src="/images/sources/google-drive.svg" alt="" width="24" height="22" />
                  Google Drive
                </span>
                <span>
                  <Rss size={21} />
                  Podcast RSS
                </span>
                <span>
                  <FileVideo size={22} />
                  File upload
                </span>
              </div>
            </section>
            <Features />
            <CaptionLab presets={presets} count={presetCount} />
            <Workflow platforms={PLATFORMS} plan={tags["publishing.schedule"].name} />
            <EditingSuite timelinePlan={timelines?.name}>
              <Studio
                sample={SAMPLE}
                cues={sampleCues()}
                classicStyles={classicStyles()}
                exportFacts={exportFacts()}
                presets={presets}
                footage={{
                  src: "/landing/v6/studio-conversation-left.mp4",
                  poster: "/landing/v6/studio-conversation-left.webp",
                  alt: "A podcast host at a red microphone",
                  loopMs: 20000,
                }}
              />
            </EditingSuite>
            <Outputs tags={tags} />
            <Stories review={planBadgeFor("review.rooms")?.name} />
            <Automation tags={tags} />
            <Plans plans={plans} savings={minimumAnnualSavingsPercent()} />

            <section className={`${styles.section} ${styles.questions}`} id="faq" aria-labelledby="questions-title">
              <div>
                <h2 id="questions-title">
                  Questions<span>?</span>
                </h2>
                <Link className={styles.export} href={ROUTES.docs}>
                  Browse the docs <ArrowUpRight size={16} />
                </Link>
              </div>
              <div>
                {FAQS.map(({ q, a }) => (
                  <details name="questions" key={q}>
                    <summary>
                      {q}
                      <Plus size={20} />
                    </summary>
                    <p>{a}</p>
                  </details>
                ))}
              </div>
            </section>
          </PreviewGroup>
        </main>
        <footer className={`${styles.page} ${styles.footer}`}>
          <section id="start" className={styles.outro} aria-labelledby="start-title">
            <Ribbon />
            <div className={styles.invite}>
              <h2 id="start-title">Your first cut.</h2>
              <p>Start with {freeCredits} free minutes every month.</p>
              <LinkField className={styles.field} placeholder="Paste a video link">
                <UploadLink className={styles.upload}>
                  <Upload size={16} aria-hidden="true" /> Upload a file
                </UploadLink>
              </LinkField>
            </div>
          </section>
          <nav className={styles.links} aria-label="Footer">
            <a href="#hero" aria-label="Narriflow, back to top">
              <Wordmark />
            </a>
            {FOOTER_GROUPS.map((group) => (
              <div key={group.title}>
                <h3>{group.title}</h3>
                {group.links.map(({ href, label }) =>
                  href.startsWith("#") ? (
                    <a key={href} href={href}>
                      {label}
                    </a>
                  ) : (
                    <Link key={href} href={href}>
                      {label}
                    </Link>
                  ),
                )}
              </div>
            ))}
            <div>
              <h3>Explore</h3>
              <a href="#caption-lab">Try captions</a>
              <a href="#how">Sample clips</a>
              <a href="#cleanup">Clean up audio</a>
              <a href="#automation">Automation</a>
              <a href="#faq">FAQ</a>
            </div>
            <div>
              <h3>Account</h3>
              <StartLink>Get started</StartLink>
              <SignInLink />
              <UploadLink>Upload a video</UploadLink>
            </div>
          </nav>
          <div className={styles.credits}>
            <span>© {new Date().getFullYear()} Narriflow</span>
            {LEGAL_LINKS.map(({ href, label }) => (
              <Link key={href} href={href}>
                {label}
              </Link>
            ))}
            <a href="#hero" aria-label="Back to top">
              <ArrowUp size={18} />
            </a>
          </div>
        </footer>
      </div>
    </Shell>
  );
}
