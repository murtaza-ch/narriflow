import { adminSubscriptionsListQuery } from "@narriflow/validators/admin/subscriptions";
import { createFileRoute } from "@tanstack/react-router";
import { SubscriptionList } from "../../../features/subscriptions/list";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/subscriptions/")({
  validateSearch: listSearch(adminSubscriptionsListQuery),
  component: SubscriptionList,
});
