import { Field, Flex } from "@chakra-ui/react";
import { ApiError } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { Select } from "@narriflow/ui/components/select";
import { useRef, useState } from "react";
import { ActionDialog, type ActionSubmit } from "../components/action-dialog";
import { Panel } from "../components/panel";

const wait = () => new Promise((resolve) => setTimeout(resolve, 900));

const GRANT_TYPES = [
  { value: "goodwill", label: "Goodwill" },
  { value: "correction", label: "Correction" },
];

export function ActionDemo() {
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState("");
  const attempts = useRef(new Set<string>());

  const succeed = async () => {
    await wait();
  };
  /** Fails once per opening, so a retry shows the same key going through. */
  const failOnce = async ({ idempotencyKey }: ActionSubmit) => {
    await wait();
    if (attempts.current.has(idempotencyKey)) return;
    attempts.current.add(idempotencyKey);
    throw new ApiError({ code: "internal_error", status: 502, message: "Stripe did not answer.", requestId: "req_fixture_77b0" });
  };
  const refuse = async () => {
    await wait();
    throw new ApiError({ code: "conflict", status: 409, message: "This workspace is already suspended.", requestId: "req_fixture_90aa" });
  };

  const credits = Number(amount);
  const amountValid = Number.isInteger(credits) && credits > 0;

  return (
    <Panel title="Actions" description="Every dialog asks, explains and records. Switch the role to see them refused.">
      <Flex gap="2" wrap="wrap">
        <ActionDialog
          permission="credits.grant"
          trigger={<Button size="sm">Grant credits</Button>}
          title="Grant credits"
          description="Harbour Studio 1"
          confirmLabel="Grant credits"
          successMessage="Credits granted"
          onOpen={() => {
            setAmount("");
            setKind("");
          }}
          ready={amountValid && kind !== ""}
          changes={amountValid ? [{ label: "Balance", before: "1,200", after: (1200 + credits).toLocaleString("en-US") }] : undefined}
          onSubmit={succeed}
        >
          <Field.Root required>
            <Field.Label>Credits</Field.Label>
            <Input inputMode="numeric" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field.Root>
          <Select
            label="Type"
            items={GRANT_TYPES}
            value={kind}
            onValueChange={setKind}
            placeholder="Choose a type"
            positioning={{ sameWidth: true, strategy: "fixed" }}
          />
        </ActionDialog>
        <ActionDialog
          permission="workspace.suspend"
          trigger={
            <Button size="sm" variant="outline" colorPalette="danger">
              Suspend workspace
            </Button>
          }
          title="Suspend workspace"
          confirmLabel="Suspend"
          destructive
          confirmText="Harbour Studio 1"
          consequences={["Members cannot create projects, render or publish.", "Scheduled posts are held until it is restored."]}
          changes={[{ label: "Status", before: "Active", after: "Suspended" }]}
          onSubmit={succeed}
        />
        <ActionDialog
          permission="payment.refund"
          trigger={
            <Button size="sm" variant="outline">
              Refund (fails once)
            </Button>
          }
          title="Refund payment"
          confirmLabel="Refund"
          changes={[{ label: "Refunded", before: "$0.00", after: "$29.00" }]}
          onSubmit={failOnce}
        />
        <ActionDialog
          permission="workspace.suspend"
          trigger={
            <Button size="sm" variant="outline">
              Refused by the server
            </Button>
          }
          title="Suspend workspace"
          confirmLabel="Suspend"
          onSubmit={refuse}
        />
        <ActionDialog
          permission="notes.write"
          trigger={
            <Button size="sm" variant="outline">
              Add note
            </Button>
          }
          title="Add note"
          confirmLabel="Save note"
          successMessage="Note saved"
          requireReason={false}
          onSubmit={succeed}
        >
          <Field.Root>
            <Field.Label>Note</Field.Label>
            <Input />
          </Field.Root>
        </ActionDialog>
      </Flex>
    </Panel>
  );
}
