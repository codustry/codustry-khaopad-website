import { describe, expect, it } from "vitest";
import { actions } from "./+page.server";
import { navItemHref } from "$lib/server/content/navigation";
import type { NavigationItemRecord } from "$lib/server/content/types";

/**
 * Custom navigation URLs end up in every public page's header/footer
 * `<a href>`, so `javascript:` and friends are refused on save and
 * neutralised on render.
 */
type AddItemEvent = Parameters<typeof actions.addItem>[0];

function addItemEvent(fields: Record<string, string>) {
  const created: unknown[] = [];
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const event = {
    request: new Request("https://www.example.com/admin/navigation", {
      method: "POST",
      body: form,
    }),
    locals: {
      user: { id: "u1", role: "editor" },
      content: {
        listMenus: async () => [{ id: "m1", items: [] }],
        createNavigationItem: async (input: unknown) => {
          created.push(input);
          return { id: "n1" };
        },
      },
    },
    platform: {},
  } as unknown as AddItemEvent;
  return { event, created };
}

const statusOf = (r: unknown) =>
  (r as { status?: number } | undefined)?.status ?? 200;

describe("navigation custom URL on save", () => {
  it("refuses javascript:, data:, protocol-relative and bare URLs", async () => {
    for (const custom_url of [
      "javascript:fetch('/admin/users')",
      " JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "//evil.example",
      "evil.example",
    ]) {
      const { event, created } = addItemEvent({
        menu_id: "m1",
        label_en: "x",
        kind: "custom",
        custom_url,
      });
      expect(statusOf(await actions.addItem(event)), custom_url).toBe(400);
      expect(created).toHaveLength(0);
    }
  });

  it("refuses an unknown kind", async () => {
    const { event, created } = addItemEvent({
      menu_id: "m1",
      label_en: "x",
      kind: "script",
      target_id: "t",
    });
    expect(statusOf(await actions.addItem(event))).toBe(400);
    expect(created).toHaveLength(0);
  });

  it("stores site paths and http(s) / mailto / tel links", async () => {
    for (const custom_url of [
      "/about",
      "https://example.com",
      "mailto:a@example.com",
      "tel:+1555",
    ]) {
      const { event, created } = addItemEvent({
        menu_id: "m1",
        label_en: "x",
        kind: "custom",
        custom_url,
      });
      expect(await actions.addItem(event)).toEqual({ ok: true });
      expect(created[0]).toMatchObject({
        kind: "custom",
        customUrl: custom_url,
      });
    }
  });
});

describe("navItemHref on render", () => {
  const lookup = {
    pageSlugById: new Map<string, string>(),
    articleSlugById: new Map<string, string>(),
    categorySlugById: new Map<string, string>(),
    tagSlugById: new Map<string, string>(),
  };
  const item = (over: Partial<NavigationItemRecord>) =>
    ({
      id: "n",
      menuId: "m",
      parentId: null,
      position: 0,
      labels: { en: "x" },
      kind: "custom",
      targetId: null,
      customUrl: null,
      createdAt: "",
      ...over,
    }) as NavigationItemRecord;

  it("neutralises a stored javascript: URL", () => {
    expect(
      navItemHref(item({ customUrl: "javascript:alert(1)" }), "en", lookup),
    ).toBe("#");
  });

  it("keeps a safe stored URL", () => {
    expect(navItemHref(item({ customUrl: "/en/about" }), "en", lookup)).toBe(
      "/en/about",
    );
  });

  it("an unknown kind renders a dead link, not undefined", () => {
    expect(navItemHref(item({ kind: "bogus" as never }), "en", lookup)).toBe(
      "#",
    );
  });
});
