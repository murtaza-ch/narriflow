import { EmptyState } from "@narriflow/ui/components/empty-state";
import { navItemFor } from "../lib/navigation";
import { Page } from "./page";

/** A page from the navigation that has no screen yet. */
export function NotBuilt({ path, title }: { path: string; title?: string }) {
  const entry = navItemFor(path);
  const Icon = entry?.icon;
  const heading = title ?? entry?.label ?? "Page";
  return (
    <Page title={heading} description={entry?.description}>
      <EmptyState
        icon={Icon ? <Icon /> : undefined}
        title="Not built yet"
        description={`The ${heading.toLowerCase()} screen has not been built. Nothing here is live data.`}
      />
    </Page>
  );
}
