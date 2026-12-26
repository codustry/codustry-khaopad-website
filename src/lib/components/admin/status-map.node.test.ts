import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  STATUS_MAP,
  TONE_CLASSES,
  humanizeStatus,
  statusLabel,
  statusTone,
} from "./status-map";

const ROOT = new URL("../../../../", import.meta.url).pathname;
const en = JSON.parse(readFileSync(ROOT + "messages/en.json", "utf8"));
const th = JSON.parse(readFileSync(ROOT + "messages/th.json", "utf8"));

const entries = Object.entries(STATUS_MAP).flatMap(([domain, values]) =>
  Object.entries(values).map(([value, entry]) => ({ domain, value, entry })),
);

describe("status map", () => {
  it("has a label in every locale for every status", () => {
    const missing = entries
      .filter(({ entry }) => !en[entry.key] || !th[entry.key])
      .map(({ domain, value, entry }) => `${domain}.${value} → ${entry.key}`);
    expect(missing).toEqual([]);
  });

  it("keeps each entry's key and message function in step", () => {
    // The key is what this test can check against messages/*.json; the
    // function is what renders. They must name the same message.
    const mismatched = entries
      .filter(({ entry }) => entry.label() !== en[entry.key])
      .map(({ domain, value }) => `${domain}.${value}`);
    expect(mismatched).toEqual([]);
  });

  it("never shows a raw value or snake_case as a label", () => {
    for (const { entry } of entries) {
      expect(entry.label()).not.toMatch(/_/);
      expect(entry.label().charAt(0)).toBe(
        entry.label().charAt(0).toUpperCase(),
      );
    }
  });

  it("applies the Polaris tone rules", () => {
    // Draft is a normal state (not amber); a refund is a completed
    // operation (not red); "someone should act" is attention.
    expect(statusTone("content", "draft")).toBe("neutral");
    expect(statusTone("product", "draft")).toBe("neutral");
    expect(statusTone("payment", "refunded")).toBe("neutral");
    expect(statusTone("payment", "pending")).toBe("attention");
    expect(statusTone("fulfillment", "unfulfilled")).toBe("attention");
    expect(statusTone("moderation", "pending")).toBe("attention");
    expect(statusTone("credential", "not_set")).toBe("attention");
    expect(statusTone("content", "published")).toBe("success");
  });

  it("labels known values and humanises unknown ones", () => {
    expect(statusLabel("payment", "partially_refunded")).toBe(
      "Partially refunded",
    );
    expect(statusLabel("payment", "PAID")).toBe("Paid");
    expect(statusLabel("product", "some_plugin_state")).toBe(
      "Some plugin state",
    );
    expect(statusTone("product", "some_plugin_state")).toBe("neutral");
    expect(humanizeStatus("not-set")).toBe("Not set");
  });

  it("styles tones with admin tokens, not raw palette classes", () => {
    for (const cls of Object.values(TONE_CLASSES)) {
      expect(cls).toMatch(/var\(--admin-/);
      expect(cls).not.toMatch(/\b(green|amber|red|blue)-\d/);
    }
  });
});
