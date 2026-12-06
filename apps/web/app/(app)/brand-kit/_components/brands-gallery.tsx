"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Flex, Grid, Stack } from "@chakra-ui/react";
import { ArrowUpRight, Plus } from "lucide-react";
import { DEFAULT_CAPTION_PRESET, type BrandTemplateSummary } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { kitIsLocked } from "@/lib/brand-uploads";
import { docsUrl } from "@/lib/docs-url";
import { FeatureHero } from "../../_components/feature-hero";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { UpgradeHero, useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { BrandKitVisual } from "../../_components/upgrade-visuals";
import { studioSetSummary } from "../[id]/studio-sections";
import type { BrandData } from "./brand-api";
import { BrandCard, NewBrandCard, type BrandCardProps } from "./brand-card";
import { NewBrandDialog } from "./new-brand-dialog";
import { DEFAULT_LOGO_PLACEMENT } from "./profile-editor";

type KitProfile = BrandData<"kit">["profiles"][number];

/** A brand's gallery card, from the Brand kit read and the workspace's saved looks. */
export function brandCardOf(profile: KitProfile, looks: readonly BrandTemplateSummary[], defaultProfileId: string | null, planHasKits = false): BrandCardProps {
  const defaultLook = looks.find((look) => look.id === profile.defaultTemplateId) ?? null;
  const logo = profile.identity.logo;
  return {
    href: `/brand-kit/${profile.id}`,
    name: profile.name,
    colors: profile.identity,
    logo: profile.logoUrl ? { ...DEFAULT_LOGO_PLACEMENT, ...(logo ? { position: logo.position, center: logo.center, opacity: logo.opacity, scalePct: logo.scalePct } : {}), url: profile.logoUrl } : null,
    // A brand without a look shows the look its studio starts from.
    preset: defaultLook?.captionPreset ?? DEFAULT_CAPTION_PRESET,
    isDefault: profile.id === defaultProfileId,
    approvalRequired: profile.approvalRule === "approval_required",
    // Over the plan's editable count: it can still be applied, made the default or deleted.
    locked: kitIsLocked(profile, planHasKits),
    summary: studioSetSummary({
      hasLogo: logo !== null,
      defaultLook: defaultLook ? { title: defaultLook.title ?? null } : null,
      lookCount: profile.templates.length,
      defaultIntroSceneTemplateId: profile.defaultIntroSceneTemplateId,
      defaultOutroSceneTemplateId: profile.defaultOutroSceneTemplateId,
      audio: profile.audio,
      fonts: profile.fonts,
      voice: profile.voice,
    }),
  };
}

/** Where another brand stands: room to create one, a plan limit an upgrade lifts, a plain limit, or no say (a viewer). */
export type NewBrandState = { kind: "create" } | { kind: "upgrade"; prompt: UpgradePrompt } | { kind: "limit"; message: string } | { kind: "none" };

/**
 * The Brands tab: one large live card per brand, ending with the card that
 * makes another. Without brands it is the feature's hero; on a plan without
 * them, its upgrade. `/brand-kit?new=1` opens the New brand dialog on arrival
 * when another brand can be made.
 */
export function BrandsGallery({
  profiles,
  looks,
  defaultProfileId,
  newBrand,
  planUpgrade,
  openNewBrand = false,
}: {
  profiles: KitProfile[];
  looks: readonly BrandTemplateSummary[];
  /** The stored default brand. */
  defaultProfileId: string | null;
  newBrand: NewBrandState;
  /** The upgrade when this plan has no brands at all; null when it has them. */
  planUpgrade: UpgradePrompt | null;
  /** Arrived asking for a new brand (`?new=1`). */
  openNewBrand?: boolean;
}) {
  const router = useRouter();
  const { openUpgrade } = useUpgrade();
  const [creating, setCreating] = useState(() => openNewBrand && !planUpgrade && newBrand.kind === "create");
  // Closing drops `?new=1`, so a reload or Back doesn't reopen it.
  const onCreatingChange = (open: boolean) => {
    setCreating(open);
    if (!open && openNewBrand) router.replace("/brand-kit", { scroll: false });
  };
  const dialog = <NewBrandDialog open={creating} onOpenChange={onCreatingChange} />;

  if (planUpgrade && profiles.length === 0) {
    return (
      <UpgradeHero
        title="Keep every clip on brand"
        points={["Keep your logo, colors, fonts, and caption styles in one place.", "Apply them to new projects automatically."]}
        ctaLabel="Upgrade to build your brand kit"
        visual={<BrandKitVisual />}
        prompt={planUpgrade}
      />
    );
  }
  if (profiles.length === 0) {
    return (
      <>
        <FeatureHero
          title="No brands yet"
          points={["Keep your logo, colors, fonts, and caption styles in one place.", "New projects with the brand start on brand, with its default look and music."]}
          visual={<BrandKitVisual />}
          action={
            <Flex align="center" gap="2" wrap="wrap">
              {newBrand.kind === "create" ? (
                <Button size="sm" onClick={() => setCreating(true)} aria-haspopup="dialog">
                  <Plus size={15} aria-hidden /> Create your first brand
                </Button>
              ) : null}
              <Button asChild size="sm" variant="ghost">
                <a href={docsUrl("brand-kit")} target="_blank" rel="noreferrer">
                  How brands work
                  <ArrowUpRight size={14} aria-hidden />
                </a>
              </Button>
            </Flex>
          }
        />
        {dialog}
      </>
    );
  }

  return (
    <Stack gap="5">
      {/* Brands kept after a downgrade stay listed and open read-only. */}
      {planUpgrade ? (
        <UpgradeHero
          title="Keep every clip on brand"
          points={["Your brands are kept. Upgrade to edit them and apply them to new projects."]}
          ctaLabel="Upgrade to build your brand kit"
          visual={<BrandKitVisual />}
          prompt={planUpgrade}
        />
      ) : null}
      {newBrand.kind === "limit" ? <PlanLimitNotice message={newBrand.message} upgrade={null} /> : null}
      <Grid templateColumns={{ base: "1fr", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" }} gap="4">
        {profiles.map((profile) => (
          <BrandCard key={profile.id} {...brandCardOf(profile, looks, defaultProfileId, !planUpgrade)} />
        ))}
        {newBrand.kind === "create" ? <NewBrandCard onClick={() => setCreating(true)} /> : null}
        {newBrand.kind === "upgrade" ? <NewBrandCard locked onClick={() => openUpgrade(newBrand.prompt)} /> : null}
      </Grid>
      {dialog}
    </Stack>
  );
}
