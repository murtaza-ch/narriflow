import { Box, chakra, Field, Flex, Grid, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { ADMIN_REASON_MAX, ADMIN_REASON_MIN } from "@narriflow/validators/admin/audit";
import type { StaffPermission } from "@narriflow/validators/admin/permissions";
import { Button } from "@narriflow/ui/components/button";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { Textarea } from "@narriflow/ui/components/textarea";
import { toaster } from "@narriflow/ui/components/toaster";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { ArrowRight } from "lucide-react";
import { cloneElement, type FormEvent, type ReactElement, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type ActionFailure,
  canSubmitAction,
  describeActionFailure,
  staysUnresolved,
} from "../lib/action-form";
import { permissionRequirement } from "../lib/permission-copy";
import { useCan } from "../lib/staff";
import { useStepUp } from "../lib/step-up";
import { BlockedButton } from "./blocked-button";
import { CopyableId } from "./copyable-id";
import { Recipient, type RecipientProps } from "./recipient";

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

const WIDTHS = { sm: "512px", md: "560px", xl: { base: "560px", lg: "62rem" } } as const;

interface ActionContent {
  title: string;
  /** Who the change is about. Shown first. */
  recipient?: RecipientProps;
  /** `md` for a form with several groups of fields, `xl` for one beside its preview. */
  size?: keyof typeof WIDTHS;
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

/** What was sent and got no clear answer: only this may be sent again. */
interface Submission {
  send(): Promise<unknown>;
  changes: readonly ActionChange[] | undefined;
}

export interface ActionDialogProps extends ActionContent {
  /** The button that opens the dialog. Leave it out when the opener says it is open, as after a menu choice. */
  trigger?: ReactElement<{ onClick?: () => void; disabled?: boolean }>;
  /** Without a trigger: whether the dialog shows. */
  open?: boolean;
  /** `unresolved`: keep this element mounted, or the submission is lost. */
  onClose?(unresolved: boolean): void;
  /** Without a trigger: shows it again. */
  onReopen?(): void;
  /** Why the trigger cannot be used now. */
  blocked?: string;
  permission: StaffPermission;
  /** Called when the dialog starts fresh; reset the extra fields here. */
  onOpen?(): void;
}

export function ActionDialog({
  trigger,
  open: controlledOpen,
  onClose,
  onReopen,
  blocked,
  permission,
  onOpen,
  ...content
}: ActionDialogProps) {
  const allowed = useCan(permission);
  const [ownOpen, setOwnOpen] = useState(false);
  const [opening, setOpening] = useState(controlledOpen ? 1 : 0);
  // Held here so that closing and opening again cannot mint a second key.
  const [unresolved, setUnresolved] = useState<Submission | null>(null);
  // An opener mounts the dialog open, so this is its fresh start; a trigger's is its click.
  // Before paint: the fields must never show empty and then fill.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it is mounted.
  useLayoutEffect(() => {
    if (controlledOpen) onOpen?.();
  }, []);
  const open = controlledOpen ?? ownOpen;
  useReviewNotice(unresolved !== null && !open, content.title, trigger ? () => setOwnOpen(true) : onReopen);
  const unavailable = allowed ? blocked : permissionRequirement(permission);

  // What was sent can be reviewed even if the change has since made the button unavailable.
  if (unavailable !== undefined && !unresolved) {
    return trigger ? <BlockedButton reason={unavailable}>{trigger}</BlockedButton> : null;
  }

  return (
    <>
      {trigger
        ? cloneElement(trigger, {
            onClick: () => {
              if (!unresolved) {
                onOpen?.();
                setOpening((count) => count + 1);
              }
              setOwnOpen(true);
            },
          })
        : null}
      {opening > 0 ? (
        <OpenedDialog
          key={opening}
          open={open}
          onClose={(stillUnresolved) => {
            setOwnOpen(false);
            onClose?.(stillUnresolved);
          }}
          unresolved={unresolved}
          onUnresolved={setUnresolved}
          onOpen={onOpen}
          {...content}
        />
      ) : null}
    </>
  );
}

/** Closed with the outcome unknown: the button may be gone by now, so a notice leads back. */
function useReviewNotice(shown: boolean, title: string, reopen: (() => void) | undefined) {
  const latest = useRef({ title, reopen });
  latest.current = { title, reopen };
  useEffect(() => {
    if (!shown) return;
    const id = toaster.create({
      type: "warning",
      title: `${latest.current.title}: outcome unknown`,
      description: "The change may or may not have been made.",
      duration: Number.POSITIVE_INFINITY,
      closable: true,
      action: { label: "Review", onClick: () => latest.current.reopen?.() },
    });
    return () => toaster.dismiss(id);
  }, [shown]);
}

function OpenedDialog({
  open,
  onClose,
  unresolved,
  onUnresolved,
  onOpen,
  title,
  recipient,
  size = "sm",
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
}: ActionContent & {
  open: boolean;
  onClose(unresolved: boolean): void;
  unresolved: Submission | null;
  onUnresolved(submission: Submission | null): void;
  onOpen?(): void;
}) {
  const shown = useOpenAfterMount(open);
  const stepUp = useStepUp();
  const [verifying, setVerifying] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const submittable = unresolved !== null || canSubmitAction({ requireReason, reason, confirmText, typed, ready });
  const shownChanges = unresolved ? unresolved.changes : changes;
  const close = () => onClose(unresolved !== null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!submittable || pending) return;
    const submission = unresolved ?? {
      send: () => onSubmit({ reason: reason.trim(), idempotencyKey }),
      changes,
    };
    setPending(true);
    setFailure(null);
    try {
      await stepUp(submission.send, setVerifying);
      onUnresolved(null);
      toaster.create({ type: "success", title: successMessage });
      onClose(false);
    } catch (error) {
      if (staysUnresolved(unresolved !== null, error)) onUnresolved(submission);
      // The server answers a used key with its first refusal, even after a correction.
      else setIdempotencyKey(crypto.randomUUID());
      setFailure(describeActionFailure(error));
    } finally {
      setPending(false);
    }
  }

  function startAgain() {
    onUnresolved(null);
    setIdempotencyKey(crypto.randomUUID());
    setReason("");
    setTyped("");
    setFailure(null);
    onOpen?.();
  }

  return (
    <Dialog.Root
      // Hidden, not closed, while Clerk's own dialog is up: this component keeps the state.
      open={shown && !verifying}
      onOpenChange={(details) => {
        // A request in flight cannot be called back, so the dialog stays.
        if (!details.open && !pending) close();
      }}
      role={destructive ? "alertdialog" : "dialog"}
      placement="center"
      // The first field; in a group of choices, the one already chosen.
      initialFocusEl={() =>
        formRef.current?.querySelector<HTMLElement>(
          "input:enabled:not([type=radio]), input[type=radio]:enabled:checked, textarea:enabled, select:enabled",
        ) ?? null
      }
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW={WIDTHS[size]} maxH="calc(100dvh - 48px)">
            <form
              ref={formRef}
              onSubmit={submit}
              style={{ display: "flex", flexDirection: "column", minHeight: 0 }}
            >
              <Dialog.Header flexDirection="column" alignItems="flex-start" gap="1" px="6" pt="5" pb="4" pe="14">
                <Dialog.Title fontSize="16px" lineHeight="22px" fontWeight="600">
                  {title}
                </Dialog.Title>
                {description ? (
                  <Dialog.Description fontSize="13px" lineHeight="20px" color="fg.muted">
                    {description}
                  </Dialog.Description>
                ) : null}
              </Dialog.Header>
              <Dialog.Body overflowY="auto" minH="0" px="6" pt="0.5" pb="4">
                <Stack gap="4">
                  {recipient ? <Recipient {...recipient} /> : null}
                  {/* Frozen from the first send, so what shows is what was sent. */}
                  <chakra.fieldset
                    disabled={pending || unresolved !== null}
                    display="flex"
                    flexDirection="column"
                    gap="4"
                    minW="0"
                  >
                    {children}
                    {shownChanges?.length ? <Changes changes={shownChanges} /> : null}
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
                        <Textarea rows={3} value={reason} maxLength={ADMIN_REASON_MAX} onChange={(event) => setReason(event.target.value)} />
                        <Field.HelperText>At least {ADMIN_REASON_MIN} characters. Saved in the audit log.</Field.HelperText>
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
                  </chakra.fieldset>
                  {failure ? <Failure failure={failure} /> : null}
                  {unresolved && !pending ? (
                    <Stack gap="2" align="flex-start" fontSize="13px">
                      <Text color="fg.muted">
                        To change anything, check the audit log first: the change may already be there.
                      </Text>
                      <Button type="button" size="xs" variant="outline" onClick={startAgain}>
                        Start a new change
                      </Button>
                    </Stack>
                  ) : null}
                </Stack>
              </Dialog.Body>
              {/* Outside the scrolling body: the decision never scrolls away. */}
              <Dialog.Footer flexShrink={0} borderTopWidth="1px" borderColor="border.subtle" px="6" py="4">
                <Button type="button" variant="outline" disabled={pending} onClick={close}>
                  {unresolved ? "Close" : "Cancel"}
                </Button>
                <Button type="submit" colorPalette={destructive ? "danger" : "brand"} disabled={!submittable} loading={pending}>
                  {unresolved ? "Try again" : confirmLabel}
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
