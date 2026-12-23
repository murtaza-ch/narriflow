import { createFileRoute, Outlet } from "@tanstack/react-router";
import { Page } from "../../components/page";

const TABS = [
  { label: "Catalog", link: { to: "/plans" } },
  { label: "Credit grants", link: { to: "/plans/grants" } },
  { label: "Limit overrides", link: { to: "/plans/overrides" } },
] as const;

export const Route = createFileRoute("/_staff/plans")({
  component: PlansLayout,
});

function PlansLayout() {
  return (
    <Page title="Plans" tabs={TABS}>
      <Outlet />
    </Page>
  );
}
