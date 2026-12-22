import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const usersAdmission = {} as const satisfies AdmissionTable;

/** Services the users routes call. `users-runtime.ts` supplies the production instances. */
export type UsersRouteDeps = Record<never, never>;

export function createUsersRoutes(_deps: UsersRouteDeps) {
  return createRouteApp(usersAdmission);
}

export type UsersRoutes = ReturnType<typeof createUsersRoutes>;
