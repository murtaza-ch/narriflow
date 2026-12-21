import { notFound } from "next/navigation";
import { LandingCaptions } from "./landing-captions";

export const metadata = {
  title: "Landing captions",
  robots: { index: false, follow: false },
};

// The landing's `ProductCaption` over caption backdrops, one frame per preset, plus a "line" headline cycling presets.
//   ?paused=1   the page pause control on: every frame shows its settled still
//   ?t=<ms>&h=<n> a fixed moment for headless captures: every frame at t, the headline at 1.4 s in its n-th preset
//   ?cards=1    each frame framed as its preset card (4:5, boost 1.55, line at 66 %) beside the card poster
export default async function Page({ searchParams }: { searchParams: Promise<{ paused?: string; cards?: string; t?: string; h?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { paused, cards, t, h } = await searchParams;
  return <LandingCaptions paused={paused === "1"} cards={cards === "1"} at={t === undefined ? null : { t: Number(t) || 0, h: Number(h) || 0 }} />;
}
