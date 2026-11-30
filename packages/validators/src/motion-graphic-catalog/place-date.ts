import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["place", "date", "event", "location"];

const template = (id: string, name: string, fields: Record<string, string>): GraphicTemplateSpec => ({
  id,
  family: "place-date",
  variant: id,
  name,
  category: "titles",
  keywords: KEYWORDS,
  defaults: { fields, centerX: 50, centerY: 50, scale: 1 },
});

/** A place or date identifier with optional route and event context. */
export const placeDate: MotionGraphicFamilyEntry = {
  family: {
    id: "place-date",
    fields: [
      { key: "headline", label: "Main label", kind: "text", maxChars: 32, default: "Lahore" },
      { key: "detail", label: "Second label", kind: "text", maxChars: 40, default: "Pakistan" },
      { key: "tag", label: "Context", kind: "text", maxChars: 32, default: "Meet us here" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    template("place-date-here-in-one-line", "Here, in one line", { headline: "Lahore", detail: "Pakistan", tag: "Meet us here" }),
    template("place-date-pin-with-a-note", "Pin with a note", { headline: "The studio", detail: "Second floor", tag: "Recording here" }),
    template("place-date-from-here-to-there", "From here to there", { headline: "Home", detail: "The studio", tag: "12 km" }),
    template("place-date-within-reach", "Within reach", { headline: "Within reach", detail: "5 km", tag: "Our local community" }),
    template("place-date-save-this-date", "Save this date", { headline: "29", detail: "NOV", tag: "Creator workshop" }),
    template("place-date-weekday-marker", "Weekday marker", { headline: "Sunday", detail: "29 November", tag: "New episode day" }),
    template("place-date-meet-us-here", "Meet us here", { headline: "Creator meetup", detail: "Lahore · The studio", tag: "Join us" }),
    template("place-date-date-location-rail", "Date-location rail", { headline: "29 November", detail: "Lahore", tag: "Creator meetup" }),
  ],
};
