import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { ApiError, createIntent } from "@narriflow/api-client/core";
import { buildGenerationContentPack, type RecipeSnapshot } from "@narriflow/validators";
import type { RecipeEditorProps } from "./recipe-editor";
import type { RecipesApi } from "./recipes-data";

const browser = new Window({ url: "http://localhost:3000/recipes/r1" });
const notify = mock((_toast: { type: string; title: string; description?: string }) => undefined);
const confirm = mock(async () => true);
mock.module("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
mock.module("@narriflow/ui/components/toaster", () => ({ toaster: { create: notify } }));
mock.module("@narriflow/ui/components/confirm-dialog", () => ({ useConfirm: () => ({ confirm, dialog: null }) }));

// react-dom reads the DOM globals when it loads, so it is imported after they are set.
let createRoot: typeof import("react-dom/client").createRoot;
let RecipeEditor: typeof import("./recipe-editor").RecipeEditor;
let emptyRecipeDraft: typeof import("./recipe-form").emptyRecipeDraft;
let storedDraftKey: typeof import("./stored-draft").storedDraftKey;
let writeStoredDraft: typeof import("./stored-draft").writeStoredDraft;
let draftFromRecipe: typeof import("./recipe-form").draftFromRecipe;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let root: Root | null = null;

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement,
    Element: browser.Element,
    Node: browser.Node,
    Event: browser.Event,
    MutationObserver: browser.MutationObserver,
    ResizeObserver: NoopObserver,
    IntersectionObserver: NoopObserver,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: (cb: FrameRequestCallback) => browser.setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: number) => browser.clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ createRoot } = await import("react-dom/client"));
  ({ RecipeEditor } = await import("./recipe-editor"));
  ({ emptyRecipeDraft, draftFromRecipe } = await import("./recipe-form"));
  ({ storedDraftKey, writeStoredDraft } = await import("./stored-draft"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  browser.sessionStorage.clear();
  notify.mockClear();
  confirm.mockClear();
});
afterAll(() => browser.close());

function recipe(overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name: "Weekly show",
    revision: 3,
    brandProfileId: null,
    languageCode: "en",
    contentPack: buildGenerationContentPack(),
    finishing: null,
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

/** A promise the test settles by hand, for a request that is still in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeApi(actions: Partial<RecipesApi["actions"]> = {}): RecipesApi {
  const unused = async (): Promise<never> => {
    throw new Error("not used");
  };
  return {
    actions: { create: unused, duplicate: unused, update: unused, remove: unused, setDefault: unused, ...actions },
    createIntent: () => createIntent(),
    changed: async () => {},
    reload: async () => {},
  };
}

async function render(props: Partial<RecipeEditorProps> & Pick<RecipeEditorProps, "target" | "api">) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => {
    root!.render(
      <ChakraProvider value={system}>
        <RecipeEditor
          brandProfiles={[]}
          brandLooks={{}}
          defaultLook={null}
          canEdit
          access={{ role: "editor", status: "active" }}
          finishingAvailable
          queueAccounts={[]}
          navigate={() => {}}
          onReload={async () => {}}
          {...props}
        />
      </ChakraProvider>,
    );
  });
  return container;
}

const q = <T extends Element = HTMLElement>(dom: Element, selector: string) => {
  const found = dom.querySelector(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found as unknown as T;
};
const button = (dom: Element, label: string) => {
  const found = [...dom.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  if (!found) throw new Error(`missing button ${label}`);
  return found as unknown as HTMLButtonElement;
};

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new browser.Event("input", { bubbles: true }) as unknown as Event);
  });
}
async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

test("while Update recipe runs the form is read-only, then it shows what was saved", async () => {
  const saved = recipe();
  const request = deferred<RecipeSnapshot & { warnings: [] }>();
  const update = mock((_id: string, _input: unknown) => request.promise);
  const dom = await render({ target: { kind: "edit", recipe: saved }, api: makeApi({ update: update as never }), initialOpen: ["find"] });
  const name = q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]');
  await type(name, "Renamed");
  await click(button(dom, "Update recipe"));
  expect(update).toHaveBeenCalledWith(saved.id, { name: "Renamed", expectedRevision: 3 });
  // In flight: nothing can be edited, so the answer can't overwrite newer edits.
  expect(name.disabled).toBe(true);
  expect(button(dom, "TikTok").disabled).toBe(true);
  expect(q<HTMLTextAreaElement>(dom, "textarea").readOnly).toBe(true);
  expect(button(dom, "Concise").disabled).toBe(true);
  await act(async () => request.resolve({ ...saved, name: "Renamed", revision: 4, warnings: [] }));
  expect(name.disabled).toBe(false);
  expect(name.value).toBe("Renamed");
  expect(button(dom, "Update recipe").disabled).toBe(true);
});

test("Create recipe leaves only after the answer, for the Recipe it created", async () => {
  const request = deferred<RecipeSnapshot>();
  const create = mock((_input: unknown, _key: string) => request.promise);
  const navigate = mock((_href: string, _mode?: string) => {});
  const dom = await render({ target: { kind: "new", draft: { ...emptyRecipeDraft(null), name: "Draft name" }, base: undefined }, api: makeApi({ create: create as never }), navigate });
  await click(button(dom, "Create recipe"));
  expect(create).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();
  expect(q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]').disabled).toBe(true);
  await act(async () => request.resolve(recipe({ id: "00000000-0000-4000-8000-0000000000e9", name: "Draft name (server)" })));
  expect(navigate).toHaveBeenCalledWith("/recipes/00000000-0000-4000-8000-0000000000e9", "replace");
  expect(notify).toHaveBeenCalledWith({ type: "success", title: "Recipe created", description: "Draft name (server)" });
});

test("a reload that fails after a conflict keeps the edits and says so", async () => {
  const saved = recipe();
  const update = mock(async () => {
    throw new ApiError({ code: "recipe_revision_conflict", message: "Changed", status: 409 });
  });
  const onReload = mock(async () => {
    throw new ApiError({ code: "network_error", message: "Offline", status: 0 });
  });
  const dom = await render({ target: { kind: "edit", recipe: saved }, api: makeApi({ update: update as never }), onReload });
  const name = q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]');
  await type(name, "My edit");
  await click(button(dom, "Update recipe"));
  expect(dom.textContent).toContain("Someone else changed this Recipe.");
  await click(button(dom, "Reload recipe"));
  expect(onReload).toHaveBeenCalledTimes(1);
  expect(dom.textContent).toContain("The Recipe could not be reloaded. Your changes are still here; try again.");
  expect(name.value).toBe("My edit");
});

test("an unsaved draft is kept for this tab and put back on return; Discard drops it", async () => {
  const saved = recipe();
  const key = storedDraftKey(saved.workspaceId, { recipeId: saved.id });
  let dom = await render({ target: { kind: "edit", recipe: saved }, api: makeApi(), draftKey: key });
  expect(dom.textContent).not.toContain("Restored your unsaved changes");
  await type(q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]'), "Half done");
  expect(JSON.parse(browser.sessionStorage.getItem(key) ?? "null")).toMatchObject({ revision: 3, draft: { name: "Half done" } });

  // Browser Back, a Workspace switch or a crash: the editor is gone, then opened again.
  await act(async () => root?.unmount());
  browser.document.body.replaceChildren();
  dom = await render({ target: { kind: "edit", recipe: saved }, api: makeApi(), draftKey: key });
  expect(q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]').value).toBe("Half done");
  expect(dom.textContent).toContain("Restored your unsaved changes");
  await click(button(dom, "Discard"));
  expect(q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]').value).toBe("Weekly show");
  expect(dom.textContent).not.toContain("Restored your unsaved changes");
  expect(browser.sessionStorage.getItem(key)).toBeNull();
});

test("a draft kept from an older revision is not put back over a newer save", async () => {
  const saved = recipe({ revision: 5 });
  const key = storedDraftKey(saved.workspaceId, { recipeId: saved.id });
  writeStoredDraft(key, { draft: { ...draftFromRecipe(saved), name: "Old edit" }, revision: 4 });
  const dom = await render({ target: { kind: "edit", recipe: saved }, api: makeApi(), draftKey: key });
  expect(q<HTMLInputElement>(dom, 'input[aria-label="Recipe name"]').value).toBe("Weekly show");
  expect(browser.sessionStorage.getItem(key)).toBeNull();
});

test("a tone chip adds a whole entry and leaves a saved entry with a comma as it is", async () => {
  const saved = recipe({ contentPack: { ...buildGenerationContentPack(), toneConstraints: ["warm, but direct"] } });
  const update = mock(async (_id: string, input: { expectedRevision: number }) => ({ ...saved, revision: input.expectedRevision + 1, warnings: [] }));
  const dom = await render({ target: { kind: "edit", recipe: saved }, api: makeApi({ update: update as never }), initialOpen: ["find"] });
  expect(dom.textContent).toContain("warm, but direct");
  await click(button(dom, "Concise"));
  await click(button(dom, "Update recipe"));
  const sent = update.mock.calls[0]?.[1] as { contentPack: { toneConstraints: string[] } };
  expect(sent.contentPack.toneConstraints).toEqual(["warm, but direct", "concise"]);
});
