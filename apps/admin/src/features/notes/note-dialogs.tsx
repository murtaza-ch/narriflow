import { Field } from "@chakra-ui/react";
import { createAdminNote, deleteAdminNote, updateAdminNote } from "@narriflow/api-client/admin/notes";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Textarea } from "@narriflow/ui/components/textarea";
import { ADMIN_NOTE_MAX, type AdminNote, type AdminSubject } from "@narriflow/validators/admin/notes";
import { useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { useWrite } from "../../lib/use-write";

function NoteFields({
  body,
  pinned,
  onBody,
  onPinned,
}: {
  body: string;
  pinned: boolean;
  onBody(body: string): void;
  onPinned(pinned: boolean): void;
}) {
  return (
    <>
      <Field.Root required>
        <Field.Label>Note</Field.Label>
        <Textarea rows={6} value={body} maxLength={ADMIN_NOTE_MAX} onChange={(event) => onBody(event.target.value)} />
        <Field.HelperText>Plain text. Only staff see it.</Field.HelperText>
      </Field.Root>
      <Checkbox size="sm" checked={pinned} onCheckedChange={(checked) => onPinned(checked)}>
        Pin to the top
      </Checkbox>
    </>
  );
}

export function AddNote({ subject }: { subject: AdminSubject }) {
  const write = useWrite();
  const [body, setBody] = useState("");
  const [pinned, setPinned] = useState(false);

  return (
    <ActionDialog
      permission="notes.write"
      trigger={<Button size="xs" variant="outline">Add note</Button>}
      title="Add note"
      confirmLabel="Save note"
      successMessage="Note saved"
      requireReason={false}
      ready={body.trim() !== ""}
      onOpen={() => {
        setBody("");
        setPinned(false);
      }}
      onSubmit={({ idempotencyKey }) => createAdminNote(write(idempotencyKey), subject, { body, pinned })}
    >
      <NoteFields body={body} pinned={pinned} onBody={setBody} onPinned={setPinned} />
    </ActionDialog>
  );
}

export function EditNote({ note }: { note: AdminNote }) {
  const write = useWrite();
  const [body, setBody] = useState(note.body);
  const [pinned, setPinned] = useState(note.pinned);

  return (
    <ActionDialog
      permission="notes.write"
      trigger={
        <Button size="xs" variant="ghost">
          Edit
        </Button>
      }
      title="Edit note"
      confirmLabel="Save note"
      successMessage="Note saved"
      requireReason={false}
      ready={body.trim() !== "" && (body !== note.body || pinned !== note.pinned)}
      onOpen={() => {
        setBody(note.body);
        setPinned(note.pinned);
      }}
      onSubmit={({ idempotencyKey }) =>
        updateAdminNote(write(idempotencyKey), note.id, {
          ...(body === note.body ? {} : { body }),
          ...(pinned === note.pinned ? {} : { pinned }),
        })
      }
    >
      <NoteFields body={body} pinned={pinned} onBody={setBody} onPinned={setPinned} />
    </ActionDialog>
  );
}

export function DeleteNote({ note }: { note: AdminNote }) {
  const write = useWrite();

  return (
    <ActionDialog
      permission="notes.write"
      trigger={
        <Button size="xs" variant="ghost" colorPalette="danger">
          Delete
        </Button>
      }
      title="Delete note"
      description="The note is removed from this page. The audit log keeps that it was deleted."
      confirmLabel="Delete note"
      successMessage="Note deleted"
      destructive
      requireReason={false}
      onSubmit={({ idempotencyKey }) => deleteAdminNote(write(idempotencyKey), note.id)}
    />
  );
}
