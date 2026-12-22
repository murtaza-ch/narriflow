import { Card, Flex } from "@chakra-ui/react";
import type { ReactNode } from "react";

/** A titled card. Charts, side columns and detail sections all sit in one. */
export function Panel({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card.Root as="section" aria-label={title} minW="0">
      <Card.Header p="4" pb="3">
        <Flex justify="space-between" align="flex-start" gap="3">
          <Flex direction="column" gap="0.5" minW="0">
            <Card.Title as="h2">{title}</Card.Title>
            {description ? <Card.Description fontSize="12px">{description}</Card.Description> : null}
          </Flex>
          {actions}
        </Flex>
      </Card.Header>
      <Card.Body p="4" pt="0">
        {children}
      </Card.Body>
    </Card.Root>
  );
}
