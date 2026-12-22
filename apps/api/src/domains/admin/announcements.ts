import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const announcementsAdmission = {} as const satisfies AdmissionTable;

/** Services the announcements routes call. `announcements-runtime.ts` supplies the production instances. */
export type AnnouncementsRouteDeps = Record<never, never>;

export function createAnnouncementsRoutes(_deps: AnnouncementsRouteDeps) {
  return createRouteApp(announcementsAdmission);
}

export type AnnouncementsRoutes = ReturnType<typeof createAnnouncementsRoutes>;
