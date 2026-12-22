import { SOCIAL_PLATFORM_LABELS } from "@narriflow/validators";
import {
  ADMIN_JOB_STATUSES,
  ADMIN_JOB_TYPES,
  type AdminJobKind,
} from "@narriflow/validators/admin/jobs";
import type { FilterDefinition } from "../../components/filters/types";
import type { PresetView } from "../../components/filters/views-menu";
import { STATUS_LABEL } from "./status";

const TYPE_LABELS: Record<string, string> = {
  upload_finalize: "Upload",
  link_import: "Link",
  rss_import: "RSS",
  drive_import: "Google Drive",
  zoom_import: "Zoom",
  stt: "Transcription",
  moment_detection: "Moment detection",
  clip_rendering: "Clip rendering",
  dubbing: "Dubbing",
  export_bundle: "Export bundle",
  ...SOCIAL_PLATFORM_LABELS,
};

/** Resolutions and anything new read as they are. */
export const typeLabel = (type: string): string => TYPE_LABELS[type] ?? type;

interface KindView {
  label: string;
  /** What `type` means here. */
  typeHeader: string;
  attemptsHeader: string;
  views: PresetView[];
}

const failed: PresetView = { name: "Failed", search: { status: ["failed"] } };
/** Without `stuck` in the list's default window, old stuck jobs would hide. */
const stuck: PresetView = { name: "Stuck", search: { stuck: true } };

export const KINDS: Readonly<Record<AdminJobKind, KindView>> = {
  imports: {
    label: "Imports",
    typeHeader: "Job type",
    attemptsHeader: "Attempts",
    views: [
      { name: "All", search: {} },
      failed,
      stuck,
      { name: "Needs credit refund", search: { needsRefund: true } },
    ],
  },
  runs: {
    label: "Runs",
    typeHeader: "Stage",
    attemptsHeader: "Attempts",
    views: [{ name: "All", search: {} }, failed, stuck, { name: "Waiting", search: { status: ["waiting"] } }],
  },
  renders: {
    label: "Renders",
    typeHeader: "Resolution",
    attemptsHeader: "Attempts",
    views: [{ name: "All", search: {} }, failed, stuck, { name: "Queued", search: { status: ["queued"] } }],
  },
  exports: {
    label: "Exports",
    typeHeader: "Resolution",
    attemptsHeader: "Retries",
    views: [{ name: "All", search: {} }, failed, stuck, { name: "Queued", search: { status: ["queued"] } }],
  },
  posts: {
    label: "Posts",
    typeHeader: "Platform",
    attemptsHeader: "Attempts",
    views: [
      { name: "All", search: {} },
      { name: "Needs attention", search: { status: ["needs_attention"] } },
      failed,
      stuck,
    ],
  },
};

export function jobFilterDefinitions(kind: AdminJobKind): FilterDefinition[] {
  const types = ADMIN_JOB_TYPES[kind];
  return [
    {
      key: "status",
      label: "Status",
      type: "multi",
      options: ADMIN_JOB_STATUSES[kind].map((status) => ({ value: status, label: STATUS_LABEL[status] ?? status })),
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
