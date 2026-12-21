import { Box, Image } from "@chakra-ui/react";
import type { SocialPlatform } from "@narriflow/validators";
import { SOCIAL_LOGO_OF, socialLogoSrc } from "./social-logos";
import { SOCIAL_PLATFORM_LABELS } from "./social-post-status";

/** A publishing platform's own logo (`social-logos.ts`), in the colour mode's version where it has two. */
export function SocialPlatformMark({
	platform,
	size = "5",
}: {
	platform: SocialPlatform;
	size?: "4" | "5" | "6";
}) {
	const logo = SOCIAL_LOGO_OF[platform];
	const light = socialLogoSrc(logo, "light");
	const dark = socialLogoSrc(logo, "dark");
	return (
		<Box boxSize={size} flexShrink={0} title={SOCIAL_PLATFORM_LABELS[platform]}>
			<Image
				src={light}
				alt={SOCIAL_PLATFORM_LABELS[platform]}
				boxSize="full"
				objectFit="contain"
				_dark={dark !== light ? { display: "none" } : undefined}
			/>
			{dark !== light && (
				<Image
					src={dark}
					alt={SOCIAL_PLATFORM_LABELS[platform]}
					boxSize="full"
					objectFit="contain"
					display="none"
					_dark={{ display: "block" }}
				/>
			)}
		</Box>
	);
}
