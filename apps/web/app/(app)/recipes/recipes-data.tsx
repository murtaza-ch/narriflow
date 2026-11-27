"use client";

import { Stack, Text } from "@chakra-ui/react";
import { brandQueries } from "@narriflow/api-client/brand";
import { CONNECTION_FAILURE_MESSAGE, describeApiFailure, type Intent, type WorkspaceScope } from "@narriflow/api-client/core";
import { createRecipesActions, invalidateAfterRecipeChange, type RecipesActions, recipesListQueryOptions } from "@narriflow/api-client/recipes";
import { Button } from "@narriflow/ui/components/button";
import { PageHeader } from "@narriflow/ui/components/page-header";
import { type CaptionPreset, hasFeature, type RecipeSnapshot, type SocialPlatform } from "@narriflow/validators";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApiRuntime } from "@/app/_components/api-provider";
import { gateQueries } from "@/app/_components/query-gate";
import { publishingQueries } from "@/lib/publishing-client";
import { useWorkspaceBootstrap } from "../_components/usage";
import type { BrandColors } from "../brand-kit/_components/brand-kit-ui";
import type { WorkspaceAccess } from "../settings/_components/access-note";

/** What the Recipe screens need to change Recipes: the commands, one idempotency intent per create or duplicate, and the cache refresh. */
export interface RecipesApi {
  actions: RecipesActions;
  createIntent<TInput>(): Intent<TInput>;
  /** Refreshes what a created, changed, duplicated or deleted Recipe, or a new default, touches. */
  changed(): Promise<void>;
  /** Reads the Recipes again now; rejects when the read fails, so the caller keeps what it has. */
  reload(): Promise<void>;
}

export interface RecipeBrandProfile {
  id: string;
  name: string;
  isDefault: boolean;
}

/** How a Brand Profile looks, for drawing a Recipe's clips in it. */
export interface RecipeBrandLook {
  colors: BrandColors;
  logoUrl: string | null;
  /** The brand's default look (caption style), or null when it has none. */
  preset: CaptionPreset | null;
}

export type QueueAccount = { id: string; platform: SocialPlatform; displayName: string };

/** Everything the Recipes gallery and editor read, in the shapes they draw. */
export interface RecipesData {
  recipes: RecipeSnapshot[];
  /** The Recipe the upload form starts from, or null. */
  defaultRecipeId: string | null;
  brandProfiles: RecipeBrandProfile[];
  brandLooks: Record<string, RecipeBrandLook>;
  /** The Workspace default look, which clips with no brand get. */
  defaultLook: CaptionPreset | null;
  /** Members who can edit content can save Recipes; others read them. */
  canEdit: boolean;
  access: WorkspaceAccess;
  /** Finishing needs the Pro plan; a Recipe below it still imports and generates clips. */
  finishingAvailable: boolean;
  /** Whether the plan applies Brand Profiles; below it a new Recipe starts with No brand. */
  brandProfilesAvailable: boolean;
  /** Active accounts a finished clip can be proposed to. */
  queueAccounts: QueueAccount[];
}

/**
 * The four reads behind every Recipe screen (Recipes, brand kit, publishing
 * accounts, Workspace bootstrap), run together and gated as one, plus the
 * commands. `route-reads.ts` starts the same reads on link intent.
 */
export function useRecipesData(scope: WorkspaceScope) {
  const runtime = useApiRuntime();
  const { transport, queryClient } = runtime;
  const recipes = useQuery(recipesListQueryOptions({ transport, scope }));
  // Every Brand Profile, with the colors and logo each Recipe's clips are drawn in.
  const kit = useQuery(brandQueries({ transport, scope }).kit());
  const accounts = useQuery(publishingQueries.accounts(runtime, scope));
  const bootstrap = useWorkspaceBootstrap(scope);

  const api = useMemo<RecipesApi>(
    () => ({
      actions: createRecipesActions(transport, scope),
      createIntent: () => runtime.createIntent(),
      changed: () => invalidateAfterRecipeChange(queryClient, scope),
      // An invalidation resolves even when its refetch fails; a fetch says so.
      reload: async () => {
        await queryClient.fetchQuery({ ...recipesListQueryOptions({ transport, scope }), staleTime: 0 });
      },
    }),
    [transport, scope, runtime, queryClient],
  );

  const gate = gateQueries([recipes, kit, accounts, bootstrap]);
  if (gate.status !== "ready") return { gate, data: null, api };
  const [{ recipes: recipeList, defaultRecipeId }, brandKit, publishingAccounts, workspaceBootstrap] = gate.data;
  // Every caption style the Workspace can see, for drawing each brand's default look.
  const presets = new Map<string, CaptionPreset>(
    [...brandKit.templates.builtIns, ...brandKit.templates.mine].map((template) => [template.id, template.captionPreset]),
  );
  const data: RecipesData = {
    recipes: recipeList,
    defaultRecipeId,
    brandProfiles: brandKit.profiles.map(({ id, name }) => ({ id, name, isDefault: id === brandKit.defaultProfileId })),
    brandLooks: Object.fromEntries(
      brandKit.profiles.map((profile) => [
        profile.id,
        {
          preset: (profile.defaultTemplateId && presets.get(profile.defaultTemplateId)) || null,
          colors: {
            primaryColor: profile.identity.primaryColor,
            secondaryColor: profile.identity.secondaryColor,
            accentColor: profile.identity.accentColor,
          },
          logoUrl:
            profile.assets.find((asset) => asset.id === profile.identity.primaryLogoAssetId || asset.role === "logo")?.accessUrl ?? null,
        },
      ]),
    ),
    defaultLook: (brandKit.templates.defaultId && presets.get(brandKit.templates.defaultId)) || null,
    canEdit: workspaceBootstrap.capabilities["content.edit"],
    access: workspaceBootstrap.workspace,
    finishingAvailable: hasFeature(workspaceBootstrap.usage.tier, "campaign.operations"),
    brandProfilesAvailable: hasFeature(workspaceBootstrap.usage.tier, "brand.profiles"),
    queueAccounts: publishingAccounts.accounts
      .filter((account) => account.status === "active")
      .map(({ id, platform, displayName }) => ({ id, platform, displayName })),
  };
  return { gate, data, api };
}

/** A first load that failed, with a retry. Nothing has been changed. */
export function RecipesLoadFailure({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  const failure = describeApiFailure(error);
  return (
    <Stack gap="4" role="alert" align="flex-start">
      <PageHeader title={title} />
      <Text fontSize="13px" color="fg.muted">
        {failure.kind === "offline" ? CONNECTION_FAILURE_MESSAGE : "Recipes could not be loaded. Nothing has been changed."}
      </Text>
      <Button size="sm" variant="subtle" onClick={onRetry}>
        Try again
      </Button>
    </Stack>
  );
}
