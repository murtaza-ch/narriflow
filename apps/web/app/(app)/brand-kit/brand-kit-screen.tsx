"use client";

import { Box, Stack } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { planUpgradeHighlight } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { PageHeader } from "@narriflow/ui/components/page-header";
import { ADD_FONTS_HREF, kitLockedMessage } from "@/lib/brand-uploads";
import { featureUpgradePrompt } from "@/lib/feature-upgrade-prompt";
import { PlanLimitNotice } from "../_components/plan-limit-notice";
import { LockedButton, type UpgradePrompt } from "../_components/upgrade";
import { useWorkspaceBootstrap } from "../_components/usage";
import { AccessNote } from "../settings/_components/access-note";
import { BrandLoadFailure, useBrandApi } from "./_components/brand-api";
import { BrandApiProvider, useBrandScope } from "./_components/brand-api-provider";
import { BrandTabs } from "./_components/brand-kit-ui";
import { BrandsGallery, type NewBrandState } from "./_components/brands-gallery";
import { catalogBrandsOf } from "./_components/catalog-looks";
import { TemplateGallery } from "./_components/template-gallery";
import { BrandKitListLoading } from "./_components/brand-kit-list-loading";

const TABS = ["profiles", "styles"] as const;
type Tab = (typeof TABS)[number];

/**
 * Brand kit: brands and caption styles of the selected Workspace, read as one aggregate. Fonts live in the Asset
 * library, so the old `?tab=fonts` link goes there.
 */
export function BrandKitScreen() {
  const scope = useBrandScope();
  const router = useRouter();
  const fontsTab = useSearchParams().get("tab") === "fonts";
  useEffect(() => {
    if (fontsTab) router.replace(ADD_FONTS_HREF);
  }, [fontsTab, router]);
  if (!scope || fontsTab) return <BrandKitListLoading />;
  return (
    <BrandApiProvider key={scope.workspaceId} scope={scope}>
      <BrandKitContent />
    </BrandApiProvider>
  );
}

function BrandKitContent() {
  const { queries, scope } = useBrandApi();
  const params = useSearchParams();
  const requested = params.get("tab");
  const tab: Tab = TABS.includes(requested as Tab) ? (requested as Tab) : "profiles";
  const kitQuery = useQuery(queries.kit());
  const bootstrap = useWorkspaceBootstrap(scope);

  if (kitQuery.isError || bootstrap.isError) {
    return (
      <BrandLoadFailure
        what="The Brand kit"
        error={kitQuery.error ?? bootstrap.error}
        onRetry={() => {
          void kitQuery.refetch();
          void bootstrap.refetch();
        }}
      />
    );
  }
  if (!kitQuery.data || !bootstrap.data) return <BrandKitListLoading />;
  const { profiles, defaultProfileId, templates, access, plan } = kitQuery.data;
  const { workspace, capabilities } = bootstrap.data;

  const mayManageBrand = access.canManageBrand;
  const canManageBilling = access.canManageBilling;
  const fontRequirement = plan.customFonts;
  // Brands are plan-gated by the same policy the services refuse with, including the shared-Workspace rule.
  const brandsRequirement = plan.profiles;
  const brandsTier = brandsRequirement?.requiredTier ?? null;
  const planUpgrade: UpgradePrompt | null = brandsRequirement
    ? { tier: brandsTier, headline: "Upgrade to build your brand kit", highlight: brandsTier ? planUpgradeHighlight(brandsTier, "brandProfiles") : undefined, canManageBilling }
    : null;
  // The count boundary for one more brand, with the same copy the services refuse with.
  const countRequirement = plan.profileCount;
  const newBrand: NewBrandState = !mayManageBrand || brandsRequirement
    ? { kind: "none" }
    : countRequirement === null
      ? { kind: "create" }
      : countRequirement.requiredTier
        ? { kind: "upgrade", prompt: { tier: countRequirement.requiredTier, headline: "Upgrade to add more brands", highlight: planUpgradeHighlight(countRequirement.requiredTier, "brandProfiles"), canManageBilling } }
        : { kind: "limit", message: `${countRequirement.message} Delete a brand to add another.` };
  // Caption styles follow brand-template.service.ts: the feature and its count, not the shared-workspace branding rule.
  const styleRequirement = plan.styleCreate;
  const styleUpgrade = styleRequirement?.requiredTier
    ? {
        tier: styleRequirement.requiredTier,
        headline: "Upgrade to save your own caption styles",
        highlight: planUpgradeHighlight(styleRequirement.requiredTier, "brandTemplates"),
        canManageBilling,
      }
    : null;
  // Use in a brand needs brands and room for one more style: the one tier that clears both.
  const brandStyleRequirement = plan.brandStyleCreate;
  const brandStyleTier = brandStyleRequirement?.requiredTier ?? null;
  const brandUseBlocked = brandStyleRequirement
    ? {
        upgrade: brandStyleTier
          ? {
              tier: brandStyleTier,
              headline: brandsRequirement ? "Upgrade to build your brand kit" : "Upgrade to save more looks",
              highlight: planUpgradeHighlight(brandStyleTier, styleRequirement ? "brandTemplates" : "brandProfiles"),
              canManageBilling,
            }
          : null,
      }
    : null;
  const customStylesUpgrade = featureUpgradePrompt(workspace.pricingTier, "brand.customTemplates", "Upgrade to use your own caption styles");
  const newStyleAction = !mayManageBrand ? null : styleRequirement === null ? (
    <Button asChild><Link href="/brand-kit/styles/new">New style</Link></Button>
  ) : styleUpgrade ? (
    <LockedButton prompt={styleUpgrade}>
      New style
    </LockedButton>
  ) : null;
  const fontUpgrade = fontRequirement?.requiredTier
    ? { tier: fontRequirement.requiredTier, headline: "Upgrade to use custom fonts", highlight: planUpgradeHighlight(fontRequirement.requiredTier, "brand.customFonts"), canManageBilling }
    : null;

  const profileByStyle = Object.fromEntries(profiles.flatMap((profile) => profile.templates.map((style) => [style.id, profile.name] as const)));
  const catalogBrands = catalogBrandsOf(profiles, templates.mine, !brandsRequirement);
  // The Brands tab ends with its own "New brand" card; the other tabs keep their one action in the header.
  const actions = { profiles: undefined, styles: newStyleAction ?? undefined }[tab];

  return (
    <Stack gap="8">
      <Box animation="fade-up" animationFillMode="backwards">
        <PageHeader title="Brand kit" actions={actions} />
        <AccessNote access={workspace} capability="brand.manage" action="change the brand kit" mt="4" />
      </Box>

      <Stack gap="6" animation="fade-up" animationFillMode="backwards" style={{ animationDelay: "60ms" }}>
        <BrandTabs
          label="Brand kit"
          tabs={[
            { label: "Brand profiles", href: "/brand-kit", active: tab === "profiles", count: profiles.length },
            { label: "Styles", href: "/brand-kit?tab=styles", active: tab === "styles", count: templates.mine.length },
          ]}
        />

        {tab === "profiles" ? (
          <BrandsGallery profiles={profiles} looks={templates.mine} defaultProfileId={defaultProfileId} newBrand={newBrand} planUpgrade={planUpgrade} openNewBrand={params.get("new") === "1"} />
        ) : null}

        {tab === "styles" ? (
          <Stack gap="5">
            {mayManageBrand && styleRequirement && !styleRequirement.requiredTier ? <PlanLimitNotice message={`${styleRequirement.message} Delete a style to add another.`} upgrade={null} /> : null}
            <TemplateGallery
              mine={templates.mine}
              defaultId={templates.defaultId}
              profileByStyle={profileByStyle}
              access={{
                canManage: mayManageBrand,
                // Choosing the workspace default is a workspace setting (brand-template.service.ts setDefault).
                canSetDefault: capabilities["workspace.manage"],
                customUpgrade: customStylesUpgrade ? { ...customStylesUpgrade, canManageBilling } : null,
                duplicateBlocked: styleRequirement ? { upgrade: styleUpgrade } : null,
                uploadsBlocked: fontRequirement ? { upgrade: fontUpgrade } : null,
              }}
              catalog={{
                brands: catalogBrands,
                access: { canManage: mayManageBrand, createBlocked: styleRequirement ? { upgrade: styleUpgrade } : null, brandUseBlocked, lockedMessage: kitLockedMessage(workspace.pricingTier) },
              }}
            />
          </Stack>
        ) : null}

      </Stack>
    </Stack>
  );
}
