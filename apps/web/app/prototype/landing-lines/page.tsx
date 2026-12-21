import { notFound } from "next/navigation";
import { CAPTION_PRESETS } from "@narriflow/validators";
import { Heads, Lines, WallCaps } from "./lines";

// Temporary: every preset drawing "Clips out." as a headline line, to pick the hero's presets. ?p=<page>, or
// ?h=id:size,…&t=ms,… for chosen presets at headline size over time.
export default async function Page({ searchParams }: { searchParams: Promise<{ p?: string; h?: string; t?: string; w?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { p, h, t, w } = await searchParams;
  if (w) {
    const cells = w.split(";").map((item) => {
      const [clip, preset, phrase, anchor, boost] = item.split(":");
      return { clip: clip!, preset: preset!, phrase: phrase!, anchor: anchor ? Number(anchor) : undefined, boost: Number(boost) || 1.9 };
    });
    return <WallCaps cells={cells} times={(t ?? "1200,3000").split(",").map(Number)} />;
  }
  if (h) {
    const presets = h.split(",").map((item) => {
      const [id, size] = item.split(":");
      return { id: id!, size: Number(size) || 1 };
    });
    const times = (t ?? "200,500,900,1400").split(",").map(Number);
    return <Heads presets={presets} times={times} />;
  }
  const page = Number(p) || 0;
  const ids = CAPTION_PRESETS.map((preset) => preset.id).slice(page * 30, page * 30 + 30);
  return <Lines ids={ids} />;
}
