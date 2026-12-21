import { expect, test } from "bun:test";
import { MAX_UPLOAD_SIZE_BYTES, MAX_UPLOAD_SIZE_LABEL } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { SourceComposer } from "./source-composer";

test("the file field names the one upload limit, derived from its byte size", () => {
  const markup = renderToStaticMarkup(
    <SourceComposer tone="app" mode="clip" onModeChange={() => {}} onLink={() => {}} onFile={() => {}} startWith="file" />,
  );
  expect(MAX_UPLOAD_SIZE_LABEL).toBe(`${MAX_UPLOAD_SIZE_BYTES / 1024 ** 3} GB`);
  expect(markup).toContain(`Video or audio · up to ${MAX_UPLOAD_SIZE_LABEL}`);
});
