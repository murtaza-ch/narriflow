import type { ApiConfig } from "../../config";
import type { SessionRouteDeps } from "./session";

export function createSessionRouteDeps(config: ApiConfig): SessionRouteDeps {
  return { environment: config.appEnv };
}
