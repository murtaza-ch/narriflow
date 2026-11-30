import {
  type GraphicFamilySpec,
  type GraphicFieldSpec,
  type GraphicTemplateSpec,
  MOTION_GRAPHIC_CATEGORIES,
  type StudioMotionGraphic,
  type MotionGraphicCategory,
  motionGraphicTemplates,
  searchMotionGraphicTemplates,
} from "@narriflow/validators";

/**
 * What the Graphics panel shows, from the catalogue alone (no template ids or category lists in UI
 * code). The catalogue parameters default to the real one; tests pass small fixtures.
 */

export type GraphicsChip = "all" | MotionGraphicCategory;

interface CategoryLike {
  readonly id: MotionGraphicCategory;
  readonly label: string;
}

/** The chips: All, then every category that has a template, in catalogue order. */
export function graphicsLibraryChips(
  templates: readonly Pick<GraphicTemplateSpec, "category">[] = motionGraphicTemplates,
  categories: readonly CategoryLike[] = MOTION_GRAPHIC_CATEGORIES,
): { id: GraphicsChip; label: string }[] {
  const used = new Set(templates.map((template) => template.category));
  return [{ id: "all", label: "All" }, ...categories.filter((category) => used.has(category.id))];
}

export interface GraphicsLibrarySection {
  readonly category: MotionGraphicCategory;
  /** The section heading; null when one category is chosen (its chip already names it). */
  readonly label: string | null;
  readonly templates: readonly GraphicTemplateSpec[];
}

/**
 * The library's sections for a query and chip. All: one section per category with a match, in
 * category order, templates in catalogue order. A category chip: that category's matches, unheaded.
 * Empty when nothing matches.
 */
export function graphicsLibrarySections(
  query: string,
  chip: GraphicsChip,
  search: (query: string, category?: MotionGraphicCategory) => readonly GraphicTemplateSpec[] = searchMotionGraphicTemplates,
  categories: readonly CategoryLike[] = MOTION_GRAPHIC_CATEGORIES,
): GraphicsLibrarySection[] {
  if (chip !== "all") {
    const templates = search(query, chip);
    return templates.length > 0 ? [{ category: chip, label: null, templates }] : [];
  }
  const matches = search(query);
  return categories.flatMap((category) => {
    const templates = matches.filter((template) => template.category === category.id);
    return templates.length > 0 ? [{ category: category.id, label: category.label, templates }] : [];
  });
}

/** The empty search state's line. */
export function graphicsEmptyMessage(query: string): string {
  const trimmed = query.trim();
  return trimmed ? `No graphics match “${trimmed}”` : "No graphics here yet";
}

/** The settings view's sections for a family: its content fields and whether it has style controls. */
export function graphicSettingsLayout(family: GraphicFamilySpec): { fields: readonly GraphicFieldSpec[]; hasStyle: boolean } {
  return { fields: family.fields, hasStyle: Boolean(family.fonts.title || family.fonts.body || family.colours.length > 0) };
}

/** Up to two initials for an avatar placeholder, from a name ("Shirley Gao" → "SG"); "?" when blank. */
export function graphicInitials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? "");
  return letters.join("").toLocaleUpperCase() || "?";
}

/**
 * What a content field's input shows: what the user authored, not what the graphic draws. The stored
 * value when there is one (an explicit blank included), else the template's default, else the
 * family's. The graphic itself draws the resolved value (`resolveMotionGraphic`), which can differ:
 * a rating's "4.8/5" draws 4.8, an invalid number draws the default.
 */
export function authoredFieldText(graphic: Pick<StudioMotionGraphic, "fields">, template: Pick<GraphicTemplateSpec, "defaults">, field: Pick<GraphicFieldSpec, "key" | "default">): string {
  if (Object.hasOwn(graphic.fields, field.key)) return graphic.fields[field.key]!;
  return template.defaults.fields?.[field.key] ?? field.default;
}

/**
 * The text an image field's placeholder disc is drawn from: the family's `name` field when it has
 * one, else its first single-line text field.
 */
export function graphicPlaceholderSource(family: GraphicFamilySpec): GraphicFieldSpec | undefined {
  return family.fields.find((field) => field.key === "name" && field.kind === "text") ?? family.fields.find((field) => field.kind === "text");
}
