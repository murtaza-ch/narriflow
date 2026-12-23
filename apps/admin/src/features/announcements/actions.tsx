import { Box, Field, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import {
  createAdminAnnouncement,
  endAdminAnnouncement,
  publishAdminAnnouncement,
  updateAdminAnnouncement,
} from "@narriflow/api-client/admin/announcements";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Switch } from "@narriflow/ui/components/switch";
import { Textarea } from "@narriflow/ui/components/textarea";
import { PRICING_TIER_ORDER } from "@narriflow/validators";
import {
  type AdminAnnouncementRow,
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_LINK_LABEL_MAX,
  ANNOUNCEMENT_TITLE_MAX,
} from "@narriflow/validators/admin/announcements";
import { ANNOUNCEMENT_TONES } from "@narriflow/validators/api/notices";
import { type ReactElement, useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { tierName } from "../../components/workspace-status";
import { useWrite } from "../../lib/use-write";
import { audienceText, TONE_LABELS } from "./labels";
import { type AnnouncementForm, announcementForm, EMPTY_ANNOUNCEMENT, readAnnouncementForm } from "./form";
import { AnnouncementPreview } from "./preview";

function Fields({
  form,
  problem,
  onChange,
}: {
  form: AnnouncementForm;
  problem: string | null;
  onChange(patch: Partial<AnnouncementForm>): void;
}) {
  return (
    <Grid templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 1fr) minmax(0, 1fr)" }} gap="6" alignItems="start">
      <Stack gap="4" minW="0">
        <Field.Root required>
          <Field.Label>Title</Field.Label>
          <Input value={form.title} maxLength={ANNOUNCEMENT_TITLE_MAX} onChange={(event) => onChange({ title: event.target.value })} />
        </Field.Root>
        <Field.Root required>
          <Field.Label>Message</Field.Label>
          <Textarea rows={3} value={form.body} maxLength={ANNOUNCEMENT_BODY_MAX} onChange={(event) => onChange({ body: event.target.value })} />
        </Field.Root>
        <Stack gap="1.5" align="flex-start">
          <Text fontSize="13px" fontWeight="500">
            Tone
          </Text>
          <SegmentedControl
            aria-label="Tone"
            value={form.tone}
            items={ANNOUNCEMENT_TONES.map((tone) => ({ value: tone, label: TONE_LABELS[tone] }))}
            onValueChange={(tone) => onChange({ tone: tone as AnnouncementForm["tone"] })}
          />
        </Stack>
        <Flex gap="3" wrap="wrap">
          <Field.Root flex="1" minW="32">
            <Field.Label>Link label</Field.Label>
            <Input value={form.linkLabel} maxLength={ANNOUNCEMENT_LINK_LABEL_MAX} onChange={(event) => onChange({ linkLabel: event.target.value })} />
          </Field.Root>
          <Field.Root flex="2" minW="48">
            <Field.Label>Link address</Field.Label>
            <Input value={form.linkUrl} placeholder="/settings/billing or https://" onChange={(event) => onChange({ linkUrl: event.target.value })} />
          </Field.Root>
        </Flex>
        <Stack as="fieldset" gap="1.5">
          <Text as="legend" fontSize="13px" fontWeight="500" mb="1.5">
            Audience
          </Text>
          <Flex gap="4" wrap="wrap">
            {PRICING_TIER_ORDER.map((tier) => (
              <Checkbox
                key={tier}
                size="sm"
                checked={form.audienceTiers.includes(tier)}
                onCheckedChange={(checked) =>
                  onChange({
                    audienceTiers: checked
                      ? [...form.audienceTiers, tier]
                      : form.audienceTiers.filter((entry) => entry !== tier),
                  })
                }
              >
                {tierName(tier)}
              </Checkbox>
            ))}
          </Flex>
          <Text fontSize="12px" color="fg.muted">
            None selected means every plan.
          </Text>
        </Stack>
        <Flex gap="3" wrap="wrap">
          <Field.Root flex="1" minW="48">
            <Field.Label>Starts (UTC)</Field.Label>
            <Input type="datetime-local" value={form.startsAt} onChange={(event) => onChange({ startsAt: event.target.value })} />
            <Field.HelperText>Empty starts on publish.</Field.HelperText>
          </Field.Root>
          <Field.Root flex="1" minW="48">
            <Field.Label>Ends (UTC)</Field.Label>
            <Input type="datetime-local" value={form.endsAt} onChange={(event) => onChange({ endsAt: event.target.value })} />
            <Field.HelperText>Empty runs until ended.</Field.HelperText>
          </Field.Root>
        </Flex>
        <Switch checked={form.dismissible} onCheckedChange={(dismissible) => onChange({ dismissible })}>
          Dismissible
        </Switch>
        {problem && (form.title || form.body) ? (
          <Text role="alert" fontSize="13px" color="danger.fg">
            {problem}
          </Text>
        ) : null}
      </Stack>
      <Box minW="0" position={{ lg: "sticky" }} top="0">
        <AnnouncementPreview announcement={form} />
      </Box>
    </Grid>
  );
}

/** Creates a draft, blank or copied; or, with `draft`, edits it. */
export function AnnouncementEditor({
  trigger,
  title,
  draft,
  copyOf,
}: {
  trigger: ReactElement<{ onClick?: () => void; disabled?: boolean }>;
  title: string;
  draft?: AdminAnnouncementRow;
  copyOf?: AdminAnnouncementRow;
}) {
  const write = useWrite();
  const [form, setForm] = useState(EMPTY_ANNOUNCEMENT);
  // The version the form was filled from: a refresh must not move it under the form.
  const [seen, setSeen] = useState(draft);
  const source = draft ?? copyOf;
  const { input, problem } = readAnnouncementForm(form);
  const changed = !seen || JSON.stringify(form) !== JSON.stringify(announcementForm(seen));

  return (
    <ActionDialog
      permission="announcements.manage"
      trigger={trigger}
      title={title}
      size="xl"
      description="Saving keeps it as a draft. Customers see nothing until you publish."
      confirmLabel="Save draft"
      successMessage="Draft saved"
      requireReason={false}
      ready={input !== null && changed}
      // A copy starts without the old window, which has usually passed.
      onOpen={() => {
        setSeen(draft);
        setForm(source ? { ...announcementForm(source), ...(draft ? {} : { startsAt: "", endsAt: "" }) } : EMPTY_ANNOUNCEMENT);
      }}
      onSubmit={async ({ idempotencyKey }) => {
        if (!input) return;
        if (seen) await updateAdminAnnouncement(write(idempotencyKey), seen.id, { ...input, updatedAt: seen.updatedAt });
        else await createAdminAnnouncement(write(idempotencyKey), input);
      }}
    >
      <Fields form={form} problem={problem} onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
    </ActionDialog>
  );
}

export function PublishAnnouncement({ announcement }: { announcement: AdminAnnouncementRow }) {
  const write = useWrite();
  // What the dialog shows is what gets published, even if the row moves meanwhile.
  const [seen, setSeen] = useState(announcement);
  return (
    <ActionDialog
      permission="announcements.manage"
      trigger={<Button size="sm">Publish</Button>}
      title="Publish announcement"
      confirmLabel="Publish"
      successMessage="Published"
      onOpen={() => setSeen(announcement)}
      consequences={[
        `Customers on ${seen.audienceTiers.length > 0 ? audienceText(seen) : "every plan"} see it within five minutes of its start.`,
        "A published announcement cannot be edited. End it and publish a copy instead.",
      ]}
      onSubmit={({ reason, idempotencyKey }) =>
        publishAdminAnnouncement(write(idempotencyKey), seen.id, { reason, updatedAt: seen.updatedAt })
      }
    >
      <AnnouncementPreview announcement={{ ...seen, linkLabel: seen.linkLabel ?? "", linkUrl: seen.linkUrl ?? "" }} />
    </ActionDialog>
  );
}

export function EndAnnouncement({ announcement }: { announcement: AdminAnnouncementRow }) {
  const write = useWrite();
  const [seen, setSeen] = useState(announcement);
  return (
    <ActionDialog
      permission="announcements.manage"
      trigger={
        <Button size="sm" variant="outline">
          End now
        </Button>
      }
      title="End announcement"
      description={seen.title}
      confirmLabel="End now"
      successMessage="Announcement ended"
      onOpen={() => setSeen(announcement)}
      destructive
      consequences={["Open tabs drop the banner within five minutes.", "An ended announcement cannot be restarted."]}
      onSubmit={({ reason, idempotencyKey }) =>
        endAdminAnnouncement(write(idempotencyKey), seen.id, { reason, updatedAt: seen.updatedAt })
      }
    />
  );
}
