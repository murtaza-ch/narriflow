import { Text } from "@chakra-ui/react";
import { formatMoney } from "../lib/format";

/** `amountMinor` is in the currency's smallest unit, such as cents. */
export function Money({ amountMinor, currency }: { amountMinor: number; currency?: string }) {
  return (
    <Text as="span" fontVariantNumeric="tabular-nums" whiteSpace="nowrap">
      {formatMoney(amountMinor, currency)}
    </Text>
  );
}
