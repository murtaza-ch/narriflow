"use client";

import { describeApiFailure, isApiErrorCode, type Intent, type WorkspaceScope } from "@narriflow/api-client";
import type { AssetLibraryMutations, AssetLibraryQueries } from "@narriflow/api-client/asset-library";
import type { BrandLookView, BrandMutations, BrandProfileView, BrandQueries } from "@narriflow/api-client/brand";
import { Stack, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import type { InferDataFromTag, QueryClient } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { createContext, useContext, useState } from "react";

/** What a Brand Kit read resolves to, taken from the query factory so the screen never restates a response shape. */
export type BrandData<K extends keyof BrandQueries> = InferDataFromTag<
  unknown,
  ReturnType<BrandQueries[K]>["queryKey"]
>;

export interface BrandApiValue {
  scope: WorkspaceScope;
  queries: BrandQueries;
  mutations: BrandMutations;
  /** The Asset Library's reads, for the pickers that list the Workspace's own files. */
  library: AssetLibraryQueries;
  /** The Asset Library's commands: deleting an uploaded file from a picker is the library's delete. */
  libraryMutations: AssetLibraryMutations;
  queryClient: QueryClient;
  /** Marks every Brand Kit read (and the aggregates that show brand data) stale after a confirmed change. */
  invalidate: () => Promise<void>;
  /** A profile write's returned profile becomes the studio's; other Brand Kit reads are marked stale without a refetch. */
  applyProfile: (profile: BrandProfileView) => Promise<void>;
  /** A saved look: an update is written into the studio, a create reads that studio again; others are marked stale. */
  applyLook: (profileId: string, look: BrandLookView, options: { created: boolean }) => Promise<void>;
  createIntent: <TInput>() => Intent<TInput>;
}

/** Exported so tests can render components against a stub API without a Clerk-backed runtime. */
export const BrandApiContext = createContext<BrandApiValue | null>(null);

export function useBrandApi(): BrandApiValue {
  const value = useContext(BrandApiContext);
  if (!value) throw new Error("useBrandApi must be used inside a Brand Kit screen");
  return value;
}

/** One idempotency intent per form: the same key through retries until the command is confirmed. */
export function useIntent<TInput>(): Intent<TInput> {
  const { createIntent } = useBrandApi();
  return useState(() => createIntent<TInput>())[0];
}

/** The server's own message for a refused or failed command, with the screen's copy as the fallback. */
export function failureMessage(error: unknown, fallback = "Please try again."): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** A write the plan refused because the kit is over the plan's editable count (another tab or client changed the default). */
export function isKitLockedFailure(error: unknown): boolean {
  return isApiErrorCode(error, "brand_kit_locked");
}

/**
 * Tells the person a brand write was refused. A locked kit is not a failure to retry: it says so in the lock's own
 * words (make it the default or delete another) and `onLocked` reads the kit again, so the screen shows the lock
 * and its edit controls step aside. Anything else is the screen's own error toast.
 */
export function notifyBrandFailure(error: unknown, title: string, onLocked?: () => void) {
  if (isKitLockedFailure(error)) {
    onLocked?.();
    toaster.create({ type: "info", title: "This brand kit is locked", description: failureMessage(error) });
    return;
  }
  toaster.create({ type: "error", title, description: failureMessage(error) });
}

/**
 * A failed first load: a missing profile or style is the app's not-found page
 * (the API conceals foreign ones the same way); anything else says so plainly
 * and retrying is one click.
 */
export function BrandLoadFailure({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  if (describeApiFailure(error).kind === "missing") notFound();
  return (
    <Stack gap="4" role="alert" align="flex-start">
      <Text fontSize="13px" color="fg.muted">
        {what} could not be loaded.
      </Text>
      <Button size="sm" variant="subtle" onClick={onRetry}>
        Try again
      </Button>
    </Stack>
  );
}
