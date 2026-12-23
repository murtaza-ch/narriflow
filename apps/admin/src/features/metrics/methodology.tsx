import { Box, List, Popover, Portal } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Info } from "lucide-react";

const POINTS = [
  "Revenue and MRR are list prices. Coupons, refunds and tax are not taken off.",
  "Cost is metered compute and transcription, at rate-card prices or scaled to the provider invoices entered.",
  "AI model use is not tracked per workspace, so cost and margin leave it out.",
  "Past months of MRR are rebuilt from billing changes at today's prices.",
  "Compute records are kept 30 days and Free projects go after 72 hours, so older days and long periods can read low.",
];

/** Everything an estimate on this page leaves out, in one place. */
export function Methodology() {
  return (
    <Popover.Root positioning={{ placement: "bottom-end" }}>
      <Popover.Trigger asChild>
        <Button size="xs" variant="ghost" color="fg.muted">
          <Info size={14} aria-hidden />
          How this is estimated
        </Button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content w="min(360px, calc(100vw - 32px))">
            <Popover.Body p="4">
              <Popover.Title fontSize="13px" fontWeight="600" mb="2">
                How this is estimated
              </Popover.Title>
              <Box fontSize="13px" lineHeight="20px" color="fg.muted">
                <List.Root gap="2" ps="4">
                  {POINTS.map((point) => (
                    <List.Item key={point}>{point}</List.Item>
                  ))}
                </List.Root>
              </Box>
            </Popover.Body>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
