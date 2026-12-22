import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { adminAnnouncements } from "@narriflow/services/admin/announcements";
import type { ApiConfig } from "../../config";
import type { AnnouncementsRouteDeps } from "./announcements";

export function createAnnouncementsRouteDeps(_config: ApiConfig): AnnouncementsRouteDeps {
  return { announcements: adminAnnouncements, actions: adminActions };
}
