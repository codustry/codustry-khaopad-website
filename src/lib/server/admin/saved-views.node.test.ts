/**
 * Saved views: validation runs before any query, ownership is enforced
 * in SQL, and the endpoint takes the user id from the session only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SavedViewError, createSavedView } from "./saved-views";

// Validation throws before D1 is touched, so a null database is enough.
const db = null as unknown as D1Database;
const base = {
  userId: "u1",
  resource: "orders",
  name: "Unpaid",
  query: "view=unpaid",
};

describe("createSavedView validation", () => {
  it.each([
    [{ resource: "Orders!" }, "Invalid resource"],
    [{ name: "   " }, "Name is required"],
    [{ name: "x".repeat(41) }, "Name is too long"],
    [{ query: "page=2" }, "Nothing to save"],
    [{ query: `q=${"a".repeat(600)}` }, "Query is too long"],
  ])("rejects %o", async (patch, message) => {
    await expect(createSavedView(db, { ...base, ...patch })).rejects.toThrow(
      SavedViewError,
    );
    await expect(createSavedView(db, { ...base, ...patch })).rejects.toThrow(
      message,
    );
  });
});

describe("saved views (source pins)", () => {
  const service = readFileSync(
    new URL("./saved-views.ts", import.meta.url),
    "utf8",
  );
  const endpoint = readFileSync(
    new URL(
      "../../../routes/api/admin/saved-views/+server.ts",
      import.meta.url,
    ),
    "utf8",
  );

  it("deletes only the caller's own view", () => {
    expect(service).toMatch(/WHERE id = \?1 AND user_id = \?2/);
  });

  it("takes the owner from the session, never the request body", () => {
    expect(endpoint).toContain("userId: user.id");
    expect(endpoint).not.toMatch(/body\.userId/);
    expect(endpoint).toMatch(/hasRole\(locals\.user, "editor"\)/);
  });
});
