import { Field, Menu, Portal, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { CloseButton, Dialog } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { Bookmark, Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { matchesView, removeView, savedViewsSchema, saveView, type SavedView } from "../../lib/saved-views";
import { useStoredState } from "../../lib/storage";

const NO_VIEWS: SavedView[] = [];

export interface PresetView {
  name: string;
  search: Record<string, unknown>;
}

/** This person's own views, kept in the browser, and the presets the tabs have no room for. */
export function ViewsMenu({
  id,
  presets,
  search,
  onApply,
}: {
  id: string;
  presets: readonly PresetView[];
  search: Record<string, unknown>;
  onApply(search: Record<string, unknown>): void;
}) {
  const [views, setViews] = useStoredState(`views:${id}`, savedViewsSchema, NO_VIEWS);
  const [naming, setNaming] = useState(false);
  const current = views.find((view) => matchesView(search, view.search));
  const all = [...presets, ...views];
  const active = all.find((view) => matchesView(search, view.search));

  const item = (view: PresetView, group: string) => (
    <Menu.Item key={`${group}:${view.name}`} value={`${group}:${view.name}`} onSelect={() => onApply(view.search)}>
      <Menu.ItemText flex="1">{view.name}</Menu.ItemText>
      {view === active ? <Check size={14} aria-label="Current view" /> : null}
    </Menu.Item>
  );

  return (
    <>
      <Menu.Root positioning={{ placement: "bottom-start" }}>
        <Menu.Trigger asChild>
          <Button size="sm" variant="ghost" flexShrink={0} minW="0" px={{ base: "2.5", md: "3" }}>
            <Bookmark size={14} aria-hidden />
            <Text as="span" srOnly={{ base: true, md: false }} maxW="24ch" truncate>
              {active?.name ?? "Views"}
            </Text>
            <ChevronDown size={14} aria-hidden />
          </Button>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            <Menu.Content>
              {presets.length > 0 ? (
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>More views</Menu.ItemGroupLabel>
                  {presets.map((view) => item(view, "preset"))}
                </Menu.ItemGroup>
              ) : null}
              {views.length > 0 ? (
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>Saved in this browser</Menu.ItemGroupLabel>
                  {views.map((view) => item(view, "saved"))}
                </Menu.ItemGroup>
              ) : null}
              {all.length > 0 ? <Menu.Separator /> : null}
              <Menu.Item value="save" onSelect={() => setNaming(true)}>
                <Plus size={14} aria-hidden />
                Save current view
              </Menu.Item>
              {current ? (
                <Menu.Item value="delete" color="danger.fg" onSelect={() => setViews(removeView(views, current.name))}>
                  <Trash2 size={14} aria-hidden />
                  Delete “{current.name}”
                </Menu.Item>
              ) : null}
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      {naming ? (
        <NameDialog
          onClose={() => setNaming(false)}
          onSave={(name) => {
            setViews(saveView(views, name, search));
            setNaming(false);
          }}
        />
      ) : null}
    </>
  );
}

function NameDialog({ onClose, onSave }: { onClose(): void; onSave(name: string): void }) {
  const open = useOpenAfterMount(true);
  const [name, setName] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) onSave(name);
  }

  return (
    <Dialog.Root open={open} onOpenChange={(details) => !details.open && onClose()} placement="center">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="sm">
            <form onSubmit={submit}>
              <Dialog.Header>
                <Dialog.Title>Save current view</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Field.Root>
                  <Field.Label>Name</Field.Label>
                  <Input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
                  <Field.HelperText>A saved view with the same name is replaced.</Field.HelperText>
                </Field.Root>
              </Dialog.Body>
              <Dialog.Footer>
                <Button type="button" variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" disabled={!name.trim()}>
                  Save view
                </Button>
              </Dialog.Footer>
            </form>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
