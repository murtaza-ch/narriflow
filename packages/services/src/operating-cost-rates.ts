/** Unit prices behind the cost and margin metrics in `platform-metrics.ts`.
 * Every figure names its source. Update a rate when its provider changes it, and
 * enter each provider's invoice once a month so estimates scale to what was billed. */

/** Modal Functions list price, checked 2026-12-20 at https://modal.com/pricing.
 * A physical core is 2 vCPUs. Modal bills the higher of the request and the use. */
export const MODAL_CPU_CORE_SECOND_USD = 0.0000131;
export const MODAL_MEMORY_GIB_SECOND_USD = 0.00000222;

const lean = { cores: 2, memoryGib: 4 };
/** Render containers request 2 cores and 2 GiB and burst to 8 and 8. Measured on
 * 2026-12-17 (`apps/media/modal_app.py`): 38% less wall time and a 33% smaller bill
 * than a fixed 4 core / 8 GiB container, so a second bills about 1.08 of that size. */
const render = { cores: 4 * 1.08, memoryGib: 8 * 1.08 };

/** Billed size per Execution Attempt function, from the resources in `apps/media/modal_app.py`.
 * `stt` and `clip_selection_window` run outside Modal and cost nothing here. */
export const MODAL_FUNCTION_SIZES: Readonly<Record<string, { cores: number; memoryGib: number }>> = {
  fetch_source: lean, pin_source: lean, probe_extract: lean, thumbnail: lean, asset_validation: lean,
  outbound_delivery: lean, publication: lean, export_bundle: lean, dub_mix: lean, generated_image: lean,
  prepare_clip: render, render_group: render, editor_package: render,
};

export function modalUsdPerSecond(functionName: string): number {
  const size = MODAL_FUNCTION_SIZES[functionName];
  return size ? size.cores * MODAL_CPU_CORE_SECOND_USD + size.memoryGib * MODAL_MEMORY_GIB_SECOND_USD : 0;
}

/** ElevenLabs Scribe list price per hour of audio, ADR 0018 and https://elevenlabs.io/pricing/api. */
export const TRANSCRIPTION_USD_PER_HOUR = 0.2;

/** `modal` and `transcription` scale their estimates; the rest are shared costs split per rendered clip. */
export type CostProvider = "modal" | "transcription" | "neon" | "r2" | "cloudflare" | "openai";
export interface ProviderInvoice { provider: CostProvider; /** UTC calendar month, `YYYY-MM`. */ month: string; usd: number; }

/** The owner enters last month's invoice totals here, one row per provider. Leave a
 * provider out and its cost is the estimate alone (or nothing, for a shared cost). */
export const PROVIDER_INVOICES: readonly ProviderInvoice[] = [];
