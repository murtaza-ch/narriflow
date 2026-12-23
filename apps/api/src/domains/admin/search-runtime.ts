import { adminSearch } from "@narriflow/services/admin/search";
import type { ApiConfig } from "../../config";
import type { SearchRouteDeps } from "./search";

export function createSearchRouteDeps(_config: ApiConfig): SearchRouteDeps {
  return { search: adminSearch };
}
