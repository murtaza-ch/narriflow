import { Section, SectionHeader } from "../section-kit";
import { type Audience, UseCaseTabs } from "./use-case-cards";
import "./section-reveal.css";
import "./more-demos.css";
import "./use-cases.css";

const AUDIENCES: readonly Audience[] = [
  { key: "podcasters", title: "Podcasters", line: "Turn each episode into clips while the conversation is still fresh." },
  { key: "educators", title: "Coaches and educators", line: "Cut the best answers out of webinars, lessons and Q&As." },
  { key: "marketers", title: "Marketers", line: "Get social clips out of every webinar, demo and customer interview." },
  { key: "agencies", title: "Agencies", line: "Run many shows from one workspace, each with its own brand template." },
];

/** Who it's for: one row of tabs over one frame. Each tab shows what that audience starts from and the clips it ends with. */
export function UseCases() {
  return (
    <Section wide>
      <div className="sx-head" data-reveal="fade">
        <SectionHeader eyebrow="Who it's for" title="For podcasts, webinars and client work." />
      </div>
      <UseCaseTabs audiences={AUDIENCES} />
    </Section>
  );
}
