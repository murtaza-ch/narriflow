"use client";

import { Stack, Text } from "@chakra-ui/react";
import { contentPackSchema, finishingSettingsSchema } from "@narriflow/validators";
import { recipeLine } from "./recipe-picker";

/**
 * What a saved Upload Session was opened with, in words: its brand and what it
 * makes. Null when the saved settings can't be read (an assistant handoff that
 * named a Recipe shows no line).
 */
export function frozenSetupSummary(setup: Record<string, unknown>, profiles: Array<{ id: string; name: string }>): { brand: string; line: string } | null {
  const context = setup.generationContext as { contentPack?: unknown; languageCode?: unknown; finishing?: unknown } | undefined;
  const pack = contentPackSchema.safeParse(context?.contentPack);
  if (!pack.success) return null;
  const finishing = finishingSettingsSchema.safeParse(context?.finishing);
  const profileId = typeof setup.brandProfileId === "string" ? setup.brandProfileId : null;
  return {
    brand: profileId ? (profiles.find((profile) => profile.id === profileId)?.name ?? "Its brand") : "No brand",
    line: recipeLine({
      languageCode: typeof context?.languageCode === "string" ? context.languageCode : null,
      contentPack: pack.data,
      finishing: finishing.success ? finishing.data : null,
    }),
  };
}

/** The form's place while a reselected file continues its paused upload: its frozen settings, read-only. */
export function FrozenUploadSetup({ setup, profiles }: { setup: Record<string, unknown>; profiles: Array<{ id: string; name: string }> }) {
  const summary = frozenSetupSummary(setup, profiles);
  return (
    <Stack gap="1" px="3" py="2.5" borderRadius="l2" bg="bg.soft">
      <Text fontSize="13px" color="fg">
        This upload continues with the settings it started with.
      </Text>
      {summary ? (
        <Text fontSize="12px" color="fg.muted">
          {summary.brand} · {summary.line}
        </Text>
      ) : null}
    </Stack>
  );
}
