import { describe, expect, it } from "vitest";
import {
  canSelectMore,
  toggleAllVisible,
  toggleSelection,
  visibleSelectionState,
  type PickerItem,
} from "./resource-picker";

const items: PickerItem[] = [
  { id: "a", title: "A" },
  { id: "b", title: "B" },
  { id: "c", title: "C", disabled: true },
  { id: "d", title: "D" },
];

describe("toggleSelection", () => {
  it("replaces the selection in single mode", () => {
    expect(toggleSelection(["a"], "b", { multiple: false })).toEqual(["b"]);
    expect(toggleSelection(["a"], "a", { multiple: false })).toEqual([]);
  });

  it("adds and removes in multiple mode", () => {
    expect(toggleSelection(["a"], "b", { multiple: true })).toEqual(["a", "b"]);
    expect(toggleSelection(["a", "b"], "a", { multiple: true })).toEqual(["b"]);
  });

  it("refuses to pass max, but always allows removal", () => {
    expect(
      toggleSelection(["a", "b"], "d", { multiple: true, max: 2 }),
    ).toEqual(["a", "b"]);
    expect(
      toggleSelection(["a", "b"], "b", { multiple: true, max: 2 }),
    ).toEqual(["a"]);
  });
});

describe("toggleAllVisible", () => {
  it("selects every enabled visible item and keeps off-screen picks", () => {
    expect(toggleAllVisible(["z"], items, { multiple: true })).toEqual([
      "z",
      "a",
      "b",
      "d",
    ]);
  });

  it("clears only the visible items when all are selected", () => {
    expect(
      toggleAllVisible(["z", "a", "b", "d"], items, { multiple: true }),
    ).toEqual(["z"]);
  });

  it("stops at max", () => {
    expect(toggleAllVisible([], items, { multiple: true, max: 2 })).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("visibleSelectionState / canSelectMore", () => {
  it("reports none / some / all for the header checkbox, ignoring disabled rows", () => {
    expect(visibleSelectionState([], items)).toBe("none");
    expect(visibleSelectionState(["a"], items)).toBe("some");
    expect(visibleSelectionState(["a", "b", "d"], items)).toBe("all");
  });

  it("knows when max is reached", () => {
    expect(canSelectMore(["a"], { multiple: true, max: 1 })).toBe(false);
    expect(canSelectMore(["a"], { multiple: true })).toBe(true);
    expect(canSelectMore(["a"], { multiple: false })).toBe(true);
  });
});
