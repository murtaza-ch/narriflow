/** The most ids the active-posts read accepts. */
const TRACKED_BATCH = 100;

/**
 * One run of the Project's live-posts read. The discovery read (no tracked
 * ids) lists the newest live posts, which finds a post a teammate just
 * scheduled. Then, in batches of 100 and one after another, only the tracked
 * ids that answer did not return: posts that settled, or that fell past its
 * first 100. Usually 1 GET, 2 when something settled.
 */
export async function readTrackedPosts<TPost extends { id: string }>(
	tracked: readonly string[],
	read: (ids: string[]) => Promise<TPost[]>,
): Promise<TPost[]> {
	const posts = await read([]);
	const returned = new Set(posts.map((post) => post.id));
	const rest = tracked.filter((id) => !returned.has(id));
	for (let offset = 0; offset < rest.length; offset += TRACKED_BATCH) {
		posts.push(...(await read(rest.slice(offset, offset + TRACKED_BATCH))));
	}
	return posts;
}
