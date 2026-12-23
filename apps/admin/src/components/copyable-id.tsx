import { HStack, IconButton, Text, VisuallyHidden } from "@chakra-ui/react";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export function CopyableId({
  value,
  label = "ID",
  full = false,
}: {
  value: string;
  label?: string;
  /** Show all of it, for a short key people read. */
  full?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Without clipboard access the value is still selectable.
    }
  }

  return (
    <HStack as="span" display="inline-flex" gap="0.5" minW="0" maxW="full">
      <Text as="span" fontFamily="mono" fontSize="12px" lineHeight="18px" color="fg.muted" truncate minW="0" maxW={full ? undefined : "24ch"} title={value}>
        {value}
      </Text>
      <IconButton
        aria-label={`Copy ${label}`}
        size="xs"
        variant="ghost"
        flexShrink={0}
        boxSize="6"
        minW="6"
        minH="6"
        onClick={copy}
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </IconButton>
      <VisuallyHidden aria-live="polite">{copied ? "Copied" : ""}</VisuallyHidden>
    </HStack>
  );
}
