import type { AdmissionTable } from "../platform/admission-table";

/** Ticket issuance resolves the current actor and membership, and for a Project channel the Project. */
export const progressAdmission = {
  "POST /projects/:projectId/progress-ticket": { kind: "project", capability: "content.view", projectParam: "projectId", tier: "stream" },
  /** Any member may follow the Workspace's Project cards: Project access is not actor-specific. */
  "POST /workspace/progress-ticket": { kind: "workspace", capability: "content.view", tier: "stream" },
} as const satisfies AdmissionTable;

export const progressSocketAdmission = {
  "GET /progress/workspace": { trust: "progress_connect_ticket" },
  "GET /progress/:projectId": { trust: "progress_connect_ticket" },
} as const satisfies AdmissionTable;
