import { createFileRoute, Outlet } from "@tanstack/react-router";
import { DetailLayout } from "../../components/detail-layout";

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
    <DetailLayout title="Plans" tabs={TABS}>
      <Outlet />
    </DetailLayout>
  );
}
