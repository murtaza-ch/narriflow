import { describe, expect, test } from "bun:test";
import { shareResults, userSearch } from "./search";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("userSearch", () => {
  test("reads each shape of search", () => {
    expect(userSearch(ID)).toEqual({ id: ID });
    expect(userSearch("user_2abc")).toEqual({ clerkId: "user_2abc" });
    expect(userSearch("cus_123")).toBeNull();
    expect(userSearch("sub_123")).toBeNull();
    expect(userSearch("sam@example")).toMatchObject({ primaryEmail: { contains: "sam@example" } });
    expect(userSearch("sam lee")).toMatchObject({ AND: [{}, {}] });
  });
});

describe("shareResults", () => {
  const rows = (count: number) => Array.from({ length: count }, (_, index) => index);
  const sizes = (users: number, workspaces: number) => {
    const shared = shareResults(rows(users), rows(workspaces), 8);
    return [shared.users.length, shared.workspaces.length];
  };

  test("never answers more than the limit and fills an unused share", () => {
    expect(sizes(8, 8)).toEqual([4, 4]);
    expect(sizes(8, 1)).toEqual([7, 1]);
    expect(sizes(1, 8)).toEqual([1, 7]);
    expect(sizes(0, 3)).toEqual([0, 3]);
  });
});
