import { adminAuditListQuery } from "@narriflow/validators/admin/audit";
import { createFileRoute } from "@tanstack/react-router";
import { AuditList } from "../../../features/audit/list";
import { listSearchWithRecord } from "../../../lib/open-record";

export const Route = createFileRoute("/_staff/audit/")({
  validateSearch: listSearchWithRecord(adminAuditListQuery),
  component: AuditList,
});
