import { expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { CLIP_SCORE_FLOOR } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { WeakClipNote } from "./weak-clip-note";

const marked = (viralityScore: number, payoffText: string | null = "And that is why.", hookStrengthScore = 70, storyCompletenessScore = 70) =>
	renderToStaticMarkup(
		<ChakraProvider value={system}>
			<WeakClipNote clip={{ viralityScore, hookStrengthScore, storyCompletenessScore, payoffText }} />
		</ChakraProvider>,
	).includes("Below our usual quality bar");

test("a clip scored under the floor is marked, and one at the floor is not", () => {
	expect([marked(CLIP_SCORE_FLOOR - 1), marked(CLIP_SCORE_FLOOR)]).toEqual([true, false]);
});

test("a clip whose opening or arc fails the screen is marked, whatever its score", () => {
	expect([marked(80, "So.", 39), marked(80, "So.", 70, 59), marked(80, "So.", 40, 60)]).toEqual([true, true, false]);
});

test("a clip made by hand has no judged score, so it is never marked", () => {
	expect(marked(50, null)).toBe(false);
});
