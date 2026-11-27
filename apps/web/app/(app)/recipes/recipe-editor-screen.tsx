"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { SearchX } from "lucide-react";
import type { WorkspaceScope } from "@narriflow/api-client/core";
import { Button } from "@narriflow/ui/components/button";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import { useWorkspaceScope } from "@/app/_components/api-provider";
import { RecipeEditor, type RecipeEditorTarget } from "./recipe-editor";
import RecipeEditorLoading from "./recipe-editor-loading";
import { RecipesLoadFailure, useRecipesData } from "./recipes-data";
import { findStarter, newRecipeDraft } from "./starters";
import { storedDraftKey } from "./stored-draft";

/**
 * The Recipe editor at `/recipes/new` (optionally `?starter=<id>`) and
 * `/recipes/[id]`. There is no single-Recipe read: the Recipe comes from the
 * Workspace's list, so an unknown or deleted id is simply not in it.
 */
export function RecipeEditorScreen({ mode }: { mode: "new" | "edit" }) {
  const scope = useWorkspaceScope();
  if (!scope) return <RecipeEditorLoading />;
  return <RecipeEditorContent key={scope.workspaceId} scope={scope} mode={mode} />;
}

function RecipeEditorContent({ scope, mode }: { scope: WorkspaceScope; mode: "new" | "edit" }) {
  const router = useRouter();
  const params = useParams<{ id?: string }>();
  const search = useSearchParams();
  const { gate, data, api } = useRecipesData(scope);
  const [reloads, setReloads] = useState(0);

  if (gate.status === "failed") return <RecipesLoadFailure title="Recipe" error={gate.error} onRetry={gate.retry} />;
  if (!data) return <RecipeEditorLoading />;

  let target: RecipeEditorTarget;
  let key: string;
  let draftKey: string;
  if (mode === "edit") {
    const recipe = data.recipes.find((candidate) => candidate.id === params.id);
    if (!recipe) {
      return (
        <EmptyState
          icon={<SearchX />}
          title="This Recipe doesn't exist"
          description="It may have been deleted, or it belongs to another Workspace."
          action={
            <Button asChild size="sm" variant="subtle">
              <Link href="/recipes">Back to Recipes</Link>
            </Button>
          }
        />
      );
    }
    target = { kind: "edit", recipe };
    key = `${recipe.id}:${reloads}`;
    draftKey = storedDraftKey(scope.workspaceId, { recipeId: recipe.id });
  } else {
    const starter = findStarter(search.get("starter"));
    target = { kind: "new", ...newRecipeDraft(starter, data) };
    key = `new:${starter?.starter.id ?? "blank"}`;
    draftKey = storedDraftKey(scope.workspaceId, { starterId: starter?.starter.id ?? null });
  }

  return (
    <RecipeEditor
      key={key}
      target={target}
      draftKey={draftKey}
      brandProfiles={data.brandProfiles}
      brandLooks={data.brandLooks}
      defaultLook={data.defaultLook}
      canEdit={data.canEdit}
      access={data.access}
      finishingAvailable={data.finishingAvailable}
      queueAccounts={data.queueAccounts}
      api={api}
      navigate={(href, how) => (how === "replace" ? router.replace(href) : router.push(href))}
      onReload={async () => {
        // Only a read that succeeded reopens the editor; a failed one keeps the draft.
        await api.reload();
        setReloads((count) => count + 1);
      }}
    />
  );
}
