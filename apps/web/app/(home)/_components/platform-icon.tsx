import { socialLogoSrc } from "@/lib/social-logos";
import type { PlatformId } from "./landing-data";

/**
 * A platform's own logo, full colour (`lib/social-logos.ts`). `on` is the background it sits on (the landing page is
 * dark, so dark by default): TikTok and X have a version for each.
 */
export function PlatformIcon({ id, className, on = "dark" }: { id: PlatformId; className?: string; on?: "light" | "dark" }) {
  return <img className={className} src={socialLogoSrc(id, on)} alt="" aria-hidden="true" draggable={false} />;
}
