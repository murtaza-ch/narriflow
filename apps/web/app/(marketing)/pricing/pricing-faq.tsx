import { Heading, Stack, Text } from "@chakra-ui/react";
import { PROJECT_RETENTION_COPY } from "@narriflow/validators";

/** What happens to projects when a subscription ends. Words come from the shared retention copy. */
export function PricingFaq() {
  return (
    <Stack gap="6" as="section" aria-labelledby="pricing-faq">
      <Text as="h2" id="pricing-faq" textStyle="eyebrow" color="fg.muted">
        Questions
      </Text>
      <Stack gap="6" maxW="720px">
        {PROJECT_RETENTION_COPY.faq.map((item) => (
          <Stack key={item.q} gap="1.5">
            <Heading as="h3" textStyle="title" fontSize="15px">
              {item.q}
            </Heading>
            <Text fontSize="13px" color="fg.muted" lineHeight="1.6">
              {item.a}
            </Text>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
}
