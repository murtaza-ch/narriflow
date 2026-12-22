import { Box, InputGroup } from "@chakra-ui/react";
import { Input } from "@narriflow/ui/components/input";
import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const DEBOUNCE_MS = 300;

/** A page's search box. `/` focuses the first element with `data-page-search`. */
export function SearchField({
  value,
  placeholder,
  hint = placeholder,
  onChange,
}: {
  value: string;
  /** Short enough to read in 280px. */
  placeholder: string;
  /** Everything that can be searched, when the placeholder leaves some out. */
  hint?: string;
  onChange(value: string): void;
}) {
  const [text, setText] = useState(value);
  // The last value this field and the URL agreed on.
  const agreed = useRef(value);
  const report = useRef(onChange);
  report.current = onChange;

  useEffect(() => {
    // The URL moved on its own: back button, saved view, cleared filters.
    if (value === agreed.current) return;
    agreed.current = value;
    setText(value);
  }, [value]);

  useEffect(() => {
    const next = text.trim();
    if (next === agreed.current) return;
    const timer = setTimeout(() => {
      agreed.current = next;
      report.current(next);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <Box flex={{ base: "1 1 0", md: "0 0 280px" }} minW="0">
      <InputGroup startElement={<Search size={14} aria-hidden />}>
        <Input
          type="search"
          data-page-search=""
          aria-label={hint}
          title={hint === placeholder ? undefined : hint}
          placeholder={placeholder}
          maxLength={200}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </InputGroup>
    </Box>
  );
}
