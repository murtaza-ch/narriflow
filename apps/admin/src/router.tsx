import type { ApiRuntime } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import { createRouter, Link } from "@tanstack/react-router";
import { SearchX } from "lucide-react";
import { ErrorState } from "./components/error-state";
import { parseSearch, stringifySearch } from "./lib/search";
import { routeTree } from "./routeTree.gen";

export interface RouterContext {
  runtime: ApiRuntime;
}

function NotFound() {
  return (
    <EmptyState
      icon={<SearchX />}
      title="Page not found"
      description="There is nothing at this address."
      action={
        <Button asChild size="sm" variant="outline">
          <Link to="/">Go to overview</Link>
        </Button>
      }
    />
  );
}

export function createAdminRouter(context: RouterContext) {
  return createRouter({
    routeTree,
    context,
    parseSearch,
    stringifySearch,
    scrollRestoration: true,
    defaultPreload: "intent",
    // Query owns freshness, so loaders run on every visit and it decides.
    defaultPreloadStaleTime: 0,
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: ({ error, reset }) => <ErrorState error={error} onRetry={reset} />,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAdminRouter>;
  }
}
