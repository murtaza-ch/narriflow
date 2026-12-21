import { Box } from "@chakra-ui/react";
import { FileVideo, Link2, Rss, Video, type LucideIcon } from "lucide-react";
import { LINK_PROVIDERS, type LinkProviderId } from "@narriflow/validators";
import { socialLogoSrc } from "@/lib/social-logos";

/** Where a video came from: the service's own logo for YouTube, Google Drive and Dropbox, a line icon otherwise. */
const providerLogos: Record<LinkProviderId, string> = {
  youtube: socialLogoSrc("youtube", "light"),
  gdrive: "/images/sources/google-drive.svg",
  dropbox: "/images/sources/dropbox.svg",
};

export function SourceIcon({ sourceType, sourceProvider }: {
  sourceType: string;
  sourceProvider: string | null;
}) {
  const provider = sourceType === "link"
    ? LINK_PROVIDERS.find((item) => item.id === sourceProvider)
    : undefined;
  const logo = provider ? providerLogos[provider.id] : sourceType === "youtube" ? providerLogos.youtube : null;
  const Icon: LucideIcon = sourceType === "upload" ? FileVideo
    : sourceType === "rss" ? Rss
    : sourceType === "link" ? Link2 : Video;
  const label = provider?.label ?? ({ youtube: "YouTube", upload: "Uploaded video", rss: "RSS feed", link: "Video link" } as Record<string, string>)[sourceType] ?? "Video source";

  return (
    <Box as="span" display="inline-flex" alignItems="center" color="fg.subtle" role="img" aria-label={label} title={label} flexShrink={0}>
      {logo ? <img src={logo} alt="" width={15} height={15} style={{ width: 15, height: 15, objectFit: "contain" }} /> : <Icon size={15} aria-hidden="true" />}
    </Box>
  );
}
