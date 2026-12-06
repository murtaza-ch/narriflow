"use client";

import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Select } from "@narriflow/ui/components/select";
import { pickableFonts } from "@/lib/brand-uploads";
import {
  BrandFontsProvider,
  brandFontStyle,
  useBrandFont,
  type BrandFontChoice,
} from "./brand-fonts";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import type { UpgradePrompt } from "../../_components/upgrade";
import { Panel } from "./brand-kit-ui";
import { FontUploadButton } from "./font-manager";
import { useMembershipChange } from "./profile-membership";

const ROLES = [
  { role: "display", label: "Display", sample: "Headline" },
  { role: "body", label: "Body", sample: "Body text" },
  { role: "caption", label: "Caption", sample: "Caption" },
  { role: "fallback", label: "Fallback", sample: "Fallback" },
] as const;
type Role = (typeof ROLES)[number]["role"];
const SYSTEM = "system";
type Membership = {
  id: string;
  role: string;
  family: string;
  fingerprint: string;
};

function RoleSample({ font, sample }: { font?: Membership; sample: string }) {
  const loaded = useBrandFont(font ? { ...font, kind: "brand_font" } : null);
  return (
    <Text flex="1" minW="0" fontSize="22px" lineHeight="1.25" truncate style={loaded ? brandFontStyle(loaded) : undefined} color={font ? "fg" : "fg.muted"}>
      {sample}
    </Text>
  );
}

export function ProfileFontRoles({
  profileId,
  memberships,
  fonts,
  canManage,
  requirement,
  upgrade,
  capNote = null,
}: {
  profileId: string;
  memberships: Membership[];
  fonts: BrandFontChoice[];
  canManage: boolean;
  requirement: string | null;
  upgrade: UpgradePrompt | null;
  /** The plan's font cap where fonts are uploaded ("Your plan includes up to 2 custom fonts."); null without one. */
  capNote?: string | null;
}) {
  const { busy, run, put } = useMembershipChange("Font role could not be saved");
  async function assign(role: Role, id: string) {
    const current = memberships.find((font) => font.role === role);
    if (!id && !current) return;
    const resourceId = id || current?.id;
    if (!resourceId) return;
    await run(() =>
      put(profileId, {
        kind: "font",
        role,
        resourceId,
        position: ROLES.findIndex((item) => item.role === role),
        ...(!id ? { remove: true as const } : {}),
      }),
    );
  }
  return (
    <BrandFontsProvider fonts={fonts}>
      <Panel title="Fonts" action={canManage && !requirement ? <Flex align="center" gap="3" wrap="wrap" justify="flex-end"><FontUploadButton panel capNote={capNote} /></Flex> : null}>
        {requirement ? <PlanLimitNotice message={requirement} upgrade={upgrade} /> : null}
        {capNote && canManage && !requirement ? (
          <Text fontSize="12.5px" color="fg.muted">
            {capNote}
          </Text>
        ) : null}
        <Stack gap="1.5">
          {ROLES.map(({ role, label, sample }) => {
            const current = memberships.find((font) => font.role === role);
            // Uploads leave the picker without the entitlement; the font already in the role stays so it keeps showing.
            const options = pickableFonts(fonts.filter((font) => font.accessUrl || font.id === current?.id), !requirement, current ? [current.id] : []);
            return (
              <Flex key={role} align="center" gap="4" minW="0" ps="4" pe="2" py="2" minH="16" borderRadius="l2" bg="bg.soft">
                <Text w="16" flexShrink={0} fontSize="12px" fontWeight="500" color="fg.muted">
                  {label}
                </Text>
                <RoleSample font={current} sample={sample} />
                {canManage && options.length > 0 ? (
                  <Box w={{ base: "40", md: "56" }} flexShrink={0}>
                    <Select
                      ariaLabel={`${label} font`}
                      disabled={busy || (!!requirement && !current)}
                      value={current?.id ?? SYSTEM}
                      items={[
                        { label: "System font", value: SYSTEM },
                        ...options.map((font) => ({ label: `${font.family} · ${font.style}`, value: font.id })),
                      ]}
                      onValueChange={(value) => {
                        if (value && value !== (current?.id ?? SYSTEM)) void assign(role, value === SYSTEM ? "" : value);
                      }}
                    />
                  </Box>
                ) : (
                  <Text flexShrink={0} maxW="56" fontSize="12.5px" color="fg.muted" truncate>
                    {current?.family ?? "System font"}
                  </Text>
                )}
              </Flex>
            );
          })}
        </Stack>
        <Text fontSize="12.5px" color="fg.muted" mt="-1">
          Fonts in a role can be used on this brand&apos;s scenes and come first in the look editor&apos;s font list.
        </Text>
      </Panel>
    </BrandFontsProvider>
  );
}
