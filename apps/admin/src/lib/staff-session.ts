/**
 * `GET /api/admin/session`. The one place that reads it, so the generated admin
 * client can replace the call here.
 */
import type { BoundTransport } from "@narriflow/api-client";
import { type AdminSession, adminSessionSchema } from "@narriflow/validators/admin/session";
import { queryOptions } from "@tanstack/react-query";

export type StaffSession = AdminSession;
export type Staff = StaffSession["staff"];

export function staffSessionQueryOptions(client: BoundTransport, userId: string) {
  return queryOptions({
    queryKey: ["nf-admin", userId, "session"] as const,
    queryFn: ({ signal }) =>
      client.json("/api/admin/session", {
        signal,
        parse: (data) => adminSessionSchema.parse(data),
      }),
    staleTime: 60_000,
  });
}
