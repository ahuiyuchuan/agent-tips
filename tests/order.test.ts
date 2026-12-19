/** 拖拽排序的稳定标识与边界回归。 @author ahui */
import { describe, expect, it } from "vitest";
import { reorderById, reorderIds } from "../src/lib/order";

describe("stable drag ordering", () => {
  it("moves only within the supplied list and leaves the input unchanged", () => {
    const original = ["primary", "first", "second"];
    expect(reorderIds(original, "second", "first")).toEqual([
      "primary",
      "second",
      "first",
    ]);
    expect(original).toEqual(["primary", "first", "second"]);
  });

  it("keeps single-item, boundary, and removed-item orders safe", () => {
    expect(reorderIds(["only"], "only", "only")).toEqual(["only"]);
    expect(reorderIds(["first", "last"], "first", "missing")).toEqual([
      "first",
      "last",
    ]);
    expect(reorderIds(["first", "last"], "last", "first")).toEqual([
      "last",
      "first",
    ]);
    expect(reorderById([{ id: "only" }], "missing", "only")).toEqual([
      { id: "only" },
    ]);
  });
});
