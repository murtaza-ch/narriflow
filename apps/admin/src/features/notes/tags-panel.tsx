import { Badge, Field, Flex, Text } from "@chakra-ui/react";
import { addAdminTag, adminTagsOptions, removeAdminTag } from "@narriflow/api-client/admin/notes";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ADMIN_TAG_MAX, type AdminSubject, adminTagLabelSchema } from "@narriflow/validators/admin/notes";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useWrite } from "../../lib/use-write";

/** The staff tags of a user or a Workspace. */
export function TagsPanel({ subject }: { subject: AdminSubject }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminTagsOptions(transport, scope, subject));

  return (
    <Panel title="Tags" actions={<AddTag subject={subject} />}>
      {result.data ? (
        result.data.items.length === 0 ? (
          <Text fontSize="13px" color="fg.muted">
            No tags yet.
          </Text>
        ) : (
          <Flex as="ul" gap="1.5" wrap="wrap" listStyleType="none">
            {result.data.items.map((label) => (
              <li key={label}>
                <Tag subject={subject} label={label} />
              </li>
            ))}
          </Flex>
        )
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="6" w="full" />
      )}
    </Panel>
  );
}

function Tag({ subject, label }: { subject: AdminSubject; label: string }) {
  const write = useWrite();
  const canWrite = useCan("notes.write");

  return (
    <Badge variant="subtle" gap="1" px="2" py="0.5" maxW="full">
      {label}
      {canWrite ? (
        <ActionDialog
          permission="notes.write"
          trigger={
            <Button variant="plain" size="2xs" h="auto" minW="0" px="0" aria-label={`Remove tag ${label}`}>
              <X size={11} aria-hidden />
            </Button>
          }
          title={`Remove the tag “${label}”`}
          confirmLabel="Remove tag"
          successMessage="Tag removed"
          requireReason={false}
          onSubmit={({ idempotencyKey }) => removeAdminTag(write(idempotencyKey), subject, label)}
        />
      ) : null}
    </Badge>
  );
}

function AddTag({ subject }: { subject: AdminSubject }) {
  const write = useWrite();
  const [label, setLabel] = useState("");
  const parsed = adminTagLabelSchema.safeParse(label);

  return (
    <ActionDialog
      permission="notes.write"
      trigger={
        <Button size="xs" variant="outline">
          Add tag
        </Button>
      }
      title="Add tag"
      confirmLabel="Add tag"
      successMessage="Tag added"
      requireReason={false}
      ready={parsed.success}
      onOpen={() => setLabel("")}
      onSubmit={({ idempotencyKey }) => addAdminTag(write(idempotencyKey), subject, label)}
    >
      <Field.Root required invalid={label !== "" && !parsed.success}>
        <Field.Label>Tag</Field.Label>
        <Input value={label} maxLength={ADMIN_TAG_MAX} autoComplete="off" onChange={(event) => setLabel(event.target.value)} />
        <Field.HelperText>Saved in lowercase.</Field.HelperText>
        <Field.ErrorText>{parsed.success ? null : parsed.error.issues[0]?.message}</Field.ErrorText>
      </Field.Root>
    </ActionDialog>
  );
}
