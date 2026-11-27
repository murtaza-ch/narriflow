import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { RecipeError, RecipeService } from "./recipe.service";
import { workspaceService } from "./workspace.service";

/** R1: the Workspace's default Recipe. A soft delete never fires the foreign
 * key's SET NULL, so delete clears the pointer itself under the row lock. */

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE = "00000000-0000-4000-8000-000000000002";
const USER = "00000000-0000-4000-8000-000000000003";
const RECIPE = "00000000-0000-4000-8000-0000000000a1";
const SECOND = "00000000-0000-4000-8000-0000000000a2";
const FOREIGN = "00000000-0000-4000-8000-0000000000b1";
const GONE = "00000000-0000-4000-8000-0000000000c1";
const scope = { actorUserId: USER, workspaceId: WORKSPACE };

type RecipeRow = { id: string; workspaceId: string; deletedAt: Date | null; revision: number; contentRevision: number };

/** Recipes, Workspaces and rule counts in memory. A transaction rolls back on a
 * throw; `log` records each lock and write in order. A method this fake lacks
 * (grants, rules beyond a count) fails the test if the service calls it. */
function fakeDatabase(options: { rulesUsing?: string[] } = {}) {
  const state = {
    recipes: new Map<string, RecipeRow>([
      [RECIPE, { id: RECIPE, workspaceId: WORKSPACE, deletedAt: null, revision: 4, contentRevision: 2 }],
      [SECOND, { id: SECOND, workspaceId: WORKSPACE, deletedAt: null, revision: 1, contentRevision: 1 }],
      [FOREIGN, { id: FOREIGN, workspaceId: OTHER_WORKSPACE, deletedAt: null, revision: 1, contentRevision: 1 }],
      [GONE, { id: GONE, workspaceId: WORKSPACE, deletedAt: new Date("2026-11-01T00:00:00Z"), revision: 2, contentRevision: 1 }],
    ]),
    defaults: new Map<string, string | null>([[WORKSPACE, null], [OTHER_WORKSPACE, FOREIGN]]),
  };
  const log: string[] = [];
  let open = false;
  const inTx = (entry: string) => log.push(open ? `tx:${entry}` : entry);

  const client = {
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = strings.join("?");
      const [recipeId, workspaceId] = values as [string, string];
      const lock = sql.includes("FOR UPDATE") ? "update" : sql.includes("FOR SHARE") ? "share" : null;
      if (!lock || !sql.includes(`FROM "Recipe"`)) throw new Error(`unexpected raw query: ${sql}`);
      inTx(`lock:${lock}:${recipeId}`);
      const row = state.recipes.get(recipeId);
      return row && row.workspaceId === workspaceId && !row.deletedAt ? [{ id: row.id }] : [];
    },
    recipe: {
      async update({ where, data }: { where: { id: string }; data: Partial<RecipeRow> }) {
        inTx(`recipe.update:${where.id}`);
        const row = { ...state.recipes.get(where.id)!, ...data };
        state.recipes.set(where.id, row);
        return row;
      },
    },
    autopilotRule: {
      async count({ where }: { where: { recipeId: string } }) {
        return (options.rulesUsing ?? []).filter((id) => id === where.recipeId).length;
      },
    },
    workspace: {
      async update({ where, data }: { where: { id: string }; data: { defaultRecipeId: string | null } }) {
        inTx(`workspace.update:${data.defaultRecipeId}`);
        state.defaults.set(where.id, data.defaultRecipeId);
        return {};
      },
      async updateMany({ where, data }: { where: { id: string; defaultRecipeId: string }; data: { defaultRecipeId: null } }) {
        inTx(`workspace.clearIf:${where.defaultRecipeId}`);
        if (state.defaults.get(where.id) !== where.defaultRecipeId) return { count: 0 };
        state.defaults.set(where.id, data.defaultRecipeId);
        return { count: 1 };
      },
      async findUnique({ where }: { where: { id: string } }) {
        const id = state.defaults.get(where.id);
        const recipe = id ? state.recipes.get(id) : undefined;
        return { defaultRecipe: recipe ? { id: recipe.id, deletedAt: recipe.deletedAt } : null };
      },
    },
    async $transaction<T>(body: (tx: unknown) => Promise<T>): Promise<T> {
      const saved = { recipes: new Map([...state.recipes].map(([id, row]) => [id, { ...row }])), defaults: new Map(state.defaults) };
      open = true;
      try {
        return await body(client);
      } catch (error) {
        state.recipes = saved.recipes;
        state.defaults = saved.defaults;
        log.push("rollback");
        throw error;
      } finally {
        open = false;
      }
    },
  };

  const run = <T>(operation: () => Promise<T>) =>
    withDatabaseScope(createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) }), operation);
  return { state, log, run };
}

const refusal = (code: string) => expect.objectContaining({ code }) as unknown as RecipeError;

describe("the default Recipe", () => {
  let service: RecipeService;
  let actor: ReturnType<typeof spyOn>;
  beforeEach(() => {
    service = new RecipeService();
    actor = spyOn(workspaceService, "requireActor").mockResolvedValue({ pricingTier: "pro" } as never);
  });
  afterEach(() => actor.mockRestore());

  test("set-default takes the Recipe's row lock, then writes the pointer, and needs content.edit", async () => {
    const db = fakeDatabase();
    expect(await db.run(() => service.setDefault(scope, RECIPE))).toEqual({ defaultRecipeId: RECIPE });
    expect(db.state.defaults.get(WORKSPACE)).toBe(RECIPE);
    expect(db.log).toEqual([`tx:lock:share:${RECIPE}`, `tx:workspace.update:${RECIPE}`]);
    expect(actor).toHaveBeenCalledWith(USER, WORKSPACE, "content.edit");
  });

  test("set-default changes no Recipe revision", async () => {
    const db = fakeDatabase();
    const before = { ...db.state.recipes.get(RECIPE)! };
    await db.run(() => service.setDefault(scope, RECIPE));
    expect(db.state.recipes.get(RECIPE)).toEqual(before);
  });

  test("a Recipe of another Workspace is refused and the pointer stays", async () => {
    const db = fakeDatabase();
    await db.run(() => service.setDefault(scope, SECOND));
    await expect(db.run(() => service.setDefault(scope, FOREIGN))).rejects.toEqual(refusal("recipe_not_found"));
    expect(db.state.defaults.get(WORKSPACE)).toBe(SECOND);
  });

  test("a deleted Recipe is refused", async () => {
    const db = fakeDatabase();
    await expect(db.run(() => service.setDefault(scope, GONE))).rejects.toEqual(refusal("recipe_not_found"));
    expect(db.state.defaults.get(WORKSPACE)).toBeNull();
    expect(db.log).not.toContain(`tx:workspace.update:${GONE}`);
  });

  test("an id that is not a UUID is refused before any query", async () => {
    const db = fakeDatabase();
    await expect(db.run(() => service.setDefault(scope, "not-a-uuid"))).rejects.toEqual(refusal("recipe_not_found"));
    expect(db.log).toEqual([]);
  });

  test("null clears the default without locking a Recipe", async () => {
    const db = fakeDatabase();
    await db.run(() => service.setDefault(scope, RECIPE));
    db.log.length = 0;
    expect(await db.run(() => service.setDefault(scope, null))).toEqual({ defaultRecipeId: null });
    expect(db.state.defaults.get(WORKSPACE)).toBeNull();
    expect(db.log).toEqual(["tx:workspace.update:null"]);
  });

  test("deleting the default Recipe clears the pointer in the same transaction, after the row lock", async () => {
    const db = fakeDatabase();
    await db.run(() => service.setDefault(scope, RECIPE));
    db.log.length = 0;
    await db.run(() => service.delete(scope, RECIPE));
    expect(db.state.recipes.get(RECIPE)?.deletedAt).toBeInstanceOf(Date);
    expect(db.state.defaults.get(WORKSPACE)).toBeNull();
    expect(db.log).toEqual([`tx:lock:update:${RECIPE}`, `tx:recipe.update:${RECIPE}`, `tx:workspace.clearIf:${RECIPE}`]);
  });

  test("deleting another Recipe leaves the default alone", async () => {
    const db = fakeDatabase();
    await db.run(() => service.setDefault(scope, RECIPE));
    await db.run(() => service.delete(scope, SECOND));
    expect(db.state.defaults.get(WORKSPACE)).toBe(RECIPE);
  });

  test("a delete refused as recipe_in_use leaves the Recipe and the pointer", async () => {
    const db = fakeDatabase({ rulesUsing: [RECIPE] });
    await db.run(() => service.setDefault(scope, RECIPE));
    await expect(db.run(() => service.delete(scope, RECIPE))).rejects.toEqual(refusal("recipe_in_use"));
    expect(db.state.recipes.get(RECIPE)?.deletedAt).toBeNull();
    expect(db.state.defaults.get(WORKSPACE)).toBe(RECIPE);
    expect(db.log).not.toContain(`tx:workspace.clearIf:${RECIPE}`);
  });

  test("the read returns the live default, and a pointer at a deleted Recipe reads as null", async () => {
    const db = fakeDatabase();
    expect(await db.run(() => service.getDefaultId(scope))).toBeNull();
    await db.run(() => service.setDefault(scope, RECIPE));
    expect(await db.run(() => service.getDefaultId(scope))).toBe(RECIPE);
    db.state.defaults.set(WORKSPACE, GONE);
    expect(await db.run(() => service.getDefaultId(scope))).toBeNull();
    expect(actor).toHaveBeenLastCalledWith(USER, WORKSPACE, "content.view");
  });
});
