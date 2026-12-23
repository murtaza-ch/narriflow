import { Avatar, Box, Flex, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

export interface RecipientProps {
  name: string;
  /** Owner or email. */
  detail?: ReactNode;
  plan?: ReactNode;
  imageUrl?: string | null;
}

/** Who a change is about: the first thing a dialog that makes one shows. */
export function Recipient({ name, detail, plan, imageUrl }: RecipientProps) {
  return (
    <Flex align="center" gap="3" minH="14" px="3" py="2" bg="bg.soft" borderRadius="l2" minW="0">
      <Avatar.Root shape="rounded" size="xs" flexShrink={0} aria-hidden>
        <Avatar.Fallback name={name} />
        {imageUrl ? <Avatar.Image src={imageUrl} alt="" /> : null}
      </Avatar.Root>
      <Box flex="1" minW="0" fontSize="13px" lineHeight="20px">
        <Text fontWeight="500" overflowWrap="anywhere">
          {name}
        </Text>
        {detail ? (
          <Text fontSize="12px" lineHeight="16px" color="fg.muted" overflowWrap="anywhere">
            {detail}
          </Text>
        ) : null}
      </Box>
      {plan ? (
        <Text fontSize="12px" lineHeight="16px" color="fg.muted" flexShrink={0}>
          {plan}
        </Text>
      ) : null}
    </Flex>
  );
}
