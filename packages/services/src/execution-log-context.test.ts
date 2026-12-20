import { expect, test } from "bun:test";
import { executionSubjectKindSchema } from "@narriflow/validators/execution";
import { dispatchLogContext } from "./execution-log-context";

const token = crypto.randomUUID();
const compact = token.replaceAll("-", "");
/** A second hourly deadline page names the 100th attempt token it read. */
const continuation = `mt1.h.1766232000000.deadlines.1766231000000.${compact}`;

test("a maintenance continuation keeps its dispatch and kind, never its cursor", () => {
  const dispatchId = crypto.randomUUID();
  const fields = dispatchLogContext({ dispatchId, kind: "maintenance", subject: { kind: "maintenance", id: continuation } });
  expect(fields).toEqual({ dispatchId, kind: "maintenance", subjectKind: "maintenance" });
  const text = JSON.stringify(fields);
  expect(text).not.toContain(token);
  expect(text).not.toContain(compact);
  expect(text).not.toMatch(/[0-9a-f]{32}/);
});

test("a domain row keeps its id, but only when the id is a UUID", () => {
  const id = crypto.randomUUID();
  expect(dispatchLogContext({ dispatchId: "d", kind: "render_run", subject: { kind: "render_group", id } }).subjectId).toBe(id);
  expect(dispatchLogContext({ dispatchId: "d", kind: "render_run", subject: { kind: "render_group", id: `x.${compact}` } })).not.toHaveProperty("subjectId");
  expect(dispatchLogContext({ dispatchId: "d", kind: "maintenance", subject: { kind: "retention", id } })).not.toHaveProperty("subjectId");
});

test("every subject kind in validators is classified", () => {
  for (const kind of executionSubjectKindSchema.options) {
    const fields = dispatchLogContext({ dispatchId: "d", kind: "maintenance", subject: { kind, id: crypto.randomUUID() } });
    expect(fields.subjectKind).toBe(kind);
  }
  // Unknown kinds (a validator added without a classification would not compile) never pass an id.
  expect(dispatchLogContext({ dispatchId: "d", kind: "x", subject: { kind: "unknown_kind", id: crypto.randomUUID() } })).not.toHaveProperty("subjectId");
});
