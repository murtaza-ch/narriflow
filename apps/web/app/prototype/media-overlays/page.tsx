import { notFound } from "next/navigation";
import { type FixtureAspect, MediaOverlayFixture } from "./media-overlays";

export const metadata = {
  title: "Media Overlay preview fixture",
  robots: { index: false, follow: false },
};

// The Studio's Media Overlay painter and canvas chrome on real files (asset library tickets 19, 20 and 25), no API or sign-in, dev only.
//   ?aspect=9:16|1:1|16:9[&width=360][&t=<seconds>]
//     a still, a video and an animated GIF overlay, plain, cropped and rotated, plus a failing GIF, a
//     missing file and a 2000 × 60 strip (t ≥ 5.2), with play/pause, frame step and a scrub slider.
//     Select, drag, scale, rotate and Crop edit a local copy; read-only and file states are switchable.
//     Files: public/media-overlays/.
export default async function Page({ searchParams }: { searchParams: Promise<{ aspect?: string; width?: string; t?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { aspect = "9:16", width = "360", t = "2" } = await searchParams;
  if (aspect !== "9:16" && aspect !== "1:1" && aspect !== "16:9") notFound();
  const previewWidth = Number(width);
  const time = Number(t);
  if (!Number.isFinite(previewWidth) || previewWidth <= 0 || !Number.isFinite(time) || time < 0) notFound();
  return <MediaOverlayFixture initialAspect={aspect as FixtureAspect} previewWidth={previewWidth} initialTime={time} />;
}
