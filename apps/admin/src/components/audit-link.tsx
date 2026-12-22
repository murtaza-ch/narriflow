import { Link as ChakraLink } from "@chakra-ui/react";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** The audit event behind a change: its short ID, or the words given. */
export function AuditLink({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <ChakraLink asChild fontFamily={children ? undefined : "mono"} fontSize={children ? undefined : "12px"} color={children ? "fg" : "accent.fg"}>
      <Link to="/audit" search={{ open: id } as never} title={`Audit event ${id}`}>
        {children ?? id.slice(0, 8)}
      </Link>
    </ChakraLink>
  );
}
