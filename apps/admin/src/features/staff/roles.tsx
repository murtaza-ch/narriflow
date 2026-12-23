import { Box, Stack, Table, Text, VisuallyHidden } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import {
  STAFF_PERMISSIONS,
  STAFF_ROLE_DESCRIPTIONS,
  STAFF_ROLE_LABELS,
  STAFF_ROLES,
  type StaffRole,
  staffCan,
} from "@narriflow/validators/admin/permissions";
import { Check, Minus } from "lucide-react";
import { useState } from "react";
import { DetailDrawer } from "../../components/detail-drawer";
import { PERMISSION_LABELS } from "../../lib/permission-copy";

/** Each role includes the ones below it, so a permission starts at one role. */
const rows = STAFF_PERMISSIONS.map((permission) => ({
  permission,
  from: STAFF_ROLES.find((role) => staffCan(role, permission)) as StaffRole,
}));

/** What each role grants, from the same map the API checks. */
export function RoleMatrix() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        What each role can do
      </Button>
      <DetailDrawer open={open} title="What each role can do" onClose={() => setOpen(false)}>
        <Stack as="dl" gap="2" fontSize="13px" lineHeight="20px">
          {STAFF_ROLES.map((role) => (
            <Box key={role} display="flex" gap="3">
              <Text as="dt" fontWeight="500" w="16" flexShrink={0}>
                {STAFF_ROLE_LABELS[role]}
              </Text>
              <Text as="dd" color="fg.muted">
                {STAFF_ROLE_DESCRIPTIONS[role]}
              </Text>
            </Box>
          ))}
        </Stack>
        <Matrix />
        <Text fontSize="12px" lineHeight="16px" color="fg.muted">
          Owners listed in the API configuration cannot be changed here, so nobody can be locked out.
        </Text>
      </DetailDrawer>
    </>
  );
}

function Matrix() {
  return (
    <Table.Root size="sm" fontSize="13px" lineHeight="20px" css={{ "& tr": { background: "transparent" }, "& td, & th": { paddingBlock: "8px" } }}>
      <Table.Caption srOnly>Permissions by role</Table.Caption>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeader ps="0" fontSize="12px" fontWeight="400">
            Permission
          </Table.ColumnHeader>
          {STAFF_ROLES.map((role) => (
            <Table.ColumnHeader key={role} textAlign="center" px="1" w={{ base: "13", sm: "20" }} fontSize="12px" fontWeight="400">
              {STAFF_ROLE_LABELS[role]}
            </Table.ColumnHeader>
          ))}
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map(({ permission, from }, index) => (
          // A stronger rule where the next role's permissions begin.
          <Table.Row key={permission} css={index > 0 && from !== rows[index - 1]?.from ? { "& > *": { borderTopWidth: "2px", borderTopColor: "var(--chakra-colors-border-muted)" } } : undefined}>
            <Table.Cell as="th" ps="0" textAlign="start" fontWeight="400">
              {PERMISSION_LABELS[permission]}
            </Table.Cell>
            {STAFF_ROLES.map((role) => (
              <Table.Cell key={role} textAlign="center" px="1">
                {staffCan(role, permission) ? (
                  <Box display="inline-flex" verticalAlign="middle" color="fg">
                    <Check size={14} aria-hidden />
                    <VisuallyHidden>Yes</VisuallyHidden>
                  </Box>
                ) : (
                  <Box display="inline-flex" verticalAlign="middle" color="fg.subtle">
                    <Minus size={14} aria-hidden />
                    <VisuallyHidden>No</VisuallyHidden>
                  </Box>
                )}
              </Table.Cell>
            ))}
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Root>
  );
}
