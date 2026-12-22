import { Field, Stack, Text } from "@chakra-ui/react";
import { addAdminStaff, updateAdminStaff } from "@narriflow/api-client/admin/staff";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  STAFF_ROLE_DESCRIPTIONS,
  STAFF_ROLE_LABELS,
  STAFF_ROLES,
  type StaffRole,
} from "@narriflow/validators/admin/permissions";
import { adminStaffAddSchema, type AdminStaffRow } from "@narriflow/validators/admin/staff";
import { useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { useWrite } from "../../lib/use-write";

function RoleField({ role, onChange }: { role: StaffRole; onChange(role: StaffRole): void }) {
  return (
    <Stack gap="1.5">
      <SegmentedControl
        aria-label="Role"
        value={role}
        items={STAFF_ROLES.map((value) => ({ value, label: STAFF_ROLE_LABELS[value] }))}
        onValueChange={(value) => onChange(value as StaffRole)}
      />
      <Text fontSize="12px" color="fg.muted">
        {STAFF_ROLE_DESCRIPTIONS[role]}
      </Text>
    </Stack>
  );
}

export function AddStaff() {
  const write = useWrite();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("viewer");

  return (
    <ActionDialog
      permission="staff.manage"
      trigger={<Button size="sm">Add staff member</Button>}
      title="Add staff member"
      description="They need a Narriflow account already."
      confirmLabel="Add to team"
      successMessage="Added to the team"
      ready={adminStaffAddSchema.shape.email.safeParse(email).success}
      onOpen={() => {
        setEmail("");
        setRole("viewer");
      }}
      onSubmit={({ reason, idempotencyKey }) => addAdminStaff(write(idempotencyKey), { email, role, reason })}
    >
      <Field.Root required>
        <Field.Label>Account email</Field.Label>
        <Input type="email" value={email} autoComplete="off" onChange={(event) => setEmail(event.target.value)} />
      </Field.Root>
      <RoleField role={role} onChange={setRole} />
    </ActionDialog>
  );
}

const nameOf = (member: AdminStaffRow) => member.name ?? member.email ?? member.userId;

const recipientOf = (member: AdminStaffRow) => ({
  name: nameOf(member),
  detail: member.name ? member.email : null,
  plan: STAFF_ROLE_LABELS[member.role],
  imageUrl: member.imageUrl,
});

/** Opened from a row's menu, which keeps the dialog mounted while its outcome is unknown. */
export interface MemberDialogProps {
  member: AdminStaffRow;
  open: boolean;
  onClose(unresolved: boolean): void;
}

export function ChangeRole({ member, ...dialog }: MemberDialogProps) {
  const write = useWrite();
  const [role, setRole] = useState(member.role);

  return (
    <ActionDialog
      {...dialog}
      permission="staff.manage"
      title="Change role"
      recipient={recipientOf(member)}
      confirmLabel="Change role"
      successMessage="Role changed"
      ready={role !== member.role}
      changes={
        role === member.role
          ? undefined
          : [{ label: "Role", before: STAFF_ROLE_LABELS[member.role], after: STAFF_ROLE_LABELS[role] }]
      }
      onSubmit={({ reason, idempotencyKey }) => updateAdminStaff(write(idempotencyKey), member.userId, { role, reason })}
    >
      <RoleField role={role} onChange={setRole} />
    </ActionDialog>
  );
}

export function SetAccess({ member, disabling, ...dialog }: MemberDialogProps & { disabling: boolean }) {
  const write = useWrite();
  const action = disabling ? "Disable" : "Enable";

  return (
    <ActionDialog
      {...dialog}
      permission="staff.manage"
      title={`${action} access`}
      recipient={recipientOf(member)}
      confirmLabel={`${action} access`}
      successMessage={disabling ? "Access disabled" : "Access enabled"}
      destructive={disabling}
      consequences={[
        disabling
          ? "They lose the dashboard on their next request. Their customer account is not touched."
          : `They can use the dashboard again as ${STAFF_ROLE_LABELS[member.role]}.`,
      ]}
      onSubmit={({ reason, idempotencyKey }) =>
        updateAdminStaff(write(idempotencyKey), member.userId, { disabled: disabling, reason })
      }
    />
  );
}
