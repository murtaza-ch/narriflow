/**
 * Where a library file is still used, from the `details` of an `asset_library_asset_in_use` refusal
 * (`{ clips: { title }[], moreClips, sceneTemplates: { name }[], exporting }`), as a phrase: "clips Launch and Teaser",
 * "the scene Intro", "an export in progress". Null when the details name nothing.
 */
export function mediaUsagePhrase(details: unknown): string | null {
  if (!details || typeof details !== "object") return null;
  const usage = details as { clips?: unknown; moreClips?: unknown; sceneTemplates?: unknown; exporting?: unknown };
  const clipTitles = Array.isArray(usage.clips)
    ? usage.clips.map((clip) => (clip && typeof clip === "object" ? (clip as { title?: unknown }).title : null)).filter((title): title is string => typeof title === "string" && title.length > 0)
    : [];
  const moreClips = typeof usage.moreClips === "number" && usage.moreClips > 0 ? usage.moreClips : 0;
  const scenes = Array.isArray(usage.sceneTemplates)
    ? usage.sceneTemplates
        .map((template) => (template && typeof template === "object" ? (template as { name?: unknown }).name : null))
        .filter((name): name is string => typeof name === "string" && name.length > 0)
    : [];
  const parts: string[] = [];
  if (clipTitles.length > 0) parts.push(`${clipTitles.length + moreClips === 1 ? "the clip" : "clips"} ${list(clipTitles, moreClips)}`);
  else if (moreClips > 0) parts.push(`${moreClips} ${moreClips === 1 ? "clip" : "clips"}`);
  if (scenes.length > 0) parts.push(`${scenes.length === 1 ? "the scene" : "the scenes"} ${list(scenes, 0)}`);
  if (usage.exporting === true) parts.push("an export in progress");
  return parts.length > 0 ? list(parts, 0) : null;
}

function list(items: readonly string[], more: number): string {
  const all = more > 0 ? [...items, `${more} more`] : [...items];
  if (all.length === 1) return all[0]!;
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}
