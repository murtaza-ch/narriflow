import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { adminFlags } from "@narriflow/services/admin/flags";
import { adminFlagResetSchema, adminFlagsListQuery, adminFlagUpdateSchema } from "@narriflow/validators/admin/flags";
import { z } from "zod";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";

const read = { kind: "staff", permission: "platform.read" } as const;
const manage = (audit: string) => ({ kind: "staff", permission: "flags.manage", audit }) as const;

export const flagsAdmission = {
  "GET /admin/flags": read,
  "GET /admin/flags/audience": read,
  "PUT /admin/flags/:key": manage("flag.update"),
  "POST /admin/flags/:key/reset": manage("flag.reset"),
} as const satisfies AdmissionTable;

/** Services the flags routes call. `flags-runtime.ts` supplies the production instances. */
export interface FlagsRouteDeps {
  flags: typeof adminFlags;
  actions: AdminActions;
}

const keyParams = validate("param", z.object({ key: z.string().regex(/^[a-z0-9_.-]{1,64}$/) }));

export function createFlagsRoutes({ flags, actions }: FlagsRouteDeps) {
  const target = (key: string) => ({ type: "feature_flag" as const, id: key });
  return createRouteApp(flagsAdmission)
    .get("/admin/flags", validate("query", adminFlagsListQuery), async (c) =>
      c.json(await flags.list(c.req.valid("query"))),
    )
    .get("/admin/flags/audience", async (c) => c.json(await flags.audience()))
    .put("/admin/flags/:key", keyParams, validate("json", adminFlagUpdateSchema), async (c) => {
      const { key } = c.req.valid("param");
      const { reason, ...input } = c.req.valid("json");
      return c.json(
        await actions.database(adminActionRequest(c, { target: target(key), input: { ...input, reason }, reason }), (tx) =>
          flags.set(tx, key, input),
        ),
      );
    })
    .post("/admin/flags/:key/reset", keyParams, validate("json", adminFlagResetSchema), async (c) => {
      const { key } = c.req.valid("param");
      const { reason, ...input } = c.req.valid("json");
      return c.json(
        await actions.database(adminActionRequest(c, { target: target(key), input: { ...input, reason }, reason }), (tx) =>
          flags.reset(tx, key, input),
        ),
      );
    });
}

export type FlagsRoutes = ReturnType<typeof createFlagsRoutes>;
