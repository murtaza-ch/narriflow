"use client";

import type { WorkspaceScope } from "@narriflow/api-client/core";
import { useRouter } from "next/navigation";
import { useWorkspaceScope } from "@/app/_components/api-provider";
import RecipesLoading from "./loading";
import { RecipesLoadFailure, useRecipesData } from "./recipes-data";
import { RecipesPanel } from "./recipes-panel";

/** Recipes for the selected Workspace: four reads run together (and start with the session, see `route-reads.ts`), no server data. */
export function RecipesScreen() {
  const scope = useWorkspaceScope();
  if (!scope) return <RecipesLoading />;
  return <RecipesContent key={scope.workspaceId} scope={scope} />;
}

function RecipesContent({ scope }: { scope: WorkspaceScope }) {
  const router = useRouter();
  const { gate, data, api } = useRecipesData(scope);
  if (gate.status === "failed") return <RecipesLoadFailure title="Recipes" error={gate.error} onRetry={gate.retry} />;
  if (!data) return <RecipesLoading />;
  return (
    <RecipesPanel
      recipes={data.recipes}
      defaultRecipeId={data.defaultRecipeId}
      brandProfiles={data.brandProfiles}
      brandLooks={data.brandLooks}
      defaultLook={data.defaultLook}
      canEdit={data.canEdit}
      finishingAvailable={data.finishingAvailable}
      api={api}
      navigate={(href) => router.push(href)}
    />
  );
}
