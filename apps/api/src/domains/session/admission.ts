import type { AdmissionTable } from "../platform/admission-table";

/**
 * Admission of the session routes, keyed by `METHOD /path` under `/api`. All
 * are signed-in only: bootstrap, switching and invitation acceptance must work
 * from a restricted or removed Workspace, so no Workspace is selected or read.
 * In a support session bootstrap takes its own read-only path, and ending the
 * session is the one write it makes.
 */
export const sessionAdmission = {
  "GET /session/bootstrap": { kind: "signed_in", support: true },
  "POST /session/support-session/end": { kind: "signed_in", support: "end" },
  "POST /session/workspace-selection": { kind: "signed_in" },
  "GET /invites/:token": { kind: "signed_in" },
  "POST /invites/:token/accept": { kind: "signed_in" },
} as const satisfies AdmissionTable;
