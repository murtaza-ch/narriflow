import { Section, SectionHeader } from "../section-kit";
import { planBadgeFor } from "./plan-badge";
import { type Audience, UseCaseSwitcher } from "./use-case-cards";
import "./section-reveal.css";
import "./more-demos.css";
import "./use-cases.css";

const AUDIENCES: readonly Audience[] = [
  { key: "podcasters", title: "Podcasters", line: "Turn each episode into clips while the conversation is still fresh." },
  { key: "educators", title: "Coaches and educators", line: "Cut the best answers out of webinars, lessons and Q&As." },
  { key: "marketers", title: "Marketers", line: "Get social clips out of every webinar, demo and customer interview." },
  { key: "agencies", title: "Agencies", line: "Run many shows from one workspace, each with its own brand template." },
];

/**
 * Who it's for (PAGE-V4 section 8): four workflows beside one shared panel. Picking one (or letting it advance)
 * shows what goes in and what comes out for that audience, in real footage with real captions.
 */
export function UseCases() {
  return (
    <Section wide className="uc">
      <div className="sx-head" data-reveal="fade">
        <SectionHeader eyebrow="Who it's for" title="For podcasts, webinars and client work." />
      </div>
      <UseCaseSwitcher audiences={AUDIENCES} plans={{ review: planBadgeFor("review.rooms")?.name ?? null }} />
    </Section>
  );
}
