import { describe, expect, test } from "bun:test";
import { readTrackedPosts } from "./tracked-posts";

type Post = { id: string; status: string };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/**
 * The server's active-posts read (`social.service.ts` listProjectPosts with
 * `activeOnly`): with no tracked ids it lists the 100 newest live posts; with
 * tracked ids it returns exactly those posts, whatever their status.
 */
function server(posts: Post[]) {
  const reads: string[][] = [];
  const live = new Set(["preparing_video", "scheduled", "publishing", "processing", "reconciling"]);
  const read = async (tracked: string[]) => {
    reads.push(tracked);
    const rows = tracked.length ? posts.filter((post) => tracked.includes(post.id)) : posts.filter((post) => live.has(post.status));
    return rows.slice(0, 100);
  };
  return { read, reads };
}

describe("the Project's live-posts read", () => {
  test("discovers a post scheduled by a teammate while another post is live, in one GET", async () => {
    const posts = [{ id: id(2), status: "scheduled" }, { id: id(1), status: "scheduled" }];
    const { read, reads } = server(posts);
    // The page tracks post 1 (scheduled next week); post 2 is new.
    const answer = await readTrackedPosts([id(1)], read);
    expect(answer.map((post) => post.id).sort()).toEqual([id(1), id(2)]);
    expect(reads).toEqual([[]]);
  });

  test("reads a tracked post that settled, in one more GET", async () => {
    const { read, reads } = server([{ id: id(2), status: "publishing" }, { id: id(1), status: "posted" }]);
    const answer = await readTrackedPosts([id(1), id(2)], read);
    expect(answer.find((post) => post.id === id(1))?.status).toBe("posted");
    expect(reads).toEqual([[], [id(1)]]);
  });

  test("250 live posts plus one that just settled: discovery, then the rest in batches of 100, one after another", async () => {
    const live = Array.from({ length: 250 }, (_, index) => ({ id: id(1_000 + index), status: "scheduled" }));
    const settled = { id: id(5), status: "posted" };
    const { read, reads } = server([...live, settled]);
    const tracked = [...live.map((post) => post.id), settled.id];
    let concurrent = 0;
    let most = 0;
    const answer = await readTrackedPosts(tracked, async (ids) => {
      concurrent += 1; most = Math.max(most, concurrent);
      try { return await read(ids); } finally { concurrent -= 1; }
    });
    expect(new Set(answer.map((post) => post.id))).toEqual(new Set(tracked));
    expect(answer.find((post) => post.id === settled.id)?.status).toBe("posted");
    // Discovery returns the first 100 live; the other 150 live and the settled one follow in 2 reads.
    expect(reads.map((batch) => batch.length)).toEqual([0, 100, 51]);
    expect(most).toBe(1);
  });

  test("nothing tracked: one discovery GET", async () => {
    const { read, reads } = server([]);
    expect(await readTrackedPosts([], read)).toEqual([]);
    expect(reads).toEqual([[]]);
  });
});
