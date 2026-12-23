import type { ApiConfig } from "../../config";
import type { AdmissionTable } from "../platform/admission-table";
import type { AnyRoutes } from "..";
import { createAnnouncementsRoutes, announcementsAdmission } from "./announcements";
import { createAnnouncementsRouteDeps } from "./announcements-runtime";
import { createAuditRoutes, auditAdmission } from "./audit";
import { createAuditRouteDeps } from "./audit-runtime";
import { createCouponsRoutes, couponsAdmission } from "./coupons";
import { createCouponsRouteDeps } from "./coupons-runtime";
import { createCreditsRoutes, creditsAdmission } from "./credits";
import { createCreditsRouteDeps } from "./credits-runtime";
import { createFlagsRoutes, flagsAdmission } from "./flags";
import { createFlagsRouteDeps } from "./flags-runtime";
import { createJobsRoutes, jobsAdmission } from "./jobs";
import { createJobsRouteDeps } from "./jobs-runtime";
import { createMetricsRoutes, metricsAdmission } from "./metrics";
import { createMetricsRouteDeps } from "./metrics-runtime";
import { createNotesRoutes, notesAdmission } from "./notes";
import { createNotesRouteDeps } from "./notes-runtime";
import { createPlansRoutes, plansAdmission } from "./plans";
import { createPlansRouteDeps } from "./plans-runtime";
import { createSearchRoutes, searchAdmission } from "./search";
import { createSearchRouteDeps } from "./search-runtime";
import { createSessionRoutes, sessionAdmission } from "./session";
import { createSessionRouteDeps } from "./session-runtime";
import { createStaffRoutes, staffAdmission } from "./staff";
import { createStaffRouteDeps } from "./staff-runtime";
import { createSubscriptionsRoutes, subscriptionsAdmission } from "./subscriptions";
import { createSubscriptionsRouteDeps } from "./subscriptions-runtime";
import { createSupportSessionsRoutes, supportSessionsAdmission } from "./support-sessions";
import { createSupportSessionsRouteDeps } from "./support-sessions-runtime";
import { createSuspensionsRoutes, suspensionsAdmission } from "./suspensions";
import { createSuspensionsRouteDeps } from "./suspensions-runtime";
import { createUsersRoutes, usersAdmission } from "./users";
import { createUsersRouteDeps } from "./users-runtime";
import { createWorkspacesRoutes, workspacesAdmission } from "./workspaces";
import { createWorkspacesRouteDeps } from "./workspaces-runtime";

/** Every staff route's declaration. Each resource owns its table; this only joins them. */
export const adminAdmission: AdmissionTable = {
  ...sessionAdmission,
  ...workspacesAdmission,
  ...usersAdmission,
  ...notesAdmission,
  ...creditsAdmission,
  ...plansAdmission,
  ...subscriptionsAdmission,
  ...couponsAdmission,
  ...suspensionsAdmission,
  ...supportSessionsAdmission,
  ...jobsAdmission,
  ...metricsAdmission,
  ...announcementsAdmission,
  ...flagsAdmission,
  ...staffAdmission,
  ...auditAdmission,
  ...searchAdmission,
};

/** One sealed app per resource, mounted in the admin chain at `/api`. */
export function createAdminDomainRoutes(config: ApiConfig): readonly AnyRoutes[] {
  return [
    createSessionRoutes(createSessionRouteDeps(config)),
    createWorkspacesRoutes(createWorkspacesRouteDeps(config)),
    createUsersRoutes(createUsersRouteDeps(config)),
    createNotesRoutes(createNotesRouteDeps(config)),
    createCreditsRoutes(createCreditsRouteDeps(config)),
    createPlansRoutes(createPlansRouteDeps(config)),
    createSubscriptionsRoutes(createSubscriptionsRouteDeps(config)),
    createCouponsRoutes(createCouponsRouteDeps(config)),
    createSuspensionsRoutes(createSuspensionsRouteDeps(config)),
    createSupportSessionsRoutes(createSupportSessionsRouteDeps(config)),
    createJobsRoutes(createJobsRouteDeps(config)),
    createMetricsRoutes(createMetricsRouteDeps(config)),
    createAnnouncementsRoutes(createAnnouncementsRouteDeps(config)),
    createFlagsRoutes(createFlagsRouteDeps(config)),
    createStaffRoutes(createStaffRouteDeps(config)),
    createAuditRoutes(createAuditRouteDeps(config)),
    createSearchRoutes(createSearchRouteDeps(config)),
  ];
}
