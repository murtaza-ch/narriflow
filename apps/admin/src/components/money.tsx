import { Text } from "@chakra-ui/react";
import { formatMoney } from "../lib/format";

/** `amountMinor` is in the currency's smallest unit, such as cents. `exact` keeps them on a billing record. */
export function Money({ amountMinor, currency, exact }: { amountMinor: number; currency?: string; exact?: boolean }) {
  return (
    <Text as="span" fontVariantNumeric="tabular-nums" whiteSpace="nowrap">
      {formatMoney(amountMinor, currency, { exact })}
    </Text>
  );
}
