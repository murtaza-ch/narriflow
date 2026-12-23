import { useState } from "react";
import { FILE_URL_REFRESH_MS } from "./export-delivery-poll";

/**
 * The player's file link, held across reads. Every read signs a new link to
 * the same file, and a new `src` restarts the video, so reads made to follow
 * an editor package must not reach the player. The held link is replaced when
 * another file is chosen, when it nears its expiry, or by `renew` when the
 * player could not load it.
 */
export function useHeldFileUrl(file: string, latest: string | null, readAt: number): { url: string | null; renew: () => void } {
	const [held, setHeld] = useState({ file, url: latest, at: readAt });
	const fresh = { file, url: latest, at: readAt };
	const replace = held.file !== file || held.url === null || latest === null || readAt - held.at >= FILE_URL_REFRESH_MS;
	// Adjusting state while rendering: React renders again before anything commits.
	if (replace && held.url !== latest) setHeld(fresh);
	return {
		url: replace ? latest : held.url,
		renew: () => {
			if (held.url !== latest) setHeld(fresh);
		},
	};
}
