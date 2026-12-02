import { PlanTag } from "../demo";
import { HERO_CLIPS } from "../hero/hero-data";
import { Lift, Rise } from "../rise";
import { ROUTES } from "../routes";
import { ArrowLink, Frame, Section, SectionHeader } from "../section-kit";
import type { PlanTags, Sample } from "../types";
import { ApiDemo, AssistantDemo, AutopilotDemo } from "./tools-demos";
import "./tools.css";

/** Assistants with a setup page in the docs (`content/docs/ai/*.mdx`). */
const ASSISTANTS = [
  { name: "Claude", href: "/docs/ai/claude" },
  { name: "ChatGPT", href: "/docs/ai/chatgpt" },
  { name: "Codex", href: "/docs/ai/codex" },
  { name: "Cursor", href: "/docs/ai/cursor" },
] as const;

/**
 * Works with your tools (PAGE-V4 section 9): three framed cards, each a
 * working sample of the real sequence. The assistant card leads, full width,
 * text beside its chat; Autopilot and the API share the row under it.
 */
export function Tools({ sample, planTags }: { sample: Sample; planTags: PlanTags }) {
  return (
    <Section id="automation" wide className="lt">
      <SectionHeader eyebrow="Automation" title={<Rise>It runs from the tools you already use.</Rise>} />

      <Lift>
        <Frame tone="indigo" className="lt-card lt-card--lead" label="Narriflow inside an AI assistant, sample conversation">
          <div className="lt-lead">
            <div className="lt-text">
              <h3 className="lt-text__title">Inside Claude and ChatGPT</h3>
              <p className="lt-text__body">Ask for the best clips from an episode and get them back in the chat.</p>
              <ul className="lt-assistants" aria-label="Assistants with a setup guide">
                {ASSISTANTS.map((assistant) => (
                  <li key={assistant.name}>
                    <a href={assistant.href}>{assistant.name}</a>
                  </li>
                ))}
              </ul>
              <div className="lt-text__meta">
                <PlanTag feature={planTags["integrations.mcp"]} className="lt-tag" />
                <ArrowLink href={ROUTES.docsAi}>Connect your assistant</ArrowLink>
              </div>
            </div>
            <AssistantDemo sample={sample} clips={HERO_CLIPS} />
          </div>
        </Frame>
      </Lift>

      <div className="lt-row">
        <Lift step={1}>
          <Frame tone="teal" className="lt-card" label="Autopilot, sample podcast feed">
            <div className="lt-text">
              <h3 className="lt-text__title">Autopilot</h3>
              <p className="lt-text__body">Point it at a podcast feed. New episodes arrive as clips, ready to review.</p>
              <div className="lt-text__meta">
                <PlanTag feature={planTags["automation.autopilot"]} className="lt-tag" />
                <ArrowLink href={ROUTES.docsRecipes}>Recipes and Autopilot</ArrowLink>
              </div>
            </div>
            <AutopilotDemo sample={sample} clips={HERO_CLIPS} />
          </Frame>
        </Lift>
        <Lift step={2}>
          <Frame tone="slate" className="lt-card" label="API and webhooks, sample request">
            <div className="lt-text">
              <h3 className="lt-text__title">API and webhooks</h3>
              <p className="lt-text__body">Submit a video, follow the job, get a callback when it is done.</p>
              <div className="lt-text__meta">
                <PlanTag feature={planTags["integrations.api"]} className="lt-tag" />
                <ArrowLink href={ROUTES.docsApi}>Read the API docs</ArrowLink>
              </div>
            </div>
            <ApiDemo />
          </Frame>
        </Lift>
      </div>
    </Section>
  );
}
