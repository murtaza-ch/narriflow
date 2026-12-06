import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;
type PostCommitTask = () => Promise<void>;

const tasks = new WeakMap<Tx, PostCommitTask[]>();

/** Work a transaction's domain code needs done only after that transaction commits, outside the database: a
 * best-effort provider call that needs a value the transaction is about to destroy. The runner takes the tasks
 * with `takePostCommitTasks` and runs them once the commit has succeeded; a rolled-back transaction never runs
 * them. Tasks are not durable: a crash between commit and run drops them, so they must be best effort. */
export function collectPostCommitTask(tx: Tx, task: PostCommitTask): void {
  const list = tasks.get(tx);
  if (list) list.push(task);
  else tasks.set(tx, [task]);
}

export function takePostCommitTasks(tx: Tx): PostCommitTask[] {
  const list = tasks.get(tx) ?? [];
  tasks.delete(tx);
  return list;
}

/** Runs the tasks side by side after a commit. A failing task is logged and never thrown. */
export async function runPostCommitTasks(list: readonly PostCommitTask[]): Promise<void> {
  await Promise.all(
    list.map(async (task) => {
      try {
        await task();
      } catch (error) {
        console.warn(JSON.stringify({ level: "warn", message: "post_commit_task_failed", errorCode: error instanceof Error ? error.message : "unknown" }));
      }
    }),
  );
}
