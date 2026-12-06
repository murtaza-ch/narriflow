import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { createServerClerkClient } from "../src/clerk";
import { clerkDeletionReplayPorts, replayClerkDeletions } from "../src/clerk-deletion-replay";

// Restore runbook step (docs/runbooks/project-retention-restore.md, "Workspace closure"): after a database restore,
// erase again every live User that Clerk no longer has. Dry run by default; `--apply` writes.
const usage = `clerk:replay-deletions [--apply]
Requires DIRECT_URL (the restored database), CLERK_SECRET_KEY and CLERK_PUBLISHABLE_KEY for the same environment.
Without --apply it only lists the Clerk IDs it would erase.`;

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply")) {
  console.error(usage);
  process.exit(2);
}
const connectionString = process.env.DIRECT_URL, secretKey = process.env.CLERK_SECRET_KEY, publishableKey = process.env.CLERK_PUBLISHABLE_KEY;
if (!connectionString || !secretKey || !publishableKey) {
  console.error(usage);
  process.exit(2);
}
const apply = args.includes("--apply");
const directory = createServerClerkClient({ secretKey, publishableKey });
const result = await withDatabaseScope(createDatabaseScope({ connectionString, pool: { max: 1 } }), () =>
  replayClerkDeletions(clerkDeletionReplayPorts(directory), { apply }),
);
process.stdout.write(`${JSON.stringify({ apply, ...result }, null, 2)}\n`);
