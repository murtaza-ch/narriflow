"use client";

import { Box, Text } from "@chakra-ui/react";
import { Select } from "@narriflow/ui/components/select";
import { Globe, Sparkles } from "lucide-react";
import { LANGUAGE_OPTIONS } from "../../_shared/languages";
import { InlineLabel } from "../../_shared/settings-fields";

/** The language's own code in a small tile, so a long list scans quickly. */
function LanguageMark({ code }: { code: string }) {
  return (
    <Box w="32px" display="flex" justifyContent="center">
      <Text
        as="span"
        textStyle="data"
        fontSize="11px"
        fontWeight="600"
        color="fg.muted"
        bg="bg.muted"
        borderRadius="5px"
        minW="28px"
        py="0.5"
        textAlign="center"
        textTransform="uppercase"
      >
        {code}
      </Text>
    </Box>
  );
}

const languageItems = LANGUAGE_OPTIONS.map((option) => {
  const label = option.label.split(" · ")[0] ?? option.label;
  if (option.code === "auto") {
    return {
      label,
      value: option.code,
      description: "Recommended",
      icon: (
        <Box w="32px" display="flex" justifyContent="center" color="accent.fg">
          <Sparkles size={15} />
        </Box>
      ),
    };
  }
  return {
    label,
    value: option.code,
    icon: <LanguageMark code={option.code} />,
  };
});

interface LanguageSelectProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Names the field inside the trigger ("Spoken language  Auto-detect"), for a form with no label above it. */
  inlineLabel?: boolean;
}

/** Spoken-language picker: its name inside the trigger, or a globe beside an outside label. */
export function LanguageSelect({ value, onChange, disabled = false, inlineLabel = false }: LanguageSelectProps) {
  return (
    <Select
      ariaLabel="Spoken language"
      startElement={inlineLabel ? <InlineLabel>Spoken language</InlineLabel> : <Globe size={16} strokeWidth={1.75} />}
      items={languageItems}
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
      placeholder="Select language"
      disabled={disabled}
      size="md"
    />
  );
}
