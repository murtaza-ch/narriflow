import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { clipView, clock, uploadView, progressView, confirmationView, record, text, fileSize } from "./views";
import { waitForUploadAcceptance, notifyUploadAcceptance } from "./upload-progress";
import { isStaleProgressReplay, narriflowProgressRequest, progressIsLive, progressOutcomeRequest, progressRefreshDelayMs } from "./progress";
import { ActionRefused, actionRefusal, createPublicationDecision, isPublicationDeclined } from "./publication-decision";

const app = new App({ name: "Narriflow", version: "2.0.0" });
let view = document.body.dataset.view;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const details = document.querySelector<HTMLDivElement>("#details")!;
const action = document.querySelector<HTMLButtonElement>("#action")!;
const secondary = document.querySelector<HTMLButtonElement>("#secondary")!;
let file: HTMLInputElement | null = null;
const title = document.querySelector<HTMLHeadingElement>("#title")!;
const badge = document.querySelector<HTMLSpanElement>("#badge")!;
let hasResult = false;
const progress = document.querySelector<HTMLProgressElement>("#progress")!;
let payload: Record<string, unknown> = {};
let metadata: Record<string, unknown> = {};
let arguments_: Record<string, unknown> = {};
let uploadContext: Record<string, unknown> = {};
let busy = false;
let progressTimer: ReturnType<typeof setTimeout> | undefined;
let progressAttempt = 0;
let outcome: Record<string, unknown> = {};
let outcomeFor = "";
let barPercent = 0;
const exportChoice = { aspectRatio: "9:16", resolution: "1080p" };
let exportKey: string | undefined;
let postPreviewUrl = "";
let postPreviewFor = "";
const footer = action.parentElement!;
const publicationDecision = createPublicationDecision();
let publicationReceipt: unknown;

function setStatus(message: string, error = false) {
  status.textContent = message;
  status.dataset.tone = error ? "error" : "info";
}
function uploadAccepted() { return record(metadata.uploadTransfer).outcome === "queued_for_ingest"; }
function syncControls() {
  action.disabled = busy || !hasResult || view === "upload" && !uploadAccepted() && !file?.files?.length;
  secondary.disabled = busy || !hasResult;
  if (file) file.disabled = busy;
  if (view === "upload") action.textContent = uploadAccepted() ? "Open project" : busy ? "Uploading…" : "Upload and generate clips";
  if (view === "clip-review") { action.textContent = busy ? "Starting export…" : "Export clip"; secondary.hidden = true; }
  if (view === "progress") syncProgressAction();
  renderPublicationDecision();
}
function updateFileSelection() {
  const selected = file?.files?.[0];
  const picker = document.querySelector<HTMLElement>("#file-picker");
  if (picker) picker.dataset.selected = String(Boolean(selected));
  const name = document.querySelector("#file-name");
  const description = document.querySelector("#file-description");
  if (name) name.textContent = selected?.name || "Choose a file or drop it here";
  if (description) description.textContent = selected ? `${fileSize(selected.size)} / Ready to upload` : "Video or audio from your device";
  setStatus("");
  syncControls();
}
/** Cards follow live status by themselves, so the main button is the next useful
 * step: nothing while work runs, then the result. Manual refresh is the fallback. */
function syncProgressAction() {
  const files = Array.isArray(outcome.variants) ? outcome.variants : [];
  const clips = Array.isArray(outcome.items) ? outcome.items : [];
  const live = progressIsLive(payload);
  const stalled = live && progressRefreshDelayMs(progressAttempt) === null;
  action.hidden = !stalled && !files.length && !clips.length;
  action.textContent = stalled ? "Refresh progress" : files.length ? "Download" : "Review clips";
}
function render(result: { structuredContent?: unknown; _meta?: Record<string, unknown>; isError?: boolean }) {
  const structured = record(result.structuredContent);
  if (result.isError) throw new Error(text(record(structured.data).message) || "Narriflow could not complete this action. Open Narriflow to review the request.");
  payload = record(structured.data ?? structured);
  metadata = record(result._meta);
  if (metadata.uploadContext) uploadContext = record(metadata.uploadContext);
  paint();
}
function paint() {
  const rendered = view === "clip-review" ? clipView(payload, exportChoice) : view === "upload" ? uploadView({ ...payload, outcome: record(metadata.uploadTransfer).outcome }, uploadContext) : view === "publication-confirmation" ? confirmationView(payload, app.getHostContext()?.locale) : progressView(payload, outcome);
  title.textContent = rendered.title;
  badge.textContent = rendered.badge;
  document.body.dataset.tone = rendered.tone ?? "";
  footer.prepend(action); // The clip card docks it; it must survive the rebuild below.
  details.innerHTML = rendered.html;
  details.querySelector("[data-dock]")?.append(action);
  bindCard();
  details.querySelector("#open-result")?.addEventListener("click", () => { void openLink(); });
  details.querySelector("#review-export")?.addEventListener("click", async () => {
    const intent = record(payload.intent);
    const appOrigin = document.body.dataset.appOrigin;
    if (appOrigin && intent.projectId && intent.clipId && intent.clipExportId) {
      const url = `${appOrigin}/projects/${encodeURIComponent(text(intent.projectId))}/clips/${encodeURIComponent(text(intent.clipId))}/exports/${encodeURIComponent(text(intent.clipExportId))}`;
      try { await app.openLink({ url }); } catch { setStatus("Open Narriflow to preview the selected export.", true); }
    }
  });
  file = details.querySelector<HTMLInputElement>("#file");
  file?.addEventListener("change", updateFileSelection);
  const picker = details.querySelector<HTMLElement>("#file-picker");
  picker?.addEventListener("dragover", (event) => { event.preventDefault(); picker.dataset.dragging = "true"; });
  picker?.addEventListener("dragleave", () => { picker.dataset.dragging = "false"; });
  picker?.addEventListener("drop", (event) => {
    event.preventDefault(); picker.dataset.dragging = "false";
    if (!busy && file && event.dataTransfer?.files.length) { file.files = event.dataTransfer.files; updateFileSelection(); }
  });
  const previewUrl = text(metadata.previewMediaUrl);
  const stage = details.querySelector("#preview");
  if (view === "clip-review" && previewUrl && stage) {
    const previewStart = Number(metadata.previewStartSec ?? 0);
    const source = record(payload.clip);
    mountPlayer(stage, { url: previewUrl, label: "Selected clip preview", start: Math.max(0, Number(source.startSec) - previewStart), end: Number(source.endSec) - previewStart });
  }
  const postStage = details.querySelector("#post-preview");
  if (postStage && postPreviewUrl) mountPlayer(postStage, { url: postPreviewUrl, label: "The export this post will publish" });
  if (view === "publication-confirmation") void loadPostPreview();
  hasResult = true;
  setStatus("");
  syncControls();
}

/** The markup is rebuilt on each read, so interactions bind here and the bar
 * resumes from its last width instead of restarting. */
function bindCard() {
  const fill = details.querySelector<HTMLElement>("[data-percent]");
  if (fill) {
    const target = Number(fill.dataset.percent);
    fill.style.width = `${barPercent}%`;
    void fill.offsetWidth;
    fill.style.width = `${target}%`;
    barPercent = target;
  }
  for (const button of details.querySelectorAll<HTMLButtonElement>("[data-segment]")) button.addEventListener("click", () => {
    const name = button.dataset.segment as keyof typeof exportChoice;
    exportChoice[name] = button.dataset.value ?? exportChoice[name];
    exportKey = undefined;
    for (const peer of details.querySelectorAll<HTMLButtonElement>(`[data-segment="${name}"]`)) peer.setAttribute("aria-pressed", String(peer === button));
  });
  for (const tab of details.querySelectorAll<HTMLButtonElement>("[data-tab]")) tab.addEventListener("click", () => {
    for (const peer of details.querySelectorAll<HTMLButtonElement>("[data-tab]")) peer.setAttribute("aria-selected", String(peer === tab));
    for (const panel of details.querySelectorAll<HTMLElement>("[data-panel]")) panel.hidden = panel.dataset.panel !== tab.dataset.tab;
  });
  for (const button of details.querySelectorAll<HTMLButtonElement>("[data-download]")) button.addEventListener("click", () => { void downloadFile(Number(button.dataset.download)); });
  for (const button of details.querySelectorAll<HTMLButtonElement>("[data-open-clip]")) button.addEventListener("click", () => {
    const clip = record((outcome.items as unknown[])[Number(button.dataset.openClip)]);
    if (clip.reviewUrl) void app.openLink({ url: text(clip.reviewUrl) });
  });
  const slot = details.querySelector("#result-video");
  const file = record(Array.isArray(outcome.variants) ? outcome.variants[0] : null);
  if (slot && file.downloadUrl) mountPlayer(slot, { url: text(file.downloadUrl), label: "Exported clip" });
}

/** One player for every card: play, a thin playhead, and the time left. */
function mountPlayer(host: Element, source: { url: string; label: string; start?: number; end?: number }) {
  const video = document.createElement("video");
  video.preload = "metadata";
  video.playsInline = true;
  video.src = source.url;
  video.setAttribute("aria-label", source.label);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "play";
  toggle.setAttribute("aria-label", "Play");
  toggle.innerHTML = '<svg class="play-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.5 5.6c0-.8.9-1.3 1.6-.9l10 6.4c.6.4.6 1.3 0 1.7l-10 6.4c-.7.4-1.6-.1-1.6-.9z"/></svg><svg class="pause-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>';
  const rail = document.createElement("div");
  rail.className = "rail";
  const fill = rail.appendChild(document.createElement("i"));
  const time = document.createElement("span");
  time.className = "time";
  const start = Number.isFinite(source.start) ? source.start! : 0;
  const end = () => Number.isFinite(source.end) && source.end! > start ? source.end! : video.duration;
  const show = () => {
    const length = end() - start;
    if (!(length > 0)) return;
    fill.style.width = `${Math.min(100, Math.max(0, (video.currentTime - start) / length * 100))}%`;
    time.textContent = clock(end() - Math.max(start, video.currentTime));
  };
  const flip = () => { if (video.paused) void video.play(); else video.pause(); };
  video.addEventListener("loadedmetadata", () => { video.currentTime = Math.min(start, video.duration || start); show(); });
  video.addEventListener("timeupdate", () => { if (video.currentTime >= end()) { video.pause(); video.currentTime = start; } show(); });
  for (const [event, playing] of [["play", true], ["pause", false]] as const) video.addEventListener(event, () => {
    (host as HTMLElement).dataset.playing = String(playing);
    toggle.setAttribute("aria-label", playing ? "Pause" : "Play");
  });
  video.addEventListener("click", flip);
  toggle.addEventListener("click", flip);
  rail.addEventListener("click", (event) => {
    const bounds = rail.getBoundingClientRect();
    video.currentTime = start + (event.clientX - bounds.left) / bounds.width * (end() - start);
  });
  host.replaceChildren(video, toggle, rail, time);
}

/** The post previews the file it will publish. Without one, the card still works. */
async function loadPostPreview() {
  const intent = record(payload.intent);
  const exportId = text(intent.clipExportId);
  if (!exportId || postPreviewFor === exportId) return;
  postPreviewFor = exportId;
  const workspaceId = text(intent.workspaceId ?? arguments_.workspaceId);
  try {
    const result = await call("narriflow_get_export_download", { ...(workspaceId ? { workspaceId } : {}), exportId });
    const variants = record(record(result.structuredContent).data).variants;
    const files = Array.isArray(variants) ? variants.map(record) : [];
    postPreviewUrl = text((files.find((file) => file.aspectRatio === intent.aspectRatio) ?? files[0])?.downloadUrl);
    const stage = details.querySelector("#post-preview");
    if (stage && postPreviewUrl) mountPlayer(stage, { url: postPreviewUrl, label: "The export this post will publish" });
  } catch { /* The link below still opens it. */ }
}

/** Links last fifteen minutes, so each download asks for a fresh one. */
async function downloadFile(index: number) {
  try {
    const request = progressOutcomeRequest(payload, arguments_, metadata);
    if (!request) return;
    const fresh = record(record(record(await call(request.name, request.arguments)).structuredContent).data);
    const url = text(record(Array.isArray(fresh.variants) ? fresh.variants[index] : null).downloadUrl);
    if (url) await app.openLink({ url });
  } catch (error) { setStatus(error instanceof Error ? error.message : "Open Narriflow to download this export.", true); }
}

/** A finished card shows the work itself, once per operation. */
async function loadOutcome() {
  const key = text(record(payload.operation).id ?? record(payload.export).exportId);
  const request = view === "progress" && key && key !== outcomeFor ? progressOutcomeRequest(payload, arguments_, metadata) : null;
  if (!request) return;
  outcomeFor = key;
  try {
    const result = await call(request.name, request.arguments);
    const structured = record(result.structuredContent);
    outcome = record(structured.data ?? structured);
    paint();
  } catch { outcomeFor = ""; }
}

/** Keeps its idempotency key across retries of the same choice, so a lost
 * response cannot start the export twice. */
async function exportClip() {
  const clip = record(payload.clip);
  const workspaceId = text(arguments_.workspaceId ?? metadata.workspaceId);
  if (!workspaceId) throw new Error("Ask your assistant to export this clip.");
  exportKey ??= crypto.randomUUID();
  const result = await call("narriflow_create_clip_export", { workspaceId, projectId: clip.projectId, clipId: clip.clipId, expectedRevision: clip.editorRevision,
    aspectRatios: [exportChoice.aspectRatio], resolution: exportChoice.resolution, clientIdempotencyKey: exportKey });
  arguments_ = { ...arguments_, workspaceId };
  view = "progress";
  document.body.dataset.view = view;
  secondary.textContent = "Open in Narriflow";
  secondary.hidden = false;
  barPercent = 0;
  render(result);
  followProgress();
}

function renderPublicationDecision() {
  if (view !== "publication-confirmation") return;
  // With no post to approve there is nothing to confirm or decline.
  action.hidden = secondary.hidden = !payload.intent;
  action.disabled = busy || !hasResult || !payload.intent || !publicationDecision.canConfirm;
  secondary.disabled = busy || !hasResult || !publicationDecision.canDecline;
  action.textContent = busy ? "Scheduling…" : "Confirm and schedule";
  if (publicationDecision.state === "scheduled") { badge.textContent = "Scheduled"; action.textContent = "Scheduled"; secondary.hidden = true; setStatus("Publication scheduled. Open Narriflow to inspect its status."); }
  if (publicationDecision.state === "declined") { badge.textContent = "Declined"; action.textContent = "Declined"; secondary.hidden = true; setStatus("Declined. No post was scheduled."); }
  if (publicationDecision.state === "uncertain") {
    badge.textContent = "Check publication status";
    setStatus("The scheduling response was lost. A post may already be scheduled. Retry the same request or inspect its status in Narriflow.", true);
    action.textContent = "Retry scheduling";
  }
}

async function call(name: string, args: Record<string, unknown>) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw actionRefusal(result) ?? new Error("Narriflow could not complete the action. Check the request in Narriflow.");
  return result;
}
function link() {
  const source = record(payload.export ?? payload.project ?? payload.clip ?? payload.publication ?? payload);
  const publicUrl = text(payload.reviewUrl ?? payload.handoffUrl ?? payload.confirmationUrl ?? source.reviewUrl ?? source.webUrl);
  if (publicUrl) return publicUrl;
  const projectId = text(record(metadata.uploadTransfer).projectId);
  const operation = record(metadata["narriflow/operation"]);
  const ownedProjectId = projectId || text(operation.projectId);
  if (!ownedProjectId || !document.body.dataset.appOrigin) return "";
  const path = `/projects/${encodeURIComponent(ownedProjectId)}`;
  return `${document.body.dataset.appOrigin}${operation.domainKind === "export" && operation.clipId && operation.domainId ? `${path}/clips/${encodeURIComponent(text(operation.clipId))}/exports/${encodeURIComponent(text(operation.domainId))}` : path}`;
}
async function openLink() { const url = link(); if (url) await app.openLink({ url }); }

async function refreshProgress() {
  const request = narriflowProgressRequest(payload, arguments_, metadata);
  render(await call(request.name, request.arguments));
}
/** The tool result is a snapshot from when the work was accepted, so a card reads
 * live status itself until the work settles. A failed read waits for the next one. */
function followProgress() {
  clearTimeout(progressTimer);
  if (view !== "progress") return;
  if (!progressIsLive(payload)) { void loadOutcome(); return; }
  const delay = progressRefreshDelayMs(progressAttempt);
  if (delay === null) { syncControls(); return; }
  progressAttempt++;
  progressTimer = setTimeout(async () => {
    if (!busy) { try { await refreshProgress(); } catch { /* Retried below or by the button. */ } }
    followProgress();
  }, delay);
}

async function acceptedUpload(result: Awaited<ReturnType<typeof call>>) {
  render(result);
  const capabilities = app.getHostCapabilities();
  const notified = await notifyUploadAcceptance(result, uploadContext, document.body.dataset.appOrigin ?? "", {
    updateModelContext: capabilities?.updateModelContext ? (params) => app.updateModelContext(params) : undefined,
    sendMessage: capabilities?.message ? (params) => app.sendMessage(params) : undefined,
  });
  setStatus(notified ? "Upload received. Narriflow is processing your video." : "Upload received. Open your project to follow progress, or ask your assistant to check it.");
  progress.hidden = true;
}

async function upload() {
  const source = file?.files?.[0];
  if (!source) throw new Error("Choose a video or audio file first.");
  const context = uploadContext;
  const sourceFingerprint = JSON.stringify([source.name, source.size, source.type, source.lastModified]);
  const input = { ...context, title: context.title ?? source.name, source: { fileName: source.name, sizeBytes: source.size, contentType: source.type || "video/mp4", browserFingerprint: sourceFingerprint } };
  const opened = await call("narriflow_upload_open", input);
  const state = record(opened._meta?.uploadTransfer);
  const sessionId = text(state.sessionId);
  const awaitAcceptance = (result: Awaited<ReturnType<typeof call>>) => waitForUploadAcceptance(result, {
    readStatus: () => call("narriflow_upload_status", { workspaceId: context.workspaceId, clientIdempotencyKey: context.clientIdempotencyKey, sessionId, browserFingerprint: sourceFingerprint }),
  });
  if (state.outcome === "queued_for_ingest" || state.outcome === "reconciling") { await acceptedUpload(await awaitAcceptance(opened)); return; }
  if (state.outcome !== "uploading") throw new Error("Narriflow is reconciling this upload. Retry with the same selected file shortly.");
  const transfer = record(state.transfer);
  const parts = Array.isArray(transfer.completedParts) ? transfer.completedParts as Array<{ partNumber: number; etag: string }> : [];
  let completed = 0;
  progress.hidden = false;
  progress.max = source.size;
  if (transfer.kind === "single") {
    const grant = record(transfer.grant);
    await put(text(grant.url), source, text(grant.contentType));
    progress.value = source.size;
  } else {
    const partSize = Number(transfer.partSizeBytes);
    const count = Number(transfer.partCount);
    if (!Number.isSafeInteger(partSize) || partSize < 1 || !Number.isSafeInteger(count) || count < 1 || count > 10_000) throw new Error("Invalid upload transfer plan");
    const grants = new Map((Array.isArray(transfer.grants) ? transfer.grants as Array<{ partNumber: number; url: string }> : []).map((entry) => [entry.partNumber, entry.url]));
    const done = new Set(parts.map((entry) => entry.partNumber));
    for (const entry of parts) completed += Math.min(partSize, source.size - (entry.partNumber - 1) * partSize);
    for (let number = 1; number <= count; number++) {
      if (done.has(number)) continue;
      let url = grants.get(number);
      if (!url) {
        const result = await call("narriflow_upload_grants", { workspaceId: context.workspaceId, sessionId, partNumbers: [number] });
        const data = record(result._meta?.uploadTransfer);
        const refreshed = Array.isArray(data.grants) ? data.grants as Array<{ partNumber: number; url: string }> : [];
        url = refreshed.find((entry) => entry.partNumber === number)?.url;
      }
      if (!url) throw new Error("Upload authorization could not be renewed");
      const bytes = source.slice((number - 1) * partSize, Math.min(number * partSize, source.size));
      const etag = await put(url, bytes);
      if (!etag) throw new Error("Storage did not return an ETag. Open Narriflow to finish uploading.");
      parts.push({ partNumber: number, etag });
      completed += bytes.size;
      progress.value = completed;
      setStatus(`Uploading ${Math.round(completed / source.size * 100)}%`);
    }
  }
  const finished = await call("narriflow_upload_finalize", { workspaceId: context.workspaceId, sessionId, parts: parts.sort((a, b) => a.partNumber - b.partNumber) });
  setStatus("Narriflow is verifying your upload…");
  await acceptedUpload(await awaitAcceptance(finished));
}
async function put(url: string, bytes: Blob, contentType?: string) {
  const response = await fetch(url, { method: "PUT", body: bytes, headers: contentType ? { "Content-Type": contentType } : undefined, credentials: "omit", redirect: "error" });
  if (!response.ok) throw new Error("Upload interrupted. Retry with the same file to resume.");
  return response.headers.get("etag");
}

app.ontoolinput = ({ arguments: input }) => { arguments_ = record(input); };
app.ontoolresult = (result) => {
  try {
    const incoming = record(result.structuredContent);
    if (view === "progress" && !result.isError && isStaleProgressReplay(payload, record(incoming.data ?? incoming))) return;
    render(result);
    followProgress();
  } catch (error) { setStatus(error instanceof Error ? error.message : "Unable to display this result", true); }
};
app.ontoolcancelled = () => { setStatus("Request cancelled"); action.disabled = true; };

action.addEventListener("click", async () => {
  if (busy || view === "publication-confirmation" && !publicationDecision.canConfirm) return;
  busy = true; syncControls();
  try {
    if (view === "upload") { if (uploadAccepted()) await openLink(); else await upload(); }
    else if (view === "progress") {
      if (progressIsLive(payload)) {
        progressAttempt = 0;
        await refreshProgress();
        followProgress();
      } else if (Array.isArray(outcome.variants)) await downloadFile(0);
      else await openLink();
    }
    else if (view === "clip-review") await exportClip();
    else if (view === "publication-confirmation") {
      await publicationDecision.decide(true, async (markSchedulingAttempted) => {
        const intent = record(payload.intent);
        const token = metadata.confirmationToken ?? payload.preparationToken;
        if (!publicationReceipt) {
          // An expired card is refused here, but the post may already be confirmed through its Narriflow link. Scheduling looks for it first.
          const decision = await call("narriflow_accept_social_post_intent", { workspaceId: intent.workspaceId ?? arguments_.workspaceId, token, accepted: true })
            .catch((error: unknown) => { if (error instanceof ActionRefused) return null; throw error; });
          publicationReceipt = decision?._meta?.confirmationReceipt;
        }
        markSchedulingAttempted();
        render(await call("narriflow_schedule_social_post", { workspaceId: intent.workspaceId ?? arguments_.workspaceId, clientIdempotencyKey: intent.clientIdempotencyKey, preparationToken: token, confirmationReceipt: publicationReceipt }));
      });
    }
    else await openLink();
  } catch (error) {
    const message = error instanceof Error ? error.message : "This action could not be completed";
    setStatus(view === "publication-confirmation" && error instanceof ActionRefused ? `This card scheduled nothing. ${message}` : message, true);
  }
  finally { busy = false; syncControls(); }
});
secondary.addEventListener("click", async () => {
  if (view === "publication-confirmation") {
    if (busy || !publicationDecision.canDecline) return;
    busy = true; renderPublicationDecision();
    try {
      await publicationDecision.decide(false, async () => {
        const intent = record(payload.intent);
        const result = await app.callServerTool({ name: "narriflow_accept_social_post_intent", arguments: { workspaceId: intent.workspaceId ?? arguments_.workspaceId, token: metadata.confirmationToken ?? payload.preparationToken, accepted: false } });
        if (result.isError && !isPublicationDeclined(result)) throw new Error("Unable to record the decision. No post was scheduled.");
      });
    } catch (error) { setStatus(error instanceof Error ? error.message : "Unable to record the decision. No post was scheduled.", true); }
    finally { busy = false; renderPublicationDecision(); }
  } else await openLink();
});

function applyHostContext() {
  const context = app.getHostContext();
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}
app.addEventListener("hostcontextchanged", applyHostContext);
try {
  await app.connect();
  applyHostContext();
} catch {
  badge.textContent = "Connection unavailable";
  setStatus("Reconnect Narriflow or retry this card to continue.", true);
}
