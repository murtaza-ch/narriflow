import { CLIP_EDITOR_REQUEST_VERSION, clipEditorSystemPrompt } from "./clip-editor-pass";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_USER_TEMPLATE } from "./clip-editor-prompt";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip, proposerSystemPrompt, type RawDetectedClip } from "./clip-selection-policy";
import { searchedClipLengths } from "./clip-selection-plan";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { clipLengthFamilies, clipLengthPolicy, clipSelectionEditorResultSchema, clipSelectionInputSchema, clipSelectionResultSchema, clipDetectionLlmResponseSchema, type ClipLengthFamily, type ClipLengthRange, type ClipSelectionEditorResult, type ClipSelectionInput, type ClipSelectionParent, type ClipSelectionResultBinding } from "@narriflow/validators";

/** Keys are sorted so JSONB's object order cannot change immutable byte identity. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonical(item ?? null)).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function clipSelectionBytesHash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function encode(value: unknown, maximum: number) {
  const bytes = new TextEncoder().encode(canonical(value));
  if (!bytes.byteLength || bytes.byteLength > maximum) throw new Error("Selection object byte limit exceeded");
  return { bytes, sha256: await clipSelectionBytesHash(bytes), byteLength: bytes.byteLength };
}
async function decode(bytes: Uint8Array, reference: { sha256: string; byteLength: number }, maximum: number): Promise<unknown> {
  if (!bytes.byteLength || bytes.byteLength > maximum || bytes.byteLength !== reference.byteLength || await clipSelectionBytesHash(bytes) !== reference.sha256) throw new Error("Selection object checksum mismatch");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
const schemaHash = (schema: unknown) => clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(schema)));
/** The proposer's and the editor's prompts, one set per family the searched clip lengths use, with the schemas and the request
 * builder: what the running code freezes into a capsule, apart from the models. */
export async function clipSelectionContract(ranges: readonly ClipLengthRange[]): Promise<
  Pick<ClipSelectionInput, "systemPrompts" | "responseSchemaHash"> & { editorPass: Omit<ClipSelectionInput["editorPass"], "provider"> }
> {
  const systemPrompts = Object.fromEntries(clipLengthFamilies(ranges).map(({ family, ranges: own }) => {
    const target = { family, lengthPolicy: clipLengthPolicy(own) };
    return [family, { proposer: proposerSystemPrompt(target), editor: clipEditorSystemPrompt(target) }];
  }));
  return { systemPrompts, responseSchemaHash: await schemaHash(CLIP_DETECTION_JSON_SCHEMA),
    editorPass: { userTemplate: CLIP_EDITOR_USER_TEMPLATE, requestVersion: CLIP_EDITOR_REQUEST_VERSION,
      responseSchemaHash: await schemaHash(CLIP_EDITOR_JSON_SCHEMA) } };
}
/** A capsule frozen under other prompts, schemas or request builder is not answered by this code. */
export async function clipSelectionContractMatches({ systemPrompts, responseSchemaHash, editorPass, planning }: ClipSelectionInput): Promise<boolean> {
  const { provider: _, ...frozen } = editorPass;
  return canonical({ systemPrompts, responseSchemaHash, editorPass: frozen }) === canonical(await clipSelectionContract(searchedClipLengths(planning)));
}

/** The prompts a capsule froze for one search. A capsule freezes every family its lengths use, so a missing one is a defect. */
export function clipSelectionPrompts({ systemPrompts }: Pick<ClipSelectionInput, "systemPrompts">, family: ClipLengthFamily) {
  const prompts = systemPrompts[family];
  if (!prompts) throw new Error("Selection contract mismatch");
  return prompts;
}

const invalidProposerResult = () => new WorkflowFailure("selection_proposer_result_invalid", "retryable", "The proposer's answer could not be used");

export function encodeClipSelectionInput(input: ClipSelectionInput) { return encode(clipSelectionInputSchema.parse(input), 16_777_216); }
export async function decodeClipSelectionInput(bytes: Uint8Array, reference: { sha256: string; byteLength: number }, parent: ClipSelectionParent): Promise<ClipSelectionInput> {
  const value = clipSelectionInputSchema.parse(await decode(bytes, reference, 16_777_216));
  if (value.parent.id !== parent.id || value.parent.projectId !== parent.projectId || value.parent.generation !== parent.generation || value.parent.deploymentEpoch !== parent.deploymentEpoch || value.parent.inputHash !== parent.inputHash) throw new Error("Selection input lineage mismatch");
  return value;
}
export async function clipSelectionWindowInputHash(input: { selectionHash: string; windowIndex: number; startSec: number; endSec: number }): Promise<string> {
  return clipSelectionBytesHash(new TextEncoder().encode(canonical(input)));
}

/** Preserve the detector's individual-clip salvage and lenient raw cue contract. Only an explicitly empty list says the
 * window holds nothing: an answer without a list, or whose items are all unusable, is a failed attempt. `usable` adds what
 * only the transcript can tell about a moment. */
export async function encodeClipSelectionResult(binding: ClipSelectionResultBinding, content: string, metadata: { tokensUsed: number; providerRequestId: string | null },
  usable: (clip: RawDetectedClip) => boolean = () => true) {
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { throw invalidProposerResult(); }
  const items = parsed && typeof parsed === "object" && "clips" in parsed ? parsed.clips : null;
  if (!Array.isArray(items)) throw invalidProposerResult();
  const clips = items.flatMap(raw => {
    const clip = clipDetectionLlmResponseSchema.shape.clips.element.safeParse(raw);
    return clip.success ? [clip.data] : [];
  });
  if (items.length && !clips.some(raw => { const clip = normalizeLlmClip(raw); return clip !== null && usable(clip); })) throw invalidProposerResult();
  return encode(clipSelectionResultSchema.parse({ version: 1, ...binding, tokensUsed: metadata.tokensUsed, providerRequestId: metadata.providerRequestId, clips }), 1_048_576);
}
export async function decodeClipSelectionResult(bytes: Uint8Array, reference: { sha256: string; byteLength: number }, binding: ClipSelectionResultBinding) {
  const value = clipSelectionResultSchema.parse(await decode(bytes, reference, 1_048_576));
  if (value.parentId !== binding.parentId || value.parentGeneration !== binding.parentGeneration || value.selectionHash !== binding.selectionHash || value.windowIndex !== binding.windowIndex) throw new Error("Selection result lineage mismatch");
  return value;
}

export type ClipSelectionEditorResultBinding = Pick<ClipSelectionEditorResult, "parentId" | "parentGeneration" | "selectionHash" | "windowIndex" | "proposerResultHash" | "requestVersion">;

/** One editor row's input: its slot (`windowCount + s`) and the `resultHash` of the proposer row in slot `s`,
 * whose candidates are the only ones it reads. */
export async function clipSelectionEditorInputHash({ selectionHash, windowIndex, proposerResultHash, requestVersion }: Pick<ClipSelectionEditorResultBinding, "selectionHash" | "windowIndex" | "proposerResultHash" | "requestVersion">): Promise<string> {
  return clipSelectionBytesHash(new TextEncoder().encode(canonical({ selectionHash, windowIndex, proposerResultHash, requestVersion })));
}
export async function encodeClipSelectionEditorResult(result: ClipSelectionEditorResult) {
  return encode(clipSelectionEditorResultSchema.parse(result), 1_048_576);
}
export async function decodeClipSelectionEditorResult(bytes: Uint8Array, reference: { sha256: string; byteLength: number }, binding: ClipSelectionEditorResultBinding): Promise<ClipSelectionEditorResult> {
  const value = clipSelectionEditorResultSchema.parse(await decode(bytes, reference, 1_048_576));
  if (value.parentId !== binding.parentId || value.parentGeneration !== binding.parentGeneration || value.selectionHash !== binding.selectionHash || value.requestVersion !== binding.requestVersion ||
    value.windowIndex !== binding.windowIndex || value.proposerResultHash !== binding.proposerResultHash) throw new Error("Selection result lineage mismatch");
  return value;
}
