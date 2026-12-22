import { Box, Field, Flex, Grid, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import type { StaffPermission } from "@narriflow/validators/admin/permissions";
import { Button } from "@narriflow/ui/components/button";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { Textarea } from "@narriflow/ui/components/textarea";
import { toaster } from "@narriflow/ui/components/toaster";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { ArrowRight } from "lucide-react";
import { cloneElement, type FormEvent, type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import { type ActionFailure, canSubmitAction, describeActionFailure, isOutcomeUnknown, REASON_MAX, REASON_MIN } from "../lib/action-form";
import { permissionRequirement } from "../lib/permission-copy";
import { useCan } from "../lib/staff";
import { useStepUp } from "../lib/step-up";
import { CopyableId } from "./copyable-id";

export interface ActionSubmit {
  /** Trimmed. Empty when the dialog asks for no reason. */
  reason: string;
  /** The same for every retry until the server clearly refuses; then a new one. */
  idempotencyKey: string;
}

export interface ActionChange {
  label: string;
  before: ReactNode;
  after: ReactNode;
}

interface ActionContent {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  successMessage?: string;
  destructive?: boolean;
  /** Ask the staff member to type this before confirming. */
  confirmText?: string;
  consequences?: readonly string[];
  changes?: readonly ActionChange[];
  /** Off only for notes, tags and drafts. */
  requireReason?: boolean;
  /** Whether the extra fields are complete and valid. */
  ready?: boolean;
  onSubmit(submit: ActionSubmit): Promise<unknown>;
  /** Extra fields, above the reason. The caller owns their state. */
  children?: ReactNode;
}

export interface ActionDialogProps extends ActionContent {
  /** The button that opens the dialog. Leave it out with `defaultOpen`, as after a menu choice. */
  trigger?: ReactElement<{ onClick?: () => void; disabled?: boolean; "aria-describedby"?: string }>;
  defaultOpen?: boolean;
  onClose?(): void;
  permission: StaffPermission;
  /** Called on each opening; reset the extra fields here. */
  onOpen?(): void;
}

export function ActionDialog({ trigger, defaultOpen = false, onClose, permission, onOpen, ...content }: ActionDialogProps) {
  const allowed = useCan(permission);
  const [open, setOpen] = useState(defaultOpen);
  const [opening, setOpening] = useState(defaultOpen ? 1 : 0);
  const hintId = useId();

  if (!allowed) {
    if (!trigger) return null;
    const requirement = permissionRequirement(permission);
    return (
      <Box as="span" title={requirement} display="inline-flex">
        {cloneElement(trigger, { disabled: true, "aria-describedby": hintId })}
        <VisuallyHidden id={hintId}>{requirement}</VisuallyHidden>
      </Box>
    );
  }

  return (
    <>
      {trigger
        ? cloneElement(trigger, {
            onClick: () => {
              onOpen?.();
              setOpening((count) => count + 1);
              setOpen(true);
            },
          })
        : null}
      {opening > 0 ? (
        <OpenedDialog
          key={opening}
          open={open}
          onClose={() => {
            setOpen(false);
            onClose?.();
          }}
          {...content}
        />
      ) : null}
    </>
  );
}

function OpenedDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  successMessage = "Done",
  destructive = false,
  confirmText,
  consequences,
  changes,
  requireReason = true,
  ready = true,
  onSubmit,
  children,
}: ActionContent & { open: boolean; onClose(): void }) {
  const shown = useOpenAfterMount(open);
  const stepUp = useStepUp();
  const [verifying, setVerifying] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  // Once an outcome is unknown this key must stay, or a retry could apply the change twice.
  const keyHeld = useRef(false);
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const submittable = canSubmitAction({ requireReason, reason, confirmText, typed, ready });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!submittable || pending) return;
    setPending(true);
    setFailure(null);
    try {
      await stepUp(() => onSubmit({ reason: reason.trim(), idempotencyKey }), setVerifying);
      toaster.create({ type: "success", title: successMessage });
      onClose();
    } catch (error) {
      if (isOutcomeUnknown(error)) keyHeld.current = true;
      // The server answers a used key with its first refusal, even after a correction.
      else if (!keyHeld.current) setIdempotencyKey(crypto.randomUUID());
      setFailure(describeActionFailure(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog.Root
      // Hidden, not closed, while Clerk's own dialog is up: this component keeps the state.
      open={shown && !verifying}
      onOpenChange={(details) => {
        // A request in flight cannot be called back, so the dialog stays.
        if (!details.open && !pending) onClose();
      }}
      role={destructive ? "alertdialog" : "dialog"}
      placement="center"
      initialFocusEl={() => formRef.current?.querySelector<HTMLElement>("input, textarea, select") ?? null}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="lg">
            <form
              ref={formRef}
              onSubmit={submit}
              style={{ display: "flex", flexDirection: "column", minHeight: 0 }}
            >
              <Dialog.Header flexDirection="column" alignItems="flex-start" gap="1">
                <Dialog.Title>{title}</Dialog.Title>
                {description ? (
                  <Dialog.Description fontSize="13px" color="fg.muted">
                    {description}
                  </Dialog.Description>
                ) : null}
              </Dialog.Header>
              <Dialog.Body overflowY="auto">
                <Stack gap="4">
                  {children}
                  {changes?.length ? <Changes changes={changes} /> : null}
                  {consequences?.length ? (
                    <Box bg={destructive ? "danger.subtle" : "bg.soft"} borderRadius="l2" px="3" py="2.5">
                      <Stack as="ul" gap="1" ps="4" fontSize="13px" listStyleType="disc">
                        {consequences.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </Stack>
                    </Box>
                  ) : null}
                  {requireReason ? (
                    <Field.Root required>
                      <Field.Label>
                        Reason
                        <Field.RequiredIndicator />
                      </Field.Label>
                      <Textarea rows={3} value={reason} maxLength={REASON_MAX} onChange={(event) => setReason(event.target.value)} />
                      <Field.HelperText>At least {REASON_MIN} characters. Saved in the audit log.</Field.HelperText>
                    </Field.Root>
                  ) : null}
                  {confirmText !== undefined ? (
                    <Field.Root required>
                      <Field.Label>
                        Type <Text as="code" fontFamily="mono">{confirmText}</Text> to confirm
                      </Field.Label>
                      <Input value={typed} autoComplete="off" spellCheck={false} onChange={(event) => setTyped(event.target.value)} />
                    </Field.Root>
                  ) : null}
                  {failure ? <Failure failure={failure} /> : null}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" colorPalette={destructive ? "danger" : "brand"} disabled={!submittable} loading={pending}>
                  {confirmLabel}
                </Button>
              </Dialog.Footer>
            </form>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" disabled={pending} />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function Changes({ changes }: { changes: readonly ActionChange[] }) {
  return (
    <Grid as="dl" templateColumns="minmax(0, max-content) minmax(0, 1fr)" columnGap="4" rowGap="1.5" fontSize="13px">
      {changes.map((change) => (
        <Box key={change.label} display="contents">
          <Text as="dt" color="fg.muted">
            {change.label}
          </Text>
          <Flex as="dd" align="center" gap="2" wrap="wrap" fontVariantNumeric="tabular-nums">
            <Text as="span" color="fg.muted">
              {change.before}
            </Text>
            <ArrowRight size={12} aria-hidden />
            <VisuallyHidden>changes to</VisuallyHidden>
            <Text as="span" fontWeight="500">
              {change.after}
            </Text>
          </Flex>
        </Box>
      ))}
    </Grid>
  );
}

function Failure({ failure }: { failure: ActionFailure }) {
  return (
    <Stack role="alert" gap="1" bg="danger.subtle" color="danger.fg" borderRadius="l2" px="3" py="2.5" fontSize="13px">
      <Text fontWeight="500">{failure.message}</Text>
      {failure.note ? <Text color="fg">{failure.note}</Text> : null}
      {failure.requestId ? (
        <Flex align="center" gap="2" color="fg.muted">
          Request ID
          <CopyableId value={failure.requestId} label="request ID" />
        </Flex>
      ) : null}
    </Stack>
  );
}
