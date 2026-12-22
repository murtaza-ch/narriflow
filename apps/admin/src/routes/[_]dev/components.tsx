import { createFileRoute, lazyRouteComponent, notFound } from "@tanstack/react-router";

/**
 * Every shared component with fixture data. Development only: in a production
 * build the screen is never imported and the address answers "not found".
 */
export const Route = createFileRoute("/_dev/components")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: import.meta.env.DEV
    ? lazyRouteComponent(() => import("../../dev/components-screen"), "ComponentsScreen")
    : undefined,
});
