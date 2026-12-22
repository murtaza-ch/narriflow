"use client";

import Link from "next/link";
import { Box, Flex, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import { BarChart3, CircleAlert, CreditCard, Sparkles } from "lucide-react";
import { PLAN_CATALOG, PRICING_TIER_ORDER, lowestTier, type PricingTier } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { UpgradeButton } from "./upgrade";
import { CHROME_SLOT, chromeVar } from "@/lib/chrome-layout-hint";
import { usagePalette } from "./usage-palette";

/**
 * The cheapest plan above `tier` whose monthly allowance still has room after
 * `spentCredits` (settled plus reserved, which can exceed the current limit
 * after a downgrade), or `null` when no plan does. `allowance` is the current
 * month's limit and the part of it staff granted, which an upgrade keeps.
 */
export function creditsUpgradeTier(
  tier: PricingTier,
  spentCredits: number,
  allowance: { limit: number; granted: number } = { limit: 0, granted: 0 },
): PricingTier | null {
  const current = PRICING_TIER_ORDER.indexOf(tier);
  return lowestTier(
    (plan) =>
      PRICING_TIER_ORDER.indexOf(plan.tier) > current &&
      plan.limits.monthlyCredits + allowance.granted > spentCredits &&
      plan.limits.monthlyCredits > allowance.limit - allowance.granted,
  );
}

// An explicit locale so the server render and the browser agree.
const formatCredits = (credits: number) => credits.toLocaleString("en-US");

/**
 * The header balance in a box at least as wide as "0,000" in tabular figures,
 * the same in the placeholder and the real pill, so balances up to four digits
 * fill in without moving the search field and Invite beside it. The widest
 * case sets the width: a hidden "0,000" and the balance share one grid cell.
 */
function BalanceBox({ children, placeholder = false }: { children: string; placeholder?: boolean }) {
  return (
    <Box
      as="span"
      display="inline-grid"
      fontVariantNumeric="tabular-nums"
      justifyItems="start"
      // The placeholder takes the last ready balance's width (chrome-layout-hint);
      // the real balance keeps its own and is what gets measured.
      {...(placeholder ? { minW: chromeVar("balance", "0px") } : { [CHROME_SLOT]: "balance" })}
    >
      <Box as="span" gridArea="1 / 1" visibility="hidden" aria-hidden>
        0,000
      </Box>
      <Box as="span" gridArea="1 / 1">
        {children}
      </Box>
    </Box>
  );
}

/**
 * What the menu says about this month's credits. Settled and reserved amounts
 * are reported as they are, even past the allowance (a downgrade can leave
 * 900 used against 300); only the bar is capped.
 */
export function creditsPresentation({
  usedCredits,
  reservedCredits,
  limitCredits,
}: { usedCredits: number; reservedCredits: number; limitCredits: number }) {
  const spent = usedCredits + reservedCredits;
  const pct = limitCredits > 0 ? Math.min(100, (spent / limitCredits) * 100) : 0;
  const palette = usagePalette(pct);
  return {
    pct,
    palette,
    /** Stated in words too, so the warning never rests on color alone. */
    status: pct >= 100 ? "No credits left" : palette === "warning" ? "Running low" : null,
    usage: `${formatCredits(usedCredits)} of ${formatCredits(limitCredits)} used${
      reservedCredits > 0 ? ` · ${formatCredits(reservedCredits)} reserved` : ""
    }`,
  };
}

/**
 * Header credit balance (Vizard's pattern): the balance opens a card with the
 * plan, the refresh date and a meter, plus one action: a gold Upgrade for an
 * owner when a higher plan has room for this month's credits, otherwise a link
 * to billing or usage.
 */
export function CreditsMenu({
  remainingCredits,
  usedCredits,
  reservedCredits,
  limitCredits,
  grantedCredits = 0,
  renewsAt,
  tier,
  canManageBilling,
  askOwner = false,
}: {
  remainingCredits: number;
  usedCredits: number;
  reservedCredits: number;
  limitCredits: number;
  /** The part of `limitCredits` staff granted for this month. */
  grantedCredits?: number;
  renewsAt: string;
  tier: PricingTier;
  canManageBilling: boolean;
  /** Not the owner: when a bigger plan would help, say who can get one. */
  askOwner?: boolean;
}) {
  const allowance = { limit: limitCredits, granted: grantedCredits };
  const askOwnerTier = askOwner ? creditsUpgradeTier(tier, usedCredits + reservedCredits, allowance) : null;
  const upgradeTier = canManageBilling ? creditsUpgradeTier(tier, usedCredits + reservedCredits, allowance) : null;
  const { pct, palette, status, usage } = creditsPresentation({ usedCredits, reservedCredits, limitCredits });
  const refreshesOn = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(renewsAt));
  const balance = formatCredits(remainingCredits);
  // The bar's two parts: settled credits, then the ones held for videos in progress.
  const usedPct = limitCredits > 0 ? Math.min(pct, (usedCredits / limitCredits) * 100) : 0;
  const reservedPct = Math.max(0, pct - usedPct);

  return (
    <Flex align="center" gap="1" p="0.5" borderRadius="control" bg="bg.soft" {...{ [CHROME_SLOT]: "credits" }}>
      <Popover.Root positioning={{ placement: "bottom-end", offset: { mainAxis: 8 } }}>
        <Popover.Trigger asChild>
          <Button {...{ [CHROME_SLOT]: "credits-trigger" }} variant="ghost" size="xs" h="28px" px="2.5" fontWeight="500" color={palette === "accent" ? "fg" : `${palette}.fg`} aria-label={`${balance} credits left${status ? `. ${status}` : ""}`}>
            {status ? <CircleAlert size={13} aria-hidden /> : <Sparkles size={13} aria-hidden />}
            <BalanceBox>{balance}</BalanceBox>
            <Text as="span" color="fg.muted" fontWeight="400" display={{ base: "none", xl: "inline" }}>credits</Text>
          </Button>
        </Popover.Trigger>
        <Portal>
          <Popover.Positioner>
            <Popover.Content w="300px" p="5">
              <Stack gap="4">
                <Stack gap="1">
                  <Flex align="center" justify="space-between" gap="2">
                    <Text fontSize="16px" fontWeight="600" fontVariantNumeric="tabular-nums">
                      {balance} credits left
                    </Text>
                    <Text fontSize="11px" fontWeight="500" px="2" py="0.5" borderRadius="full" bg="bg.soft" color="fg.muted">
                      {PLAN_CATALOG[tier].name}
                    </Text>
                  </Flex>
                  <Text fontSize="13px" color="fg.muted">Refreshes on {refreshesOn}</Text>
                </Stack>
                <Box>
                  {/* The kit Meter's track disappears on the raised popover fill. */}
                  <Box
                    role="meter"
                    aria-label="Monthly credits used"
                    aria-valuenow={Math.round(pct)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    h="6px"
                    borderRadius="full"
                    bg="bg.emphasized"
                    overflow="hidden"
                  >
                    <Flex h="full" w={`${pct}%`} gap="2px">
                      {usedPct > 0 ? <Box h="full" flex={usedPct} borderRadius="full" bg={`${palette}.solid`} /> : null}
                      {reservedPct > 0 ? <Box h="full" flex={reservedPct} borderRadius="full" bg={`${palette}.solid`} opacity={0.4} /> : null}
                    </Flex>
                  </Box>
                  <Text mt="2" fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums" title={reservedCredits > 0 ? "Reserved credits are held for videos still processing." : undefined}>
                    {usage}
                  </Text>
                  {status ? (
                    <Text mt="0.5" fontSize="12px" fontWeight="500" color={`${palette}.fg`}>{status}</Text>
                  ) : null}
                  {status && askOwnerTier ? (
                    <Text mt="0.5" fontSize="12px" color="fg.muted">
                      Ask the workspace owner to upgrade to {PLAN_CATALOG[askOwnerTier].name} for more credits.
                    </Text>
                  ) : null}
                </Box>
                <Stack gap="2">
                  {upgradeTier ? <UpgradeButton tier={upgradeTier} w="full">Upgrade</UpgradeButton> : null}
                  <Flex gap="2">
                    <Button asChild size="sm" variant="subtle" flex="1">
                      <Link href="/settings/usage">
                        <BarChart3 size={14} aria-hidden /> Usage
                      </Link>
                    </Button>
                    {canManageBilling ? (
                      <Button asChild size="sm" variant="subtle" flex="1">
                        <Link href="/settings/billing">
                          <CreditCard size={14} aria-hidden /> Billing
                        </Link>
                      </Button>
                    ) : null}
                  </Flex>
                </Stack>
              </Stack>
            </Popover.Content>
          </Popover.Positioner>
        </Portal>
      </Popover.Root>
      {upgradeTier ? <UpgradeButton tier={upgradeTier} size="xs" h="28px" px="2.5">Upgrade</UpgradeButton> : null}
    </Flex>
  );
}

/**
 * The balance pill while the Workspace opens: the trigger's own box (a soft
 * 32px pill around a 28px button) and the same balance box. It opens nothing.
 * The balance box and the space after the trigger take the last ready
 * render's widths (chrome-layout-hint): the gold Upgrade button and a long
 * balance; without a hint they are "0,000" and nothing.
 */
export function CreditsMenuPlaceholder() {
  return (
    <Flex align="center" p="0.5" borderRadius="control" bg="bg.soft" aria-hidden>
      <Bone borderRadius="control">
        <Button asChild variant="ghost" size="xs" h="28px" px="2.5" fontWeight="500">
          <span>
            <Sparkles size={13} />
            <BalanceBox placeholder>0</BalanceBox>
            <Text as="span" fontWeight="400" display={{ base: "none", xl: "inline" }}>credits</Text>
          </span>
        </Button>
      </Bone>
      {/* The Upgrade button's gap, then its box. */}
      <Flex flexShrink={0} justify="flex-end" w={chromeVar("upgrade", "0px")}>
        <Bone h="28px" w="max(0px, calc(100% - 4px))" borderRadius="control" />
      </Flex>
    </Flex>
  );
}
