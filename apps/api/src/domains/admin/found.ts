import { ExpectedDomainFailureError } from "@narriflow/services/expected-domain-failure";

/**
 * The record, or a 404. Thrown rather than returned: a handler that can answer
 * with a plain `Response` types as `{}` in the browser's RPC client.
 */
export function found<T>(record: T | null): T {
  if (record !== null) return record;
  throw new ExpectedDomainFailureError({
    code: "not_found",
    kind: "missing",
    message: "This resource was not found.",
  });
}
