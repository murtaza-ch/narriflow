import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { SaveIndicator, displayedSaveState } from "./top-bar";
import { commitFocusedField, isSaveShortcut, seekOnFocus, takeSaveShortcut } from "./studio-shortcut-target";

const render = (props: Partial<Parameters<typeof SaveIndicator>[0]> = {}) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <SaveIndicator saveState="idle" isDocDirty={false} isMac={false} onSave={() => undefined} {...props} />
    </ChakraProvider>,
  );

describe("save status", () => {
  test("unsaved edits say so, offer Save, and name the boundaries in the tooltip", () => {
    const html = render({ saveState: "local", isDocDirty: true });
    expect(html).toContain("Unsaved changes");
    expect(html).toContain(">Save</button>");
    expect(html).toContain("Kept on this device. Saves when you leave, export, or press Ctrl+S");
    expect(html).not.toContain("Saved on this device");
  });

  test("the tooltip names ⌘S on a Mac", () => {
    expect(render({ saveState: "local", isDocDirty: true, isMac: true })).toContain("or press ⌘S");
  });

  test("a clean document is Saved, without a Save button", () => {
    const html = render();
    expect(html).toContain("Saved");
    expect(html).not.toContain("Unsaved changes");
    expect(html).not.toContain(">Save</button>");
  });

  test("other states keep their own copy and offer no Save button", () => {
    expect(render({ saveState: "saving", isDocDirty: true })).toContain("Saving…");
    expect(render({ saveState: "offline", isDocDirty: true })).toContain("Saved offline");
    expect(render({ saveState: "error", isDocDirty: true })).toContain("Save failed");
    expect(render({ saveState: "blocked", isDocDirty: true })).toContain("Save needs attention");
    expect(render({ saveState: "readonly", isDocDirty: true })).toContain("Read-only tab");
    for (const saveState of ["saving", "offline", "error", "blocked", "readonly"] as const) {
      expect(render({ saveState, isDocDirty: true })).not.toContain(">Save</button>");
    }
  });
});

describe("save status without a Device Draft", () => {
  test("a clean document says the cloud is its only safety", () => {
    expect(displayedSaveState("idle", true)).toBe("degraded");
    expect(render({ saveState: displayedSaveState("idle", true) })).toContain("Cloud safety only");
  });

  test("unsaved edits are never masked: they say so and offer Save", () => {
    const saveState = displayedSaveState("local", true);
    expect(saveState).toBe("local");
    const html = render({ saveState, isDocDirty: true });
    expect(html).toContain("Unsaved changes");
    expect(html).toContain(">Save</button>");
    expect(html).not.toContain("Cloud safety only");
  });

  test("a healthy Device Draft changes nothing", () => {
    for (const state of ["idle", "local", "saving", "error"] as const) {
      expect(displayedSaveState(state, false)).toBe(state);
    }
  });
});

describe("save status when no Device Draft holds the edits", () => {
  test("offline, unsaved edits are not saved anywhere and must stay open", () => {
    const html = render({ saveState: "offline", isDocDirty: true, deviceDegraded: true });
    expect(html).toContain("Not saved");
    expect(html).not.toContain("Saved offline");
    expect(html).toContain("Not saved anywhere yet. Keep this tab open until you&#x27;re back online.");
    expect(html).not.toContain(">Save</button>");
  });

  test("online, unsaved edits keep Save and say the cloud is the only copy", () => {
    const html = render({ saveState: "local", isDocDirty: true, deviceDegraded: true });
    expect(html).toContain("Unsaved changes");
    expect(html).toContain(">Save</button>");
    expect(html).toContain(
      "Not saved anywhere yet. Narriflow saves to the cloud every few seconds; keep this tab open.",
    );
    expect(html).not.toContain("Kept on this device");
  });

  test("a healthy Device Draft keeps its wording", () => {
    expect(render({ saveState: "offline", isDocDirty: true, deviceDegraded: false })).toContain("Saved offline");
    expect(render({ saveState: "local", isDocDirty: true, deviceDegraded: false })).toContain("Kept on this device");
    expect(render({ saveState: "offline", isDocDirty: true })).toContain("Saved offline");
  });
});

describe("save shortcut", () => {
  const key = (init: Partial<Record<"key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey", string | boolean>>) => ({
    key: "s",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...init,
  }) as Parameters<typeof isSaveShortcut>[0];

  test("⌘S and Ctrl+S are the save shortcut; bare S, Shift and Alt variants are not", () => {
    expect(isSaveShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSaveShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSaveShortcut(key({ metaKey: true, key: "S" }))).toBe(true);
    expect(isSaveShortcut(key({}))).toBe(false);
    expect(isSaveShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isSaveShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSaveShortcut(key({ ctrlKey: true, key: "z" }))).toBe(false);
  });

  const press = (init: Parameters<typeof key>[0] & { repeat?: boolean }) => {
    const save = mock(() => undefined);
    const preventDefault = mock(() => undefined);
    const taken = takeSaveShortcut({ ...key(init), repeat: init.repeat === true, preventDefault }, save);
    return { taken, save, preventDefault };
  };

  test("⌘S and Ctrl+S save and always stop the browser's Save page dialog", () => {
    for (const init of [{ metaKey: true }, { ctrlKey: true }]) {
      const { taken, save, preventDefault } = press(init);
      expect(taken).toBe(true);
      expect(save).toHaveBeenCalledTimes(1);
      expect(preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  test("a held ⌘S still stops the dialog but saves once", () => {
    const { taken, save, preventDefault } = press({ metaKey: true, repeat: true });
    expect(taken).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  test("any other key is left alone", () => {
    const { taken, save, preventDefault } = press({ key: "z", metaKey: true });
    expect(taken).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe("saving while a field is being typed in", () => {
  // A row's text field keeps its draft until it blurs, and the blur is what hands it to the session.
  function fakeField(log: string[], tagName = "TEXTAREA") {
    return {
      tagName,
      isConnected: true,
      selectionStart: 3,
      selectionEnd: 5,
      blur: () => log.push("blur: the field commits its draft"),
      focus: (options?: { preventScroll?: boolean }) => log.push(`focus preventScroll=${options?.preventScroll === true}`),
      setSelectionRange: (start: number, end: number) => log.push(`caret ${start}-${end}`),
    };
  }

  test("the field commits before the save starts, then gets its focus and caret back", () => {
    const log: string[] = [];
    const field = fakeField(log);
    takeSaveShortcut(
      { key: "s", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, preventDefault: () => undefined },
      () => {
        const restore = commitFocusedField(field as unknown as Element);
        log.push("save starts");
        restore();
      },
    );
    expect(log).toEqual([
      "blur: the field commits its draft",
      "save starts",
      "focus preventScroll=true",
      "caret 3-5",
    ]);
  });

  test("a button or the page itself has nothing to commit", () => {
    const log: string[] = [];
    commitFocusedField(fakeField(log, "BUTTON") as unknown as Element)();
    commitFocusedField(null)();
    expect(log).toEqual([]);
  });

  test("a field that left the page is not focused again", () => {
    const log: string[] = [];
    const field = { ...fakeField(log), isConnected: false };
    commitFocusedField(field as unknown as Element)();
    expect(log).toEqual(["blur: the field commits its draft"]);
  });
});

describe("focus restored after a save", () => {
  // A caption row's field seeks to its row when it takes focus; getting focus back after a save is not entering the row.
  test("a normal focus seeks, the focus a save gives back does not", () => {
    const seeks: string[] = [];
    // The field's own focus handler, as the caption row wires it.
    const onFocus = () => seekOnFocus(() => seeks.push("seek to row start"));
    const field = {
      tagName: "TEXTAREA",
      isConnected: true,
      selectionStart: 0,
      selectionEnd: 0,
      blur: () => undefined,
      focus: () => onFocus(),
      setSelectionRange: () => undefined,
    };

    onFocus();
    expect(seeks).toEqual(["seek to row start"]);

    const restore = commitFocusedField(field as unknown as Element);
    restore();
    expect(seeks).toEqual(["seek to row start"]);

    onFocus();
    expect(seeks).toEqual(["seek to row start", "seek to row start"]);
  });

  test("a restore that throws still lets later focus seek", () => {
    const field = {
      tagName: "INPUT",
      isConnected: true,
      blur: () => undefined,
      focus: () => {
        throw new Error("focus failed");
      },
    };
    expect(() => commitFocusedField(field as unknown as Element)()).toThrow("focus failed");
    const seeks: string[] = [];
    seekOnFocus(() => seeks.push("seek"));
    expect(seeks).toEqual(["seek"]);
  });
});
