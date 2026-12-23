import {
  DEFAULT_RULE_FILLER_CATEGORIES,
  aiItemsForLevel,
  buildClipCutPlan,
  defaultAiSpeechCleanup,
  finalizeSpeechCleanup,
  resolveAiCleanupItems,
  ruleFallbackForAi,
  speechCleanupDebitSeconds,
  type AiCleanupItem,
  type AiSpeechCleanupOptions,
  type AnalyzeSpeechCleanupResponse,
  type AudioEvent,
  type ClipWindow,
  type CleanupWord,
  type RuleFillerCategory,
  type RuleSpeechCleanupPauses,
  type SourceRange,
  type SpeechCleanupCategory,
  type SpeechCleanupContext,
  type SpeechCleanupFallbackReason,
  type SpeechCleanupInput,
  type SpeechCleanupProposal,
  type SpeechCleanupProposalItem,
  type SpeechCleanupSettings,
  type TranscriptUtterance,
  type TranscriptWord,
} from "@narriflow/validators";

// The Studio's speech cleanup review (plan D1), as pure state. Both entry points (AI tools and the
// timeline toolbar) open one panel over this one state; the transcript reads the same state to
// strike the words. Nothing here touches the editor document: Apply hands the finalized cuts to
// `applyDetectedCuts`, one undo step. Every choice is re-finalized by Packet 1's
// `finalizeSpeechCleanup`, never by Studio code.

export type CleanupMode = "ai" | "rule";

/**
 * Speech cleanup's evidence from the Studio bootstrap, around the clip as it was opened:
 * - `coverage`: the clip window plus a margin. Outside it nothing below holds, so a trim past it
 *   leaves the added audio unmeasured until the clip is opened again.
 * - `utterances`: the source transcript as the AI analysis reads it (never the edited captions), so
 *   `speechCleanupWords` gives the Studio the same word ids as the server. Null until it completes.
 * - `pauseRanges`, `audioEvents`: null when not measured.
 * - `analysis`: the clip's settled analysis. `current` when it is the saved clip's subject (Analyze
 *   replays it free); otherwise an older window's, kept only to say which cuts it made.
 */
export interface SpeechCleanupSeed {
  readonly coverage: SourceRange;
  readonly utterances: readonly TranscriptUtterance[] | null;
  readonly pauseRanges: readonly SourceRange[] | null;
  readonly audioEvents: readonly AudioEvent[] | null;
  readonly analysis: {
    readonly analysisId: string;
    readonly current: boolean;
    readonly status: "ok" | "nothing";
    readonly items: readonly AiCleanupItem[];
  } | null;
}

/** Whether the bootstrap's evidence reaches the whole window. */
export function coversWindow(coverage: SourceRange, window: ClipWindow): boolean {
  return window.startSec >= coverage.startSec - 1e-6 && window.endSec <= coverage.endSec + 1e-6;
}

export interface RuleCleanupDraft {
  readonly pauses: RuleSpeechCleanupPauses;
  readonly fillers: readonly RuleFillerCategory[];
}

export interface CleanupSettingsDraft {
  readonly mode: CleanupMode;
  readonly ai: AiSpeechCleanupOptions;
  readonly rule: RuleCleanupDraft;
}

/** One AI analysis of the clip, kept for this Studio session (the server caches it for good). */
export interface CleanupAnalysis {
  readonly analysisId: string;
  readonly status: AnalyzeSpeechCleanupResponse["status"];
  readonly fallbackReason: SpeechCleanupFallbackReason | null;
  readonly credits: number;
  readonly cached: boolean;
  readonly items: readonly AiCleanupItem[];
  /** `cleanupSubjectKey` of the clip the analysis read. */
  readonly subject: string;
}

export type AnalyzeFailure =
  | { readonly reason: "credits"; readonly message: string | null }
  | { readonly reason: "save"; readonly message: string | null }
  | { readonly reason: "conflict" }
  /** Another analysis of this clip was still running when the wait ended. */
  | { readonly reason: "busy" }
  | { readonly reason: "transcript" }
  | { readonly reason: "request"; readonly message: string | null };

export type AnalyzeRequest =
  | { readonly status: "idle" }
  /** Pending edits are being saved: the route reads the saved clip. */
  | { readonly status: "saving" }
  | { readonly status: "analyzing" }
  | { readonly status: "failed"; readonly failure: AnalyzeFailure };

/** A choice that differs from an item's starting state. */
export interface CleanupDecision {
  readonly remove: boolean;
  readonly category: SpeechCleanupCategory;
}

/** What an Apply cut, in source seconds. */
export interface AppliedCleanup {
  readonly cuts: readonly SourceRange[];
  readonly removedSec: number;
}

export interface CleanupReviewState {
  readonly settings: CleanupSettingsDraft;
  readonly analysis: CleanupAnalysis | null;
  readonly request: AnalyzeRequest;
  /** Keep / Remove choices by item id, only where they differ from the item's default. */
  readonly decisions: Readonly<Record<string, CleanupDecision>>;
  /** The item under review ("3 of 12"), or null before the first. */
  readonly cursor: string | null;
  /** The last Apply, until the settings change. Shown only while the clip still holds it (`appliedStands`). */
  readonly applied: AppliedCleanup | null;
  /** The AI gave no result, so the review shows Rule-based cleanup; nothing was charged. */
  readonly fallback: SpeechCleanupFallbackReason | null;
}

/**
 * The review a Studio opens with. A settled analysis of the clip as saved (`seeded.analysis.current`)
 * is the session's analysis from the start: Analyze would replay it free, so it is shown as already
 * analyzed. `subject` is the `cleanupSubjectKey` of the clip as opened.
 */
export function initialCleanupReview(seeded: { readonly analysis: SpeechCleanupSeed["analysis"]; readonly subject: string } | null = null): CleanupReviewState {
  const { mode: _mode, ...ai } = defaultAiSpeechCleanup();
  const settled = seeded?.analysis?.current ? seeded.analysis : null;
  return {
    settings: { mode: "ai", ai, rule: { pauses: "balanced", fillers: [...DEFAULT_RULE_FILLER_CATEGORIES] } },
    analysis: settled && {
      analysisId: settled.analysisId,
      status: settled.status,
      fallbackReason: null,
      credits: 0,
      cached: true,
      items: settled.status === "ok" ? settled.items : [],
      subject: seeded!.subject,
    },
    request: { status: "idle" },
    decisions: {},
    cursor: null,
    applied: null,
    fallback: null,
  };
}

export type CleanupReviewAction =
  | { readonly type: "mode"; readonly mode: CleanupMode }
  | { readonly type: "ai"; readonly patch: Partial<AiSpeechCleanupOptions> }
  | { readonly type: "rule-pauses"; readonly pauses: RuleSpeechCleanupPauses }
  | { readonly type: "rule-category"; readonly category: RuleFillerCategory; readonly on: boolean }
  | { readonly type: "analyze-saving" }
  | { readonly type: "analyze-running" }
  | { readonly type: "analyze-failed"; readonly failure: AnalyzeFailure }
  | { readonly type: "analyze-done"; readonly response: AnalyzeSpeechCleanupResponse; readonly subject: string }
  /** Keep (false) or remove (true) items; `defaultRemove` is each item's starting state. */
  | { readonly type: "decide"; readonly items: readonly { readonly id: string; readonly category: SpeechCleanupCategory; readonly defaultRemove: boolean }[]; readonly remove: boolean }
  | { readonly type: "cursor"; readonly id: string | null }
  | ({ readonly type: "applied" } & AppliedCleanup);

const AI_FILLER_KINDS: readonly SpeechCleanupCategory[] = ["hesitation", "discourse_filler", "repeat", "false_start"];

/** Drops the choices made on these categories: their starting state changed under them. */
function clearDecisions(decisions: CleanupReviewState["decisions"], categories: readonly SpeechCleanupCategory[]) {
  const out: Record<string, CleanupDecision> = {};
  for (const [id, decision] of Object.entries(decisions)) if (!categories.includes(decision.category)) out[id] = decision;
  return out;
}

/** A settings change: the choices it overrides go, the applied note goes, the cursor stays. */
function withSettings(state: CleanupReviewState, settings: CleanupSettingsDraft, categories: readonly SpeechCleanupCategory[]): CleanupReviewState {
  return { ...state, settings, decisions: clearDecisions(state.decisions, categories), applied: null };
}

export function cleanupReviewReducer(state: CleanupReviewState, action: CleanupReviewAction): CleanupReviewState {
  switch (action.type) {
    case "mode":
      if (state.settings.mode === action.mode) return state;
      return { ...state, settings: { ...state.settings, mode: action.mode }, cursor: null, applied: null, fallback: action.mode === "ai" ? null : state.fallback };
    case "ai": {
      const ai = { ...state.settings.ai, ...action.patch };
      const categories: SpeechCleanupCategory[] = [];
      if (ai.pauses !== state.settings.ai.pauses) categories.push("pause");
      if (ai.fillers !== state.settings.ai.fillers) categories.push(...AI_FILLER_KINDS);
      if (ai.badTakes !== state.settings.ai.badTakes) categories.push("bad_take");
      if (categories.length === 0) return state;
      return withSettings(state, { ...state.settings, ai }, categories);
    }
    case "rule-pauses":
      if (state.settings.rule.pauses === action.pauses) return state;
      return withSettings(state, { ...state.settings, rule: { ...state.settings.rule, pauses: action.pauses } }, ["pause"]);
    case "rule-category": {
      const { fillers } = state.settings.rule;
      const same = fillers.includes(action.category) === action.on;
      // The same setting still resets the items chosen one by one: a part-chosen type goes to all or none.
      if (same && !Object.values(state.decisions).some((decision) => decision.category === action.category)) return state;
      const next = same ? fillers : action.on ? [...fillers, action.category] : fillers.filter((category) => category !== action.category);
      return withSettings(state, { ...state.settings, rule: { ...state.settings.rule, fillers: next } }, [action.category]);
    }
    case "analyze-saving":
      return { ...state, request: { status: "saving" }, applied: null };
    case "analyze-running":
      return { ...state, request: { status: "analyzing" } };
    case "analyze-failed":
      return { ...state, request: { status: "failed", failure: action.failure } };
    case "analyze-done": {
      const { response } = action;
      const analysis: CleanupAnalysis = {
        analysisId: response.analysisId,
        status: response.status,
        fallbackReason: response.fallbackReason ?? null,
        credits: response.charge.credits,
        cached: response.charge.cached,
        items: response.status === "ok" ? response.items : [],
        subject: action.subject,
      };
      const base = { ...state, analysis, request: { status: "idle" } as const, cursor: null, applied: null };
      if (response.status !== "fallback") return { ...base, decisions: clearDecisions(state.decisions, [...AI_FILLER_KINDS, "bad_take"]), fallback: null };
      // No AI result: the clip gets the Rule-based cleanup generation would give it.
      const rule = ruleFallbackForAi(state.settings.ai);
      return { ...base, settings: { ...state.settings, mode: "rule", rule: { pauses: rule.pauses, fillers: rule.fillers } }, decisions: {}, fallback: analysis.fallbackReason ?? "provider_failed" };
    }
    case "decide": {
      const decisions = { ...state.decisions };
      for (const item of action.items) {
        if (item.defaultRemove === action.remove) delete decisions[item.id];
        else decisions[item.id] = { remove: action.remove, category: item.category };
      }
      return { ...state, decisions, applied: null };
    }
    case "cursor":
      return state.cursor === action.id ? state : { ...state, cursor: action.id };
    case "applied":
      // Applied items are cut now and leave the proposal; the ones kept stay kept.
      return { ...state, cursor: null, applied: { cuts: action.cuts, removedSec: action.removedSec } };
  }
}

// ─── Selectors ───────────────────────────────────────────────────────────────

/** The settings the proposal is built from. */
export function proposalSettings(settings: CleanupSettingsDraft): SpeechCleanupSettings {
  return settings.mode === "ai" ? { mode: "ai", ...settings.ai } : { mode: "rule", pauses: settings.rule.pauses, fillers: [...settings.rule.fillers] };
}

/**
 * What identifies the analysed clip on screen: its window and its words. An analysis is stale once
 * either changed (a trim, a correction); new cuts do not make it stale, finalize keeps them.
 */
export function cleanupSubjectKey(window: ClipWindow, words: readonly Pick<CleanupWord, "text" | "startSec" | "endSec">[]): string {
  let hash = 2166136261;
  const mix = (value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  };
  for (const word of words) mix(`${word.text}\u0000${Math.round(word.startSec * 1000)}\u0000${Math.round(word.endSec * 1000)}\u0001`);
  return `${Math.round(window.startSec * 1000)}-${Math.round(window.endSec * 1000)}-${words.length}-${(hash >>> 0).toString(36)}`;
}

export type AnalysisFreshness = "none" | "fresh" | "stale";

export function analysisFreshness(analysis: CleanupAnalysis | null, subject: string): AnalysisFreshness {
  if (!analysis || analysis.status === "fallback") return "none";
  return analysis.subject === subject ? "fresh" : "stale";
}

/** The AI items the proposal may use: a fresh analysis's, else none (a stale one is never applied). */
export function usableAiItems(analysis: CleanupAnalysis | null, subject: string): readonly AiCleanupItem[] | null {
  return analysisFreshness(analysis, subject) === "fresh" ? analysis!.items : null;
}

/** AI settings that ask the model anything: pauses alone are measured, free and need no analysis. */
export function aiNeedsAnalysis(ai: AiSpeechCleanupOptions): boolean {
  return ai.fillers !== "off" || ai.badTakes;
}

/** Credits an AI analysis of this window costs: one per started minute, from integer milliseconds. */
export function analysisCredits(window: ClipWindow): number {
  return speechCleanupDebitSeconds(Math.max(0, Math.round((window.endSec - window.startSec) * 1000))) / 60;
}

export type CostChip =
  | { readonly kind: "free" }
  | { readonly kind: "credits"; readonly credits: number }
  | { readonly kind: "cached" }
  | { readonly kind: "refused" };

/** The chip beside Analyze. */
export function costChip(state: CleanupReviewState, subject: string, window: ClipWindow): CostChip {
  if (state.request.status === "failed" && state.request.failure.reason === "credits") return { kind: "refused" };
  if (!aiNeedsAnalysis(state.settings.ai)) return { kind: "free" };
  if (analysisFreshness(state.analysis, subject) === "fresh") return { kind: "cached" };
  return { kind: "credits", credits: analysisCredits(window) };
}

const FILLER_LEVEL_NAMES = { light: "Light", balanced: "Balanced" } as const;

/**
 * What the review says when the chosen settings leave nothing to clean. With a fresh analysis
 * (`items`) it names the level and, when other settings would find something, where: "Nothing to
 * clean at Light" / "4 suggestions at Balanced." `items` is null without a fresh analysis.
 */
export function emptyCleanupCopy(settings: CleanupSettingsDraft, items: readonly AiCleanupItem[] | null): { title: string; detail: string } {
  if (settings.mode === "rule") return { title: "Nothing to clean", detail: "Nothing matches these settings. Try a shorter pause or more filler words." };
  const { fillers, badTakes } = settings.ai;
  if (!items) return { title: "Nothing to clean", detail: "No pauses, fillers or bad takes to remove at these levels." };
  const title = fillers === "off" ? "Nothing to clean at these settings" : `Nothing to clean at ${FILLER_LEVEL_NAMES[fillers]}`;
  if (items.length === 0) return { title, detail: "The analysis found no fillers, false starts or bad takes in this clip." };
  const others = [
    ...(fillers === "off" ? [{ fillers: "light" as const, badTakes, where: "at Light" }] : []),
    ...(fillers !== "balanced" ? [{ fillers: "balanced" as const, badTakes, where: "at Balanced" }] : []),
    ...(badTakes ? [] : [
      { fillers, badTakes: true, where: "with bad takes on" },
      ...(fillers !== "balanced" ? [{ fillers: "balanced" as const, badTakes: true, where: "at Balanced with bad takes on" }] : []),
    ]),
  ];
  for (const other of others) {
    const count = aiItemsForLevel(items, other).length;
    if (count > 0) return { title, detail: `${count} ${count === 1 ? "suggestion" : "suggestions"} ${other.where}.` };
  }
  return { title, detail: "No pauses, fillers or bad takes to remove at these levels." };
}

/** `evidence.utterances` are the source utterances (`SpeechCleanupSeed.utterances`): the proposal
 *  maps AI items onto their words by time and text (`resolveAiCleanupItems`), as the server does. */
export function proposalInput(
  state: Pick<CleanupReviewState, "settings" | "analysis">,
  evidence: Omit<SpeechCleanupInput, "settings" | "aiItems">,
  subject: string,
): SpeechCleanupInput {
  const settings = proposalSettings(state.settings);
  return { ...evidence, settings, aiItems: settings.mode === "ai" ? usableAiItems(state.analysis, subject) : null };
}

/** Whether an item is chosen for removal: its default unless the person chose otherwise. */
export function isRemoved(item: Pick<SpeechCleanupProposalItem, "id" | "selected">, decisions: CleanupReviewState["decisions"]): boolean {
  return decisions[item.id]?.remove ?? item.selected;
}

export function removedItemIds(proposal: Pick<SpeechCleanupProposal, "items">, decisions: CleanupReviewState["decisions"]): Set<string> {
  return new Set(proposal.items.filter((item) => isRemoved(item, decisions)).map((item) => item.id));
}

export interface CleanupSummary {
  readonly cuts: readonly SourceRange[];
  /** Seconds the cuts take off the clip as it plays now. */
  readonly removedSec: number;
  /** Share of the clip's current edited duration, 0–100. */
  readonly percent: number;
  readonly removedItems: number;
  readonly totalItems: number;
  /** The editor's cut limit dropped the shortest pauses. */
  readonly truncated: boolean;
  /** The AI items' cuts would take over 30% of the clip, so every AI item is left out. */
  readonly aiOverLimit: boolean;
  /** Bad takes left out: their later take is removed too. */
  readonly skippedItemIds: readonly string[];
}

/** The finalized plan for the current choices: what Apply dispatches and Preview plays. */
export function cleanupSummary(proposal: SpeechCleanupProposal, removed: ReadonlySet<string>): CleanupSummary {
  const { cuts, removedSec, truncated, aiOverLimit, skippedItemIds } = finalizeSpeechCleanup(proposal, removed);
  const { existing, input } = proposal.context;
  const before = buildClipCutPlan(existing, input.window).editedDurationSec;
  return {
    cuts,
    removedSec,
    percent: before > 0 ? (removedSec / before) * 100 : 0,
    removedItems: removed.size,
    totalItems: proposal.items.length,
    truncated,
    aiOverLimit,
    skippedItemIds,
  };
}

/** "−14.2 s (−12%) · 23 cuts" */
export function summaryLine(summary: Pick<CleanupSummary, "removedSec" | "percent" | "cuts">): string {
  const cuts = summary.cuts.length;
  return `−${summary.removedSec.toFixed(1)} s (−${Math.round(summary.percent)}%) · ${cuts} ${cuts === 1 ? "cut" : "cuts"}`;
}

// ─── Categories ──────────────────────────────────────────────────────────────

export interface CategoryStyle {
  readonly label: string;
  /** A Chakra palette color; every label also names the category, so color is never the only cue. */
  readonly color: string;
}

export const CATEGORY_STYLES: Readonly<Record<SpeechCleanupCategory, CategoryStyle>> = {
  pause: { label: "Pause", color: "cyan.300" },
  hesitation: { label: "Hesitation", color: "yellow.300" },
  stutter: { label: "Stutter", color: "orange.300" },
  stutter_content: { label: "Repeated word", color: "orange.200" },
  you_know: { label: "You know", color: "pink.300" },
  i_mean: { label: "I mean", color: "pink.300" },
  kind_of_sort_of: { label: "Kind of / sort of", color: "pink.300" },
  like: { label: "Like", color: "pink.300" },
  yeah: { label: "Yeah", color: "pink.300" },
  discourse_filler: { label: "Filler phrase", color: "pink.300" },
  repeat: { label: "Repeat", color: "orange.300" },
  false_start: { label: "False start", color: "purple.300" },
  bad_take: { label: "Bad take", color: "red.300" },
};

const CATEGORY_ORDER: readonly SpeechCleanupCategory[] = [
  "pause",
  "hesitation",
  "stutter",
  "stutter_content",
  "repeat",
  "false_start",
  "discourse_filler",
  "you_know",
  "i_mean",
  "kind_of_sort_of",
  "like",
  "yeah",
  "bad_take",
];

export interface CategoryRow {
  readonly category: SpeechCleanupCategory;
  readonly total: number;
  readonly removed: number;
}

/** One row per category the proposal holds, in a fixed order, with how many are removed. */
export function categoryRows(proposal: Pick<SpeechCleanupProposal, "items">, removed: ReadonlySet<string>): CategoryRow[] {
  const rows = new Map<SpeechCleanupCategory, { total: number; removed: number }>();
  for (const item of proposal.items) {
    const row = rows.get(item.category) ?? { total: 0, removed: 0 };
    row.total += 1;
    if (removed.has(item.id)) row.removed += 1;
    rows.set(item.category, row);
  }
  return CATEGORY_ORDER.flatMap((category) => {
    const row = rows.get(category);
    return row ? [{ category, ...row }] : [];
  });
}

/** Whether a type's items are all removed, none, or some of them (a checkbox's three states). */
export function categoryChoice(row: Pick<CategoryRow, "total" | "removed">): boolean | "mixed" {
  if (row.removed === 0) return false;
  return row.removed === row.total ? true : "mixed";
}

/** Whether the clip still holds every cut the last Apply made: false once it is undone. */
export function appliedStands(applied: AppliedCleanup, deletedRanges: readonly SourceRange[]): boolean {
  return applied.cuts.every((cut) =>
    deletedRanges.some((range) => range.startSec <= cut.startSec + APPLIED_BOUND_TOLERANCE_SEC && range.endSec >= cut.endSec - APPLIED_BOUND_TOLERANCE_SEC),
  );
}

/** How far a deleted range's bounds may sit from an item's own cut and still be that cut. */
const APPLIED_BOUND_TOLERANCE_SEC = 0.05;

/**
 * The cuts an AI analysis already made, by category (applied at generation or by an earlier Apply).
 * An item counts only when one of the clip's deletions is the item's own finalized cut, within 50 ms
 * at each end: a deletion made by hand that merely covers the item is the person's, not AI cleanup's.
 * Such items are not proposals; the proposal leaves them out. Items are told apart by kind and time,
 * so a seeded and a session analysis count once.
 */
export function appliedCategoryRows(items: readonly AiCleanupItem[], context: SpeechCleanupContext): { category: SpeechCleanupCategory; count: number }[] {
  const deleted = context.existing;
  // The item's cut as the finalizer makes it alone, before any deletion.
  const fresh: SpeechCleanupContext = { ...context, existing: [], input: { ...context.input, existingDeleted: [] } };
  const near = (a: number, b: number) => Math.abs(a - b) <= APPLIED_BOUND_TOLERANCE_SEC + 1e-6;
  const counts = new Map<SpeechCleanupCategory, number>();
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = `${item.kind}:${Math.round(item.startSec * 1000)}:${Math.round(item.endSec * 1000)}`;
    if (seen.has(key) || item.endSec <= item.startSec) return false;
    seen.add(key);
    return true;
  });
  for (const { item, wordIds } of resolveAiCleanupItems(context.words, unique).resolved) {
    const own: SpeechCleanupProposalItem = { id: item.id, category: item.kind, source: "ai", wordIds, startSec: item.startSec, endSec: item.endSec, text: item.text, selected: true };
    const { cuts } = finalizeSpeechCleanup({ items: [own], context: fresh }, [own.id]);
    if (cuts.length > 0 && cuts.every((cut) => deleted.some((range) => near(range.startSec, cut.startSec) && near(range.endSec, cut.endSec)))) {
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
  }
  return CATEGORY_ORDER.flatMap((category) => {
    const count = counts.get(category);
    return count ? [{ category, count }] : [];
  });
}

/**
 * Sends `request` and, while the answer is `speech_cleanup_in_progress` (another tab or a reload is
 * analyzing this clip), waits as told and asks again until `budgetMs` has passed: the running
 * analysis settles within one provider budget, and the next ask then replays its result free.
 * Past the budget the last refusal is thrown.
 */
export async function pollWhileInProgress<T>(
  request: () => Promise<T>,
  options: {
    readonly inProgress: (error: unknown) => boolean;
    readonly retryDelayMs: (error: unknown) => number;
    readonly budgetMs: number;
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
  },
): Promise<T> {
  const deadline = options.now() + options.budgetMs;
  for (;;) {
    try {
      return await request();
    } catch (error) {
      if (!options.inProgress(error)) throw error;
      const wait = Math.min(options.retryDelayMs(error), deadline - options.now());
      if (wait <= 0) throw error;
      await options.sleep(wait);
    }
  }
}

/** Rule-based word categories to offer: the defaults always; the rest once the clip has one. */
export function ruleCategoryOptions(counts: ReadonlyMap<SpeechCleanupCategory, number>): RuleFillerCategory[] {
  const all: readonly RuleFillerCategory[] = ["hesitation", "stutter", "stutter_content", "you_know", "i_mean", "kind_of_sort_of", "like", "yeah"];
  return all.filter((category) => DEFAULT_RULE_FILLER_CATEGORIES.includes(category) || (counts.get(category) ?? 0) > 0);
}

// ─── Navigation ──────────────────────────────────────────────────────────────

/** The item under review: the cursor's, or the first one. */
export function currentItem(proposal: Pick<SpeechCleanupProposal, "items">, cursor: string | null): { item: SpeechCleanupProposalItem; index: number } | null {
  if (proposal.items.length === 0) return null;
  const index = cursor === null ? -1 : proposal.items.findIndex((item) => item.id === cursor);
  return index >= 0 ? { item: proposal.items[index]!, index } : { item: proposal.items[0]!, index: 0 };
}

/** The item `step` places on (wrapping), as a cursor id. */
export function stepCursor(proposal: Pick<SpeechCleanupProposal, "items">, cursor: string | null, step: 1 | -1): string | null {
  const total = proposal.items.length;
  if (total === 0) return null;
  const current = currentItem(proposal, cursor);
  if (cursor === null || !current || current.item.id !== cursor) return proposal.items[step === 1 ? 0 : total - 1]!.id;
  return proposal.items[(current.index + step + total) % total]!.id;
}

export type ReviewKeyAction = "next" | "previous" | "keep" | "remove";

/**
 * The review's keys, while it is open: J / K move, Enter keeps, X removes. Space stays play/pause.
 * Call after `keyBelongsToTarget`, so typing and a focused button keep their keys.
 */
export function reviewKeyAction(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): ReviewKeyAction | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  switch (event.key) {
    case "j":
    case "J":
      return "next";
    case "k":
    case "K":
      return "previous";
    case "Enter":
      return "keep";
    case "x":
    case "X":
      return "remove";
    default:
      return null;
  }
}

// ─── Copy ────────────────────────────────────────────────────────────────────

/** "1.9 s → 0.3 s": a pause as it is, and what the cut leaves of it. */
export function pauseChipLabel(item: Pick<SpeechCleanupProposalItem, "startSec" | "endSec" | "gapSec">): string {
  const gap = item.gapSec ?? item.endSec - item.startSec;
  const left = Math.max(0, gap - (item.endSec - item.startSec));
  return `${gap.toFixed(1)} s → ${left.toFixed(1)} s`;
}

export const FALLBACK_COPY: Readonly<Record<SpeechCleanupFallbackReason, string>> = {
  too_long: "This clip is too long for AI cleanup.",
  over_limit: "The AI wanted to cut too much of this clip, so it wasn't used.",
  invalid_response: "AI cleanup isn't available right now.",
  provider_failed: "AI cleanup isn't available right now.",
  timeout: "AI cleanup took too long.",
};

// ─── The review transcript ───────────────────────────────────────────────────

export type ReviewToken =
  | { readonly kind: "word"; readonly word: TranscriptWord; readonly cut: boolean }
  | { readonly kind: "item"; readonly item: SpeechCleanupProposalItem; readonly words: readonly TranscriptWord[] }
  | { readonly kind: "pause"; readonly item: SpeechCleanupProposalItem };

export interface ReviewParagraph {
  readonly key: string;
  readonly text: string;
  readonly tokens: readonly ReviewToken[];
}

const PAUSE_PLACE_SLACK_SEC = 0.05;

/**
 * The proposal's words as paragraphs (one per utterance), with each word item's words grouped into
 * one mark and each pause placed before the first word after it.
 */
export function reviewParagraphs(proposal: Pick<SpeechCleanupProposal, "items" | "context">): ReviewParagraph[] {
  const { words, existing, input } = proposal.context;
  const idOf = new Map(words.map((word) => [word.source, word.id]));
  const itemOfWord = new Map<number, SpeechCleanupProposalItem>();
  const pauses: SpeechCleanupProposalItem[] = [];
  for (const item of proposal.items) {
    if (item.category === "pause") pauses.push(item);
    else for (const id of item.wordIds) itemOfWord.set(id, item);
  }
  // A pause goes before the first word that starts at or after its end; trailing ones close the text.
  const pausesBefore = new Map<number, SpeechCleanupProposalItem[]>();
  const trailing: SpeechCleanupProposalItem[] = [];
  for (const pause of pauses) {
    const next = words.find((word) => word.startSec >= pause.endSec - PAUSE_PLACE_SLACK_SEC);
    if (!next) trailing.push(pause);
    else pausesBefore.set(next.id, [...(pausesBefore.get(next.id) ?? []), pause]);
  }
  const isCut = (word: TranscriptWord) => existing.some((range) => range.startSec <= word.startSec + 1e-6 && range.endSec >= word.endSec - 1e-6);

  const paragraphs: ReviewParagraph[] = [];
  input.utterances.forEach((utterance, index) => {
    const tokens: ReviewToken[] = [];
    for (const word of utterance.words) {
      const id = idOf.get(word);
      if (id === undefined) continue;
      for (const pause of pausesBefore.get(id) ?? []) tokens.push({ kind: "pause", item: pause });
      const item = itemOfWord.get(id);
      const last = tokens.at(-1);
      if (item && last?.kind === "item" && last.item === item) {
        tokens[tokens.length - 1] = { ...last, words: [...last.words, word] };
      } else if (item) {
        tokens.push({ kind: "item", item, words: [word] });
      } else {
        tokens.push({ kind: "word", word, cut: isCut(word) });
      }
    }
    if (tokens.length > 0) paragraphs.push({ key: `u-${utterance.index ?? index}`, text: utterance.text, tokens });
  });
  if (trailing.length > 0) {
    const last = paragraphs.at(-1);
    const tokens = trailing.map((item) => ({ kind: "pause" as const, item }));
    if (last) paragraphs[paragraphs.length - 1] = { ...last, tokens: [...last.tokens, ...tokens] };
    else paragraphs.push({ key: "pauses", text: "", tokens });
  }
  return paragraphs;
}

