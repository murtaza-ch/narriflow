import { Box } from "@chakra-ui/react";
import { type ClipSnapshot, clipIsWeak } from "@narriflow/validators";

/** A quiet mark on a clip that shipped under the usual bar, as the best its length or its video had. A clip a person
 * made from the transcript was never judged: it has no payoff, and its score is a neutral one. */
export function WeakClipNote({ clip }: { clip: Pick<ClipSnapshot, "viralityScore" | "hookStrengthScore" | "storyCompletenessScore" | "payoffText"> }) {
	if (clip.payoffText === null || !clipIsWeak(clip)) return null;
	return (
		<Box as="span" display="inline-block" mt="2" px="2" py="0.5" borderRadius="l1" bg="bg.soft" fontSize="12px" color="fg.muted">
			Below our usual quality bar
		</Box>
	);
}
