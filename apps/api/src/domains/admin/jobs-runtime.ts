import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { adminJobActions } from "@narriflow/services/admin/job-actions-runtime";
import { readAdminJobHistory } from "@narriflow/services/admin/job-history";
import {
  listAdminJobs,
  listAdminWorkspaceProjects,
  readAdminJob,
  readAdminJobAttention,
} from "@narriflow/services/admin/jobs";
import type { ApiConfig } from "../../config";
import type { JobsRouteDeps } from "./jobs";
import { isolateCache } from "./metrics-cache";

export function createJobsRouteDeps(_config: ApiConfig): JobsRouteDeps {
  return {
    jobs: {
      list: listAdminJobs,
      read: readAdminJob,
      attention: readAdminJobAttention,
      projects: listAdminWorkspaceProjects,
      history: readAdminJobHistory,
    },
    actions: adminJobActions,
    adminActions,
    cached: isolateCache,
  };
}
