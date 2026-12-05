"use client";

import { useMutation } from "@tanstack/react-query";
import { Menu, Portal, Text } from "@chakra-ui/react";
import { LayoutTemplate, X } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import type { BrandMutations, BrandProfileMembership } from "@narriflow/api-client/brand";
import { failureMessage, useBrandApi } from "./brand-api";

type MembershipResult = Awaited<ReturnType<BrandMutations["setProfileMembership"]>>;

/**
 * Runs a membership change with a busy flag and an error toast. The confirmed
 * profile it returns becomes the studio's, and everything that lists it is
 * marked stale. `put` is `PUT /brand-profiles/:id/membership`; it throws the
 * server's message on refusal.
 */
export function useMembershipChange(title: string) {
  const { mutations, applyProfile } = useBrandApi();
  const change = useMutation({
    mutationFn: (run: () => Promise<MembershipResult>) => run(),
    onSuccess: (profile) => applyProfile(profile),
    onError: (error) => toaster.create({ type: "error", title, description: failureMessage(error) }),
  });
  const put = (profileId: string, body: BrandProfileMembership) => mutations.setProfileMembership(profileId, body);
  return {
    busy: change.isPending,
    run: (run: () => Promise<MembershipResult>) => change.mutateAsync(run).then(
      () => true,
      () => false,
    ),
    put,
  };
}

export function MembershipRemoveButton({
  profileId,
  kind,
  resourceId,
  label,
}: {
  profileId: string;
  kind: "template" | "audio";
  resourceId: string;
  label: string;
}) {
  const { busy, run, put } = useMembershipChange(`Could not remove ${label}`);
  return (
    <Button
      size="xs"
      variant="ghost"
      color="fg.muted"
      aria-label={`Remove ${label}`}
      disabled={busy}
      onClick={() => void run(() => put(profileId, { kind, resourceId, position: 0, remove: true }))}
    >
      <X size={13} />
    </Button>
  );
}

/**
 * Adds one of the owner's saved styles that no brand uses yet as a look of
 * this brand: a menu of them. New looks start from the look gallery instead.
 */
export function StyleAdder({
  profileId,
  styles,
  nextPosition,
}: {
  profileId: string;
  styles: { id: string; name: string }[];
  nextPosition: number;
}) {
  const { busy, run, put } = useMembershipChange("Could not add the look");
  return (
    <Menu.Root positioning={{ placement: "bottom-end", gutter: 6 }}>
      <Menu.Trigger asChild>
        <Button size="sm" variant="ghost" loading={busy}>
          Add saved style
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content maxH="320px" overflowY="auto">
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel>Your styles</Menu.ItemGroupLabel>
              {styles.map((style) => (
                <Menu.Item
                  key={style.id}
                  value={style.id}
                  onClick={() => void run(() => put(profileId, { kind: "template", resourceId: style.id, position: nextPosition }))}
                >
                  <LayoutTemplate size={14} />
                  <Text truncate>{style.name}</Text>
                </Menu.Item>
              ))}
            </Menu.ItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
