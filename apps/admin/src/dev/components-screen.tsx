import { Flex, Heading, SegmentGroup, Stack, Text } from "@chakra-ui/react";
import { STAFF_ROLE_LABELS, STAFF_ROLES, type StaffRole } from "@narriflow/validators/admin/permissions";
import { useState } from "react";
import { AdminShell } from "../components/shell/admin-shell";
import { StaffProvider } from "../lib/staff";
import { ActionDemo } from "./action-demo";
import { DetailDemo, StatsDemo } from "./display-demo";
import { ListDemo } from "./list-demo";

/** The shared components inside the real shell, with a made-up staff member. */
export function ComponentsScreen() {
  const [role, setRole] = useState<StaffRole>("owner");

  return (
    <StaffProvider
      session={{
        staff: { userId: "user_fixture", email: "staff@example.test", name: "Fixture Staff", imageUrl: null, role },
        environment: "development",
      }}
    >
      <AdminShell>
        <Stack gap="8">
          <Flex justify="space-between" align="center" wrap="wrap" gap="3">
            <Stack gap="0.5">
              <Heading as="h1" textStyle="title" fontSize="22px">
                Components
              </Heading>
              <Text fontSize="13px" color="fg.muted">
                Development only. Fixture data.
              </Text>
            </Stack>
            <SegmentGroup.Root size="xs" value={role} onValueChange={(details) => setRole(details.value as StaffRole)}>
              <SegmentGroup.Indicator />
              <SegmentGroup.Items items={STAFF_ROLES.map((value) => ({ value, label: STAFF_ROLE_LABELS[value] }))} />
            </SegmentGroup.Root>
          </Flex>
          <ListDemo />
          <StatsDemo />
          <ActionDemo />
          <DetailDemo />
        </Stack>
      </AdminShell>
    </StaffProvider>
  );
}
