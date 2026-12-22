import { appendZoomRuleWake } from "./zoom-rule-wakes";
import { refreshZoomConnectionToken, ZoomTokenRefreshError } from "./zoom-token-refresh";
import { readExecutionAdmission, assertExecutionAdmissionOpen } from "./execution-admission";
import { operationFingerprint } from "./operation-receipt";
import { deliverExecutionDispatches } from "./execution-dispatch-runtime";
import { queueZoomNotification, ZOOM_NOTIFICATION_DEADLINE_MS } from "./zoom-execution";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { workspaceAllowsCapability, type WorkspaceAccessRole, type ZoomConnectionSnapshot } from "@narriflow/validators";
import type { ActorScope } from "./actor-scope";
import { workspaceService, WorkspaceOperationError } from "./workspace.service";
import { createZoomApi, ZoomRefusal, type ZoomApi } from "./zoom-api";
import { TokenExchangeRejected } from "./token-exchange-rejected";
import { createZoomTokenCipher, parseZoomNotification, verifyZoomSignature, zoomConfig, zoomStateHash, zoomValidationChallenge, ZoomError, ZOOM_CALLBACK_PATH, ZOOM_SCOPES, ZOOM_WEBHOOK_MAX_BYTES } from "./zoom";
import { pauseGrantsWhoseRuleChanged } from "./standing-grant";
import { flushWorkspaceEvents } from "./workspace-event";
import { requirePlanFeature } from "./plan-features";
import { requirePrisma } from "./require-prisma";
import { requireActiveCredentialActor } from "./credential-write-guard";
import { collectPostCommitTask } from "./post-commit";

/** The connection write of the OAuth callback. The `requireActor` checks ran before provider HTTP; under a row lock
 * the Workspace must still be open and the member still active with `content.edit`, or nothing is written. */
export async function saveZoomConnectionWithin(tx: Prisma.TransactionClient, input: { workspaceId: string; userId: string; zoomUserId: string; data: Omit<Prisma.ZoomConnectionUncheckedCreateInput, "workspaceId" | "userId" | "zoomUserId"> }) {
  await requireActiveCredentialActor(tx, { workspaceId: input.workspaceId, actorUserId: input.userId, capability: "content.edit" });
  const { workspaceId, userId, zoomUserId, data } = input;
  return tx.zoomConnection.upsert({ where: { workspaceId_userId_zoomUserId: { workspaceId, userId, zoomUserId } }, create: { workspaceId, userId, zoomUserId, ...data }, update: data });
}

export class ZoomService {
  constructor(private readonly deps: { api?: ZoomApi; config?: typeof zoomConfig; now?: () => Date; register?: (ids: readonly string[]) => Promise<void> } = {}) {}
  private now() { return this.deps.now?.() ?? new Date(); }
  private config() { return (this.deps.config ?? zoomConfig)(); }
  private api() { return this.deps.api ?? createZoomApi(this.config()); }
  private cipher() { return createZoomTokenCipher(this.config().encryptionKey); }

  /** `scope.role` is the role the request was admitted with: a viewer in a support session, whatever the membership says. */
  async listConnections(scope: ActorScope & { role?: WorkspaceAccessRole }): Promise<ZoomConnectionSnapshot[]> {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const admin = workspaceAllowsCapability({ role: scope.role ?? actor.role, status: actor.status }, "workspace.manage");
    const rows = await requirePrisma().zoomConnection.findMany({ where: { workspaceId: scope.workspaceId }, orderBy: { createdAt: "asc" } });
    return rows.map((row) => ({ id: row.id, userId: row.userId, displayName: row.displayName, revoked: row.revokedAt !== null || row.refreshOutcomeUnknown, canDisconnect: admin || row.userId === scope.actorUserId }));
  }

  async requireConnection(scope: ActorScope, connectionId: string) {
    this.config();
    if (!connectionId) throw new ZoomError("zoom_connection_unavailable");
    const connection = await requirePrisma().zoomConnection.findFirst({ where: { id: connectionId, workspaceId: scope.workspaceId, revokedAt: null } });
    if (!connection || connection.refreshOutcomeUnknown) throw new ZoomError("zoom_connection_unavailable");
    // A rule can use a connected Workspace member's source, but it can't keep
    // using their recordings after they lose Workspace access.
    try { await workspaceService.requireActor(connection.userId, scope.workspaceId, "processing.consume"); }
    catch (error) { if (error instanceof WorkspaceOperationError) throw new ZoomError("zoom_connection_unavailable"); throw error; }
    return connection;
  }

  /** `origin` is the API origin: Zoom redirects the browser to `{origin}/api/zoom/oauth/callback`. */
  async createAuthorizationUrl(scope: ActorScope, origin: string) {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    // A connection only feeds Autopilot rules, so connecting needs the plan that runs them.
    // Existing connections stay listable and disconnectable after a downgrade.
    requirePlanFeature(actor.pricingTier, "automation.autopilot");
    const config = this.config();
    const state = randomBytes(32).toString("base64url");
    const redirectUri = new URL(ZOOM_CALLBACK_PATH, origin).href;
    await requirePrisma().zoomOAuthState.deleteMany({ where: { expiresAt: { lte: this.now() } } });
    await requirePrisma().zoomOAuthState.create({ data: { workspaceId: scope.workspaceId, userId: scope.actorUserId, stateHash: zoomStateHash(state), redirectUri, expiresAt: new Date(this.now().getTime() + 10 * 60_000) } });
    const url = new URL("https://zoom.us/oauth/authorize");
    url.search = new URLSearchParams({ response_type: "code", client_id: config.clientId, redirect_uri: redirectUri, state, scope: ZOOM_SCOPES.join(" ") }).toString();
    return url.href;
  }

  /**
   * Completes the provider redirect. That navigation carries no Clerk session, so identity comes
   * only from the stored one-use state: its hash is looked up, its expiry and redirect URI are
   * checked, and it is consumed before any provider call. The connecting member and Workspace are
   * the ones the row names; membership is rechecked before and again after the provider I/O.
   * A state whose redirect URI differs is refused without being consumed.
   */
  async handleCallback(input: { state: string; code: string; origin: string }): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.state)) throw new ZoomError("zoom_oauth_state_invalid");
    const redirectUri = new URL(ZOOM_CALLBACK_PATH, input.origin).href;
    const state = await requirePrisma().$transaction(async (tx) => {
      const row = await tx.zoomOAuthState.findUnique({ where: { stateHash: zoomStateHash(input.state) } });
      if (!row || row.redirectUri !== redirectUri || row.expiresAt <= this.now()) throw new ZoomError("zoom_oauth_state_invalid");
      const consumed = await tx.zoomOAuthState.deleteMany({ where: { id: row.id } });
      if (consumed.count !== 1) throw new ZoomError("zoom_oauth_state_invalid");
      return row;
    });
    await workspaceService.requireActor(state.userId, state.workspaceId, "content.edit");
    const tokens = await this.api().exchange(input.code, redirectUri);
    const identity = await this.api().me(tokens.access_token);
    // Recheck after network work; the member may have been removed meanwhile.
    await workspaceService.requireActor(state.userId, state.workspaceId, "content.edit");
    const data = { zoomAccountId: identity.account_id, displayName: identity.displayName, accessTokenEncrypted: this.cipher().seal(tokens.access_token), refreshTokenEncrypted: this.cipher().seal(tokens.refresh_token), expiresAt: new Date(this.now().getTime() + tokens.expires_in * 1000), scopes: tokens.scope.split(" "), revokedAt: null, authorizedAt:this.now(),refreshClaimId:null,refreshLeaseExpiresAt:null,refreshStartedAt:null,refreshOutcomeUnknown:false };
    await requirePrisma().$transaction((tx) => saveZoomConnectionWithin(tx, { workspaceId: state.workspaceId, userId: state.userId, zoomUserId: identity.id, data }));
    // Reconnecting never resumes rules or grants without a person's choice.
  }

  async disconnect(scope: ActorScope, id: string) {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    const row = await requirePrisma().zoomConnection.findFirst({ where: { id, workspaceId: scope.workspaceId } });
    if (!row) throw new ZoomError("zoom_connection_unavailable");
    if (row.userId !== scope.actorUserId && !workspaceAllowsCapability(actor, "workspace.manage")) throw new ZoomError("zoom_connection_forbidden");
    const revoked = await this.revokeConnection(id);
    if(revoked?.dispatchIds.length)await (this.deps.register??deliverExecutionDispatches)(revoked.dispatchIds);
    if (revoked?.sealed) await this.revokeAtProvider(revoked.sealed, id);
  }

  /** Best effort: asks Zoom to revoke the access token. A failure is logged and never thrown, so it cannot block
   * a disconnect or an erasure that has already destroyed the stored tokens. */
  async revokeAtProvider(sealed: string, connectionId: string): Promise<void> {
    try { await this.api().revoke(this.cipher().open(sealed)); }
    catch { console.warn(JSON.stringify({ level: "warn", message: "zoom_provider_revoke_failed", connectionId })); }
  }

  private async revokeConnection(id: string, before?: Date, onlyUnknown=false) {
    return requirePrisma().$transaction((tx) => this.revokeWithin(tx, id, before, onlyUnknown));
  }

  /**
   * Account deletion and Workspace closure: destroys both tokens and pauses the rules that used the connection
   * with a reason (the existing revoke), then deletes the row, which removes the Zoom IDs and display name.
   * The transaction is database work only. The provider revoke is queued to run after it commits
   * (`collectPostCommitTask`), with the sealed access token this call read before destroying it, so the person's
   * Zoom account stops listing the app. A failed revoke is a logged warning; the tokens are gone either way.
   * Returns dispatch ids.
   */
  async eraseWithin(tx: Prisma.TransactionClient, id: string): Promise<string[]> {
    const revoked = await this.revokeWithin(tx, id);
    await tx.zoomConnection.deleteMany({ where: { id } });
    const sealed = revoked?.sealed;
    if (sealed) collectPostCommitTask(tx, () => this.revokeAtProvider(sealed, id));
    return revoked?.dispatchIds ?? [];
  }

  private async revokeWithin(tx: Prisma.TransactionClient, id: string, before?: Date, onlyUnknown=false) {
    await readExecutionAdmission(tx);
    // A connection belongs to one Workspace, whose hard rule budget is10.
    // Match the rule-then-connection order used by intake and rule saves.
    await tx.$queryRaw`SELECT "id" FROM "AutopilotRule" WHERE "zoomConnectionId" = ${id}::uuid ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ZoomConnection" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const connection = await tx.zoomConnection.findUnique({ where: { id } });
    if (!connection || (onlyUnknown&&!connection.refreshOutcomeUnknown) || (before && connection.authorizedAt > before)) return null;
    const rules = await tx.autopilotRule.findMany({ where: { zoomConnectionId: id }, select: { id: true } });
    if(connection.revokedAt){
      const dispatchIds:string[]=[];
      for(const rule of rules){const wave=await appendZoomRuleWake(tx,rule.id,{repairOnly:true});if(wave)dispatchIds.push(wave.dispatchId);}
      return {sealed:null,dispatchIds};
    }
    await tx.zoomConnection.update({ where: { id }, data: { revokedAt: this.now(), accessTokenEncrypted: null, refreshTokenEncrypted: null, expiresAt: null, refreshClaimId:null,refreshLeaseExpiresAt:null,refreshStartedAt:null } });
    await tx.autopilotRule.updateMany({ where: { zoomConnectionId: id }, data: { generation:{increment:1},status: "paused", pauseKind: "zoom_connection", claimToken: null, leaseExpiresAt: null, lastError: "Zoom access was revoked. Reconnect Zoom, then resume this rule." } });
    const dispatchIds:string[]=[];
    for (const rule of rules){await pauseGrantsWhoseRuleChanged(tx,rule.id);const wave=await appendZoomRuleWake(tx,rule.id);if(wave)dispatchIds.push(wave.dispatchId);}
    await flushWorkspaceEvents(tx);
    return {sealed:connection.accessTokenEncrypted,dispatchIds};
  }

  async revokeNotifiedConnection(id:string,before:Date):Promise<void>{
    const result=await this.revokeConnection(id,before);
    if(result?.dispatchIds.length)await (this.deps.register??deliverExecutionDispatches)(result.dispatchIds);
  }

  async acceptWebhook(input: { rawBody: string; timestamp: string | null; signature: string | null }) {
    const config = this.config();
    if (Buffer.byteLength(input.rawBody) > ZOOM_WEBHOOK_MAX_BYTES) throw new ZoomError("zoom_payload_invalid");
    let body: Record<string, unknown>;
    try { body = JSON.parse(input.rawBody); } catch { throw new ZoomError("zoom_payload_invalid"); }
    if (!body || typeof body !== "object") throw new ZoomError("zoom_payload_invalid");
    // Zoom's initial CRC is authenticated by possession of the secret in the
    // response; it does not need an OAuth session or a database connection.
    if (body.event === "endpoint.url_validation") return zoomValidationChallenge((body.payload as Record<string, unknown> | undefined)?.plainToken, config.webhookSecret);
    verifyZoomSignature({ ...input, secret: config.webhookSecret, nowMs: this.now().getTime() });
    const parsed = parseZoomNotification(body);
    if (!parsed) return { accepted: true };
    const ids = await requirePrisma().$transaction(async tx => {
      const admission=await readExecutionAdmission(tx);
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`zoom-notification:${parsed.eventKey}`},0)) IS NULL AS locked`;
      const known=await tx.zoomWebhookJob.findUnique({where:{eventKey:parsed.eventKey}});
      if(known){
        if(operationFingerprint(known.payload)!==operationFingerprint(parsed.notification))throw new ZoomError("zoom_payload_invalid");
        const dispatch=await queueZoomNotification(tx,known.id);
        return dispatch?[dispatch.dispatchId]:[];
      }
      if(parsed.notification.event!=="app_deauthorized")assertExecutionAdmissionOpen(admission);
      const now=(await tx.$queryRaw<Array<{now:Date}>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`)[0]!.now;
      const row=await tx.zoomWebhookJob.create({data:{eventKey:parsed.eventKey,payload:parsed.notification,deploymentEpoch:admission.epoch,createdAt:now,availableAt:now,operationDeadlineAt:new Date(now.getTime()+ZOOM_NOTIFICATION_DEADLINE_MS)}});
      const dispatch=await queueZoomNotification(tx,row.id);
      return dispatch?[dispatch.dispatchId]:[];
    });
    await (this.deps.register??deliverExecutionDispatches)(ids);
    return { accepted: true };
  }

  /** A fresh recording URL and access token, kept in memory for this download.
   * Refresh tokens rotate under the connection row lock across all workers. */
  async recordingDownload(input: { connectionId: string; projectId: string; meetingUuid: string; recordingId: string }) {
    const project = await requirePrisma().project.findUnique({ where: { id: input.projectId }, select: { workspaceId: true } });
    if (!project) throw new ZoomError("zoom_recording_unavailable");
    const connection = await this.requireConnection({ actorUserId: "", workspaceId: project.workspaceId }, input.connectionId);
    try {
      const current=await refreshZoomConnectionToken({database:requirePrisma(),connectionId:connection.id,exchange:async row=>{
        const refreshed=await this.api().refresh(this.cipher().open(row.refreshTokenEncrypted!)).catch(error=>{throw error instanceof ZoomRefusal?new TokenExchangeRejected(error):error;});
        return {accessTokenEncrypted:this.cipher().seal(refreshed.access_token),refreshTokenEncrypted:this.cipher().seal(refreshed.refresh_token),expiresInSeconds:refreshed.expires_in,scopes:refreshed.scope.split(" ")};
      }});
      const accessToken=this.cipher().open(current.accessTokenEncrypted!);
      const downloadUrl=await this.api().recording(accessToken,input.meetingUuid,input.recordingId,current.zoomUserId);
      await this.requireConnection({actorUserId:"",workspaceId:project.workspaceId},connection.id);
      return {downloadUrl,accessToken};
    } catch(error) {
      if(error instanceof ZoomTokenRefreshError){
        if(error.code==="unconfirmed")await this.revokeConnection(connection.id,undefined,true);
        throw new ZoomError(error.code==="busy"?"zoom_api_unavailable":"zoom_connection_unavailable");
      }
      if(error instanceof ZoomError&&error.code==="zoom_connection_unavailable")await this.revokeConnection(connection.id,connection.authorizedAt);
      throw error;
    }
  }

}

export const zoomService = new ZoomService();
