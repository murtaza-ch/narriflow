import { notFound } from "next/navigation";
import { CAPTION_SCENE_NAMES, type CaptionSceneName } from "@narriflow/validators";
import { CaptionPerf, GraphicsPerf } from "./painter-perf";

export const metadata = {
  title: "Painter playback profile",
  robots: { index: false, follow: false },
};

// Plays the Studio's scene painter for profiling (`apps/media/scripts/painter-perf.ts`), dev only.
//   ?captions=<scene id>[&seconds=30][&scale=0.5]   a Scene Style's demo repeated over the clip
//   ?graphics=sequential|overlap[&seconds=30][&scale=0.5]   twenty Motion Graphics
export default async function Page({ searchParams }: { searchParams: Promise<{ captions?: string; graphics?: string; seconds?: string; scale?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { captions, graphics, seconds = "30", scale = "0.5" } = await searchParams;
  if (captions !== undefined) {
    if (!(CAPTION_SCENE_NAMES as readonly string[]).includes(captions)) notFound();
    return <CaptionPerf scene={captions as CaptionSceneName} seconds={Number(seconds)} scale={Number(scale)} />;
  }
  if (graphics === "sequential" || graphics === "overlap") return <GraphicsPerf layout={graphics} seconds={Number(seconds)} scale={Number(scale)} />;
  notFound();
}
