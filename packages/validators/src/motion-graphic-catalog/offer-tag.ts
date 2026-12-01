import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;
const KEYWORDS = ["offer", "price", "coupon", "launch"];

function template(id: string, name: string, palette: MotionGraphicPaletteId, fields?: Readonly<Record<string, string>>): GraphicTemplateSpec {
  return { id, family: "offer-tag", variant: id, name, category: "promo", palette, keywords: KEYWORDS, defaults: { ...(fields ? { fields } : {}), ...PLACEMENT } };
}

/** An offer with current and previous prices, deadline and coupon detail. */
export const offerTag: MotionGraphicFamilyEntry = {
  family: {
    id: "offer-tag",
    fields: [
      { key: "headline", label: "Offer", kind: "text", maxChars: 36, default: "Creator launch" },
      { key: "value", label: "Current price or offer", kind: "text", maxChars: 16, default: "$29" },
      { key: "previous", label: "Previous price", kind: "text", maxChars: 16, default: "$49" },
      { key: "detail", label: "Detail", kind: "text", maxChars: 40, default: "Save $20" },
      { key: "code", label: "Code", kind: "text", maxChars: 20, default: "CREATE" },
      { key: "deadline", label: "Deadline", kind: "text", maxChars: 28, default: "Ends Sunday" },
      { key: "item1Label", label: "Line item 1", kind: "text", maxChars: 22, default: "" },
      { key: "item1Value", label: "Line value 1", kind: "text", maxChars: 16, default: "" },
      { key: "item2Label", label: "Line item 2", kind: "text", maxChars: 22, default: "" },
      { key: "item2Value", label: "Line value 2", kind: "text", maxChars: 16, default: "" },
      { key: "item3Label", label: "Line item 3", kind: "text", maxChars: 22, default: "" },
      { key: "item3Value", label: "Line value 3", kind: "text", maxChars: 16, default: "" },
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
    template("offer-tag-pocket-percent", "Pocket percent", "lilac-pop", { headline: "Launch offer", value: "40% off", previous: "", detail: "For new creators", code: "CREATE", deadline: "Ends Sunday" }),
    template("offer-tag-price-drop-pennant", "Price drop pennant", "night-lime", { headline: "Price drop", value: "$29", previous: "$49", detail: "Save $20", code: "CREATE", deadline: "Ends Sunday" }),
    template("offer-tag-fresh-arrival-hanger", "Fresh arrival hanger", "coral-club", { headline: "New arrival", detail: "Made for creators" }),
    template("offer-tag-coupon-stack", "Coupon stack", "mint-studio"),
    template("offer-tag-offer-receipt", "Offer receipt", "lilac-pop", { headline: "Your offer", value: "$29", previous: "$49", detail: "Launch price", code: "CREATE", deadline: "Ends Sunday" }),
    template("offer-tag-launch-switch", "Launch switch", "night-lime", { headline: "Now live", deadline: "Start today" }),
    template("offer-tag-deadline-square", "Deadline square", "coral-club"),
    template("offer-tag-new-stamp", "New stamp", "mint-studio", { headline: "New launch", detail: "A fresh creator toolkit" }),
    template("offer-tag-show-the-receipt", "Show the receipt", "lilac-pop", {
      headline: "The cost breakdown",
      value: "$29",
      previous: "",
      detail: "Total",
      code: "",
      deadline: "Today",
      item1Label: "Planning",
      item1Value: "$7",
      item2Label: "Editing",
      item2Value: "$12",
      item3Label: "Publishing",
      item3Value: "$10",
    }),
  ],
};
