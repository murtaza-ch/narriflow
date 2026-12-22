import { ADMIN_JOB_STATUSES, ADMIN_JOB_TYPES, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import type { FilterDefinition } from "../../components/filters/types";
import type { PresetView } from "../../components/filters/views-menu";
import { statusOf } from "./status";
import { typeLabel } from "./words";

interface KindView {
  label: string;
  /** One of them: "import". */
  noun: string;
  /** What `type` means here. */
  typeHeader: string;
  attemptsHeader: string;
  /** What counts as failed, on the tabs and in the chart. */
  failed: readonly string[];
  views: PresetView[];
}

const FAILED = ["failed"] as const;

/** Without `stuck` in the list's default window, old stuck jobs would hide. */
function views(failed: readonly string[], extra: PresetView): PresetView[] {
  return [
    { name: "Failed", search: { status: [...failed] } },
    { name: "Stuck", search: { stuck: true } },
    { name: "All", search: {} },
    extra,
  ];
}

export const KINDS: Readonly<Record<AdminJobKind, KindView>> = {
  imports: {
    label: "Imports",
    noun: "import",
    typeHeader: "Type",
    attemptsHeader: "Attempts",
    failed: FAILED,
    views: views(FAILED, { name: "Needs credit refund", search: { needsRefund: true } }),
  },
  runs: {
    label: "Runs",
    noun: "run",
    typeHeader: "Stage",
    // The number counts attempts started, the first one included.
    attemptsHeader: "Attempts",
    failed: FAILED,
    views: views(FAILED, { name: "Waiting", search: { status: ["waiting"] } }),
  },
  renders: {
    label: "Renders",
    noun: "render",
    typeHeader: "Resolution",
    attemptsHeader: "Attempts",
    failed: FAILED,
    views: views(FAILED, { name: "Queued", search: { status: ["queued"] } }),
  },
  exports: {
    label: "Exports",
    noun: "export",
    typeHeader: "Resolution",
    // An export counts the times it was queued again.
    attemptsHeader: "Retries",
    failed: FAILED,
    views: views(FAILED, { name: "Queued", search: { status: ["queued"] } }),
  },
  posts: {
    label: "Posts",
    noun: "post",
    typeHeader: "Platform",
    attemptsHeader: "Attempts",
    failed: ["failed", "needs_attention"],
    views: views(["failed", "needs_attention"], { name: "Needs attention", search: { status: ["needs_attention"] } }),
  },
};

export function jobFilterDefinitions(kind: AdminJobKind): FilterDefinition[] {
  const types = ADMIN_JOB_TYPES[kind];
  return [
    {
      key: "status",
      label: "Status",
      type: "multi",
      options: ADMIN_JOB_STATUSES[kind].map((status) => ({ value: status, label: statusOf(status).label })),
    },
    ...(types.length
      ? [
          {
            key: "type",
            label: KINDS[kind].typeHeader,
            type: "multi" as const,
            options: types.map((type) => ({ value: type, label: typeLabel(type) })),
          },
        ]
      : []),
    { key: "stuck", label: "Stuck", type: "boolean" },
    { key: "updated", label: "Updated", type: "date" },
    ...(kind === "imports" ? [{ key: "needsRefund", label: "Open refund need", type: "boolean" as const }] : []),
  ];
}
