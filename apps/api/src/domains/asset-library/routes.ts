import type { AssetLibraryDeleteService } from "@narriflow/services/asset-library-delete";
import { AssetLibraryReadError, type AssetLibraryService } from "@narriflow/services/asset-library.service";
import type { AssetUploadService } from "@narriflow/services/asset-upload.service";
import type { BrandFontService } from "@narriflow/services/brand-font.service";
import type { BrandActorScope } from "@narriflow/services/brand-ownership";
import { isExpectedDomainFailure } from "@narriflow/services/expected-domain-failure";
import {
  type AssetLibraryMediaKind,
  type AssetLibraryMediaRow,
  type AssetUploadContentType,
  type AssetUploadOffer,
  assetLibraryMediaAccessQuerySchema,
  assetLibraryMediaKindQuerySchema,
  assetLibraryMediaListQuerySchema,
  assetUploadCompleteSchema,
  assetUploadOfferSchema,
} from "@narriflow/validators";
import type { Context, MiddlewareHandler } from "hono";
import { createRouteApp, getActor } from "../../http/admission";
import type { ApiEnv } from "../../http/env";
import { validate } from "../../http/route";
import { uuidParams } from "../platform/params";
import { assetLibraryAdmission as access } from "./admission";

/** Services the Asset Library routes call. `runtime.ts` supplies the production instances. */
export interface AssetLibraryRouteDeps {
  uploads: {
    offer: AssetUploadService["offer"];
    complete: AssetUploadService["complete"];
    cancel: AssetUploadService["cancel"];
  };
  library: Pick<AssetLibraryService, "summary" | "listMedia" | "getMedia" | "mediaAccess" | "fontAccess">;
  deletes: Pick<AssetLibraryDeleteService, "mediaUsage" | "deleteMedia">;
  fonts: Pick<BrandFontService, "list" | "fontUsage">;
}

/** A font row as the brand font list returns it. */
type AssetLibraryFontRow = Awaited<ReturnType<BrandFontService["list"]>>[number];

/** The answer to an offer: a signed PUT, or the live file that already holds these bytes. */
export type AssetUploadOfferAnswer =
  | { status: "upload"; uploadId: string; uploadUrl: string; contentType: AssetUploadContentType; expiresAt: string }
  | { status: "duplicate"; kind: "font"; asset: AssetLibraryFontRow }
  | { status: "duplicate"; kind: AssetLibraryMediaKind; asset: AssetLibraryMediaRow };

/** A finished upload: the library row it published, as the library list shows it. */
export type AssetUploadCompleteAnswer =
  | { kind: "font"; asset: AssetLibraryFontRow }
  | { kind: AssetLibraryMediaKind; asset: AssetLibraryMediaRow };

/** The service-facing slice of the admitted actor; the rest of the App User never reaches a service. */
function libraryScope(c: Context<ApiEnv>): BrandActorScope {
  const actor = getActor(c);
  return {
    actorUserId: actor.actorUserId,
    workspaceId: actor.workspaceId,
    workspaceOwnerUserId: actor.workspaceOwnerUserId,
    role: actor.role,
    status: actor.status,
    pricingTier: actor.pricingTier,
    isPersonalWorkspace: actor.isPersonalWorkspace,
  };
}

/** The live row of a file, or null when it was deleted after it was found. */
async function libraryRow(
  deps: AssetLibraryRouteDeps,
  scope: BrandActorScope,
  kind: "font" | AssetLibraryMediaKind,
  assetId: string,
): Promise<AssetUploadCompleteAnswer | null> {
  if (kind === "font") {
    const font = (await deps.fonts.list(scope)).find((row) => row.id === assetId);
    return font ? { kind, asset: font } : null;
  }
  try {
    const asset = await deps.library.getMedia(scope, { id: assetId, kind: kind === "audio" ? "audio" : "visual" });
    return { kind, asset };
  } catch (error) {
    if (isExpectedDomainFailure(error) && error.code === "asset_library_asset_not_found") return null;
    throw error;
  }
}

/**
 * An offer, answered with a row on a duplicate. When the duplicate vanished between the offer and the read, the
 * offer runs once more and is answered as a fresh offer would be.
 */
async function answerOffer(
  deps: AssetLibraryRouteDeps,
  scope: BrandActorScope,
  body: AssetUploadOffer,
): Promise<AssetUploadOfferAnswer> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const offer = await deps.uploads.offer(scope, body);
    if (offer.status === "upload") return { ...offer, expiresAt: offer.expiresAt.toISOString() };
    const answer = await libraryRow(deps, scope, offer.kind, offer.assetId);
    if (answer) return { status: "duplicate", ...answer } as AssetUploadOfferAnswer;
  }
  throw new AssetLibraryReadError("asset_library_asset_not_found");
}

/**
 * The Asset Library: storage summary, media list and reads, signed access, usage, delete, and the upload offer,
 * completion and cancel. Signed URLs expire, so their answers are never cached.
 */
/** Storage errors can name object keys and upload filenames: an unexpected failure of these routes logs no exception text. */
const quiet: MiddlewareHandler<ApiEnv> = async (c, next) => {
  c.set("quietFailureText", true);
  await next();
};

export function createAssetLibraryRoutes(deps: AssetLibraryRouteDeps) {
  return (
    createRouteApp(access)
      .get("/asset-library/summary", quiet, async (c) => c.json(await deps.library.summary(libraryScope(c)), 200))

      // --- Media --------------------------------------------------------------
      .get("/asset-library/media", quiet, validate("query", assetLibraryMediaListQuerySchema), async (c) =>
        c.json(await deps.library.listMedia(libraryScope(c), c.req.valid("query")), 200),
      )
      .get("/asset-library/media/:id", quiet, uuidParams("id"), validate("query", assetLibraryMediaKindQuerySchema), async (c) =>
        c.json(
          await deps.library.getMedia(libraryScope(c), { id: c.req.valid("param").id, kind: c.req.valid("query").kind }),
          200,
        ),
      )
      .get("/asset-library/media/:id/access", quiet, uuidParams("id"), validate("query", assetLibraryMediaAccessQuerySchema), async (c) => {
        const { kind, download } = c.req.valid("query");
        c.header("Cache-Control", "no-store");
        return c.json(
          await deps.library.mediaAccess(libraryScope(c), { id: c.req.valid("param").id, kind, download: download === "1" }),
          200,
        );
      })
      .get("/asset-library/media/:id/usage", quiet, uuidParams("id"), validate("query", assetLibraryMediaKindQuerySchema), async (c) =>
        c.json(
          await deps.deletes.mediaUsage(libraryScope(c), { id: c.req.valid("param").id, kind: c.req.valid("query").kind }),
          200,
        ),
      )
      // Idempotent: a file that is not live in this Workspace answers as a deleted one does.
      .delete("/asset-library/media/:id", quiet, uuidParams("id"), validate("query", assetLibraryMediaKindQuerySchema), async (c) => {
        await deps.deletes.deleteMedia(libraryScope(c), { kind: c.req.valid("query").kind, ids: [c.req.valid("param").id] });
        return c.body(null, 204);
      })

      // --- Uploads ------------------------------------------------------------
      .post("/asset-library/uploads", quiet, validate("json", assetUploadOfferSchema), async (c) =>
        c.json(await answerOffer(deps, libraryScope(c), c.req.valid("json")), 200),
      )
      // Checks the stored object and publishes it, then answers with the row the library list shows.
      .post("/asset-library/uploads/:id/complete", quiet, uuidParams("id"), validate("json", assetUploadCompleteSchema), async (c) => {
        const scope = libraryScope(c);
        const published = await deps.uploads.complete(scope, c.req.valid("param").id, c.req.valid("json"));
        const answer = await libraryRow(deps, scope, published.kind, published.assetId);
        if (!answer) throw new AssetLibraryReadError("asset_library_asset_not_found");
        return c.json(answer, 200);
      })
      // 204 always (plan section 4): the service treats a malformed or unknown id as nothing to cancel.
      .delete("/asset-library/uploads/:id", quiet, async (c) => {
        await deps.uploads.cancel(libraryScope(c), c.req.param("id"));
        return c.body(null, 204);
      })

      // --- Fonts --------------------------------------------------------------
      .get("/asset-library/fonts/:id/access", quiet, uuidParams("id"), async (c) => {
        c.header("Cache-Control", "no-store");
        return c.json(await deps.library.fontAccess(libraryScope(c), c.req.valid("param").id), 200);
      })
      .get("/asset-library/fonts/:id/usage", quiet, uuidParams("id"), async (c) =>
        c.json(await deps.fonts.fontUsage(libraryScope(c), c.req.valid("param").id), 200),
      )
  );
}

export type AssetLibraryRoutes = ReturnType<typeof createAssetLibraryRoutes>;
