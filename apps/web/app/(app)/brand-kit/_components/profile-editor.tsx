"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Flex, Stack, Text } from "@chakra-ui/react";
import { Pencil } from "lucide-react";
import { describeApiFailure } from "@narriflow/api-client";
import type { BrandLogo, BrandVisualIdentity } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { toaster } from "@narriflow/ui/components/toaster";
import { contrastRatio } from "@/lib/color-contrast";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { LockedButton, type UpgradePrompt } from "../../_components/upgrade";
import { failureMessage, useBrandApi } from "./brand-api";
import { Panel, type BrandColors } from "./brand-kit-ui";
import { BrandColorPreview, BrandColorTiles, EMPTY_VOICE, VoiceFields, type VoiceDraft } from "./profile-fields";
import { ProfileWriteQueue, type IdentityChange, type ProfilePatch, type SaveStatus } from "./profile-write-queue";

/** How a logo sits on a clip until the brand says otherwise (the snapshot's defaults). */
export const DEFAULT_LOGO_PLACEMENT = { position: "bot-right", center: null, opacity: 80, scalePct: 15 } as const satisfies Omit<BrandLogo, "storageKey">;

/** The brand's logo as the studio shows it: its image and how it sits. */
export interface StudioLogo extends Omit<BrandLogo, "storageKey"> {
  url: string;
}

/** A file picked in this session: shown from memory while it uploads and until the profile's signed link arrives. */
interface LocalLogo {
  url: string;
  /** The upload's key once uploaded, then the attached key the profile stores; null while uploading. */
  key: string | null;
}

interface ProfileEditor {
  identity: BrandVisualIdentity;
  status: SaveStatus;
  /** The logo on screen, or null without one. */
  logo: StudioLogo | null;
  uploadingLogo: boolean;
  patch: (body: ProfilePatch) => Promise<boolean>;
  editIdentity: ProfileWriteQueue["editIdentity"];
  settleIdentity: ProfileWriteQueue["settleIdentity"];
  discardPreview: ProfileWriteQueue["discardPreview"];
  showLocalLogo: (logo: LocalLogo | null) => void;
}

const ProfileEditorContext = createContext<ProfileEditor | null>(null);

/**
 * The profile's one writer (`ProfileWriteQueue`): writes go out one at a time
 * at the last acknowledged revision, and the screen shows every queued edit at
 * once. A refetched profile (another session's edit) becomes the base; a
 * refused write refreshes the profile, as a revision conflict always did.
 */
export function ProfileEditorProvider({
  profileId,
  revision,
  identity,
  logoUrl,
  children,
}: {
  profileId: string;
  revision: number;
  identity: BrandVisualIdentity;
  /** The profile's signed logo link. */
  logoUrl: string | null;
  children: ReactNode;
}) {
  const api = useBrandApi();
  const latest = useRef(api);
  latest.current = api;
  const [local, setLocal] = useState<LocalLogo | null>(null);
  const [queue] = useState(
    () =>
      new ProfileWriteQueue(
        { revision, identity },
        {
          send: async (body) => {
            const updated = await latest.current.mutations.updateProfile(profileId, body);
            // Attaching an upload stores a copy under a new key: the file on screen is now that key.
            const sent = body.identity?.logo?.storageKey;
            const kept = updated.identity.logo?.storageKey;
            if (sent && kept && sent !== kept) setLocal((shown) => (shown?.key === sent ? { ...shown, key: kept } : shown));
            // The response is the whole profile: the studio shows it without reading itself again.
            void latest.current.applyProfile(updated);
            return { revision: updated.revision, identity: updated.identity };
          },
          onFailure: (error) => {
            // Changed elsewhere: load the latest revision so the next save can succeed.
            if (describeApiFailure(error).kind === "conflict") void latest.current.invalidate();
            toaster.create({ type: "error", title: "Could not save the brand", description: failureMessage(error) });
          },
        },
      ),
  );
  useEffect(() => queue.adopt({ revision, identity }), [queue, revision, identity]);
  // Leaving the studio (Back, an in-app link) writes a colour still settling.
  useEffect(() => () => queue.flush(), [queue]);
  const view = useSyncExternalStore(queue.subscribe, () => queue.view(), () => queue.view());

  const localUrl = local?.url;
  useEffect(() => () => {
    if (localUrl) URL.revokeObjectURL(localUrl);
  }, [localUrl]);
  const settings = view.identity.logo;
  const uploadingLogo = local !== null && local.key === null;
  const url = local && (uploadingLogo || settings?.storageKey === local.key) ? local.url : settings ? logoUrl : null;
  const logo: StudioLogo | null = url ? { ...DEFAULT_LOGO_PLACEMENT, ...(settings ? { position: settings.position, center: settings.center, opacity: settings.opacity, scalePct: settings.scalePct } : {}), url } : null;

  const value: ProfileEditor = {
    identity: view.identity,
    status: view.status,
    logo,
    uploadingLogo,
    patch: (body) => queue.patch(body),
    editIdentity: (change: IdentityChange, options) => queue.editIdentity(change, options),
    settleIdentity: (change, options) => queue.settleIdentity(change, options),
    discardPreview: (key) => queue.discardPreview(key),
    showLocalLogo: setLocal,
  };
  return <ProfileEditorContext.Provider value={value}>{children}</ProfileEditorContext.Provider>;
}

export function useProfileEditor(): ProfileEditor {
  const editor = useContext(ProfileEditorContext);
  if (!editor) throw new Error("useProfileEditor needs a ProfileEditorProvider");
  return editor;
}

export function useProfilePatch() {
  return useProfileEditor().patch;
}

/** What the viewer may do with the profile's own fields. */
export type ProfileEditAccess =
  | { mode: "edit" }
  /** The plan no longer includes Brand Profiles: fields stay readable, editing offers the upgrade. */
  | { mode: "locked"; upgrade: UpgradePrompt }
  | { mode: "read" };

function SaveBar({ dirty, saving, onReset, onSave, label }: { dirty: boolean; saving: boolean; onReset: () => void; onSave: () => void; label: string }) {
  if (!dirty) return null;
  return (
    <Flex gap="2" animation="fade-up">
      <Button size="sm" variant="ghost" disabled={saving} onClick={onReset}>
        Reset
      </Button>
      <Button size="sm" loading={saving} onClick={onSave}>
        {label}
      </Button>
    </Flex>
  );
}

export function LockedEdit({ access, label }: { access: ProfileEditAccess; label: string }) {
  return access.mode === "locked" ? (
    <LockedButton size="sm" variant="subtle" prompt={access.upgrade}>
      <Pencil size={13} /> {label}
    </LockedButton>
  ) : null;
}

/** Text on a ground under this ratio is hard to read (WCAG's floor for large text). */
const MIN_CONTRAST = 3;
/** A colour picker is dragged; the brand saves once it rests. */
const COLOR_SETTLE_MS = 500;

/** The three brand colours; each pick shows at once and saves when the picker rests. */
export function ProfileColorsPanel({ name, access }: { name: string; access: ProfileEditAccess }) {
  const { identity, settleIdentity } = useProfileEditor();
  const colors: BrandColors = { primaryColor: identity.primaryColor, secondaryColor: identity.secondaryColor, accentColor: identity.accentColor };

  function change(next: BrandColors) {
    const apply = (current: BrandVisualIdentity) => ({ ...current, primaryColor: next.primaryColor, secondaryColor: next.secondaryColor, accentColor: next.accentColor });
    settleIdentity(apply, { key: "colors", delayMs: COLOR_SETTLE_MS });
  }
  const ratio = contrastRatio(colors.primaryColor, colors.secondaryColor);
  return (
    <Panel title="Colors" action={<LockedEdit access={access} label="Edit" />}>
      <Flex gap="3" wrap="wrap" align="flex-start">
        <BrandColorTiles colors={colors} onChange={access.mode === "edit" ? change : undefined} />
        <BrandColorPreview colors={colors} name={name} />
      </Flex>
      {ratio < MIN_CONTRAST ? (
        <Text fontSize="13px" color="fg.muted" mt="-1">
          Primary on secondary reads at {ratio.toFixed(1)}:1. Text needs 3:1 to stay legible.
        </Text>
      ) : null}
    </Panel>
  );
}

const APPROVAL_OPTIONS = [
  { label: "Direct publish", value: "none" },
  { label: "Approval required", value: "approval_required" },
];

export function ProfilePublishingPanel({
  approvalRule,
  access,
  governance,
}: {
  approvalRule: "none" | "approval_required";
  access: ProfileEditAccess;
  /** Why the plan can't require approval; `null` when it can. Turning approval off stays possible. */
  governance: { message: string; upgrade: UpgradePrompt | null } | null;
}) {
  const patch = useProfilePatch();
  const [value, setValue] = useState(approvalRule);
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(approvalRule), [approvalRule]);
  const editable = access.mode === "edit" && (!governance || approvalRule === "approval_required");

  async function choose(next: string) {
    const rule = next as typeof approvalRule;
    if (rule === value) return;
    setValue(rule);
    setSaving(true);
    const ok = await patch({ approvalRule: rule });
    if (!ok) setValue(approvalRule);
    setSaving(false);
  }
  return (
    <Panel title="Publishing" action={<LockedEdit access={access} label="Edit" />}>
      <Stack gap="3">
        {editable ? (
          <SegmentedControl aria-label="Publishing rule" items={APPROVAL_OPTIONS} value={value} disabled={saving} onValueChange={(next) => void choose(next)} alignSelf="flex-start" />
        ) : (
          <Text fontSize="14px" fontWeight="500">
            {approvalRule === "approval_required" ? "Approval required" : "Direct publish"}
          </Text>
        )}
        <Text fontSize="13px" color="fg.muted">
          {value === "approval_required" ? "Clips in new projects with this brand need review approval before they publish." : "Clips in new projects with this brand publish without a review."}
        </Text>
        {access.mode === "edit" && governance && approvalRule !== "approval_required" ? <PlanLimitNotice message={governance.message} upgrade={governance.upgrade} /> : null}
      </Stack>
    </Panel>
  );
}

function voiceDraft(voice: VoiceDraft): VoiceDraft {
  return { ...EMPTY_VOICE, ...voice };
}

export function ProfileVoicePanel({ voice, access }: { voice: VoiceDraft; access: ProfileEditAccess }) {
  const patch = useProfilePatch();
  const saved = voiceDraft(voice);
  const savedKey = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the serialized key tracks the saved voice.
  useEffect(() => setDraft(saved), [savedKey]);
  const dirty = JSON.stringify(draft) !== savedKey;

  async function save() {
    setSaving(true);
    await patch({ voice: { ...draft, audience: draft.audience.trim(), hashtagGuidance: draft.hashtagGuidance.trim() } });
    setSaving(false);
  }
  return (
    <Panel
      title="Voice"
      action={access.mode === "edit" ? <SaveBar dirty={dirty} saving={saving} label="Save voice" onReset={() => setDraft(saved)} onSave={() => void save()} /> : <LockedEdit access={access} label="Edit" />}
    >
      {access.mode === "edit" ? <VoiceFields value={draft} onChange={setDraft} /> : <VoiceSummary voice={saved} />}
    </Panel>
  );
}

function VoiceSummary({ voice }: { voice: VoiceDraft }) {
  const rows: [string, ReactNode][] = [
    ["Audience", voice.audience || null],
    ["Tone", voice.tone.length ? <Terms key="tone" values={voice.tone} /> : null],
    ["Preferred terms", voice.preferredTerms.length ? <Terms key="preferred" values={voice.preferredTerms} /> : null],
    ["Blocked terms", voice.blockedTerms.length ? <Terms key="blocked" values={voice.blockedTerms} blocked /> : null],
    ["Hashtags", voice.hashtagGuidance || null],
  ];
  return (
    <Stack gap="5">
      {rows.map(([label, value]) => (
        <Flex key={label} direction={{ base: "column", md: "row" }} gap={{ base: "1.5", md: "6" }}>
          <Text w={{ md: "200px" }} flexShrink={0} fontSize="13px" color="fg.muted">
            {label}
          </Text>
          {value === null ? (
            <Text fontSize="13px" color="fg.subtle">
              Not set
            </Text>
          ) : typeof value === "string" ? (
            <Text fontSize="13px" lineHeight="1.6">
              {value}
            </Text>
          ) : (
            value
          )}
        </Flex>
      ))}
    </Stack>
  );
}

function Terms({ values, blocked = false }: { values: string[]; blocked?: boolean }) {
  return (
    <Flex gap="1.5" wrap="wrap">
      {values.map((value) => (
        <Text
          key={value}
          as="span"
          px="2"
          h="6"
          display="inline-flex"
          alignItems="center"
          borderRadius="6px"
          fontSize="12.5px"
          fontWeight="500"
          bg={blocked ? "danger.subtle" : "bg.soft"}
          color={blocked ? "danger.fg" : "fg"}
        >
          {value}
        </Text>
      ))}
    </Flex>
  );
}
