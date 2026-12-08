import { expect, test } from "bun:test";
import { createR2Client } from "./r2-client";

const credentials = { accountId: "account", accessKeyId: "key", secretAccessKey: "secret" };

test("a response checksum is checked only when the call asks for one, so ranged reads of checksummed objects work", async () => {
  const client = createR2Client(credentials);
  expect(await client.config.responseChecksumValidation()).toBe("WHEN_REQUIRED");
  expect(await client.config.requestChecksumCalculation()).toBe("WHEN_REQUIRED");
});
