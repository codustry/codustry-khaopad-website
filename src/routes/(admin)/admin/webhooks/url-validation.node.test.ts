import { describe, expect, it, vi } from "vitest";

vi.mock("$app/environment", () => ({ dev: false }));
vi.mock("$lib/server/audit", () => ({ logAudit: async () => {} }));

const { actions } = await import("./+page.server");
const { listKnownWebhookEvents } = await import("$lib/server/content/types");

/** Create AND update run the same URL validation (update used to skip it). */
type Event = Parameters<typeof actions.create>[0];

function event(fields: Record<string, string | string[]>) {
  const calls: { op: string; data: unknown }[] = [];
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    for (const x of Array.isArray(v) ? v : [v]) form.append(k, x);
  }
  const url = new URL("https://www.example.org/admin/webhooks");
  return {
    calls,
    event: {
      url,
      request: new Request(url, { method: "POST", body: form }),
      locals: {
        user: { id: "u1", role: "admin" },
        content: {
          createWebhook: async (data: unknown) => {
            calls.push({ op: "create", data });
            return { id: "wh1" };
          },
          updateWebhook: async (id: string, data: unknown) => {
            calls.push({ op: "update", data });
          },
        },
      },
      platform: { env: { PUBLIC_SITE_URL: "https://www.example.org" } },
    } as unknown as Event,
  };
}

const statusOf = (r: unknown) =>
  (r as { status?: number } | undefined)?.status ?? 200;

const EVENT = listKnownWebhookEvents()[0];

const BAD = [
  "javascript:alert(1)",
  "http://hooks.example.com/x",
  "https://127.0.0.1/x",
  "https://localhost/x",
  "https://www.example.org/api/forms/x",
];

describe("webhook URL validation in admin actions", () => {
  for (const op of ["create", "update"] as const) {
    it(`${op} refuses unsafe URLs`, async () => {
      for (const url of BAD) {
        const { event: e, calls } = event({
          id: "wh1",
          label: "L",
          url,
          events: [EVENT],
        });
        expect(statusOf(await actions[op](e)), `${op} ${url}`).toBe(400);
        expect(calls).toHaveLength(0);
      }
    });
  }

  for (const op of ["create", "update"] as const) {
    it(`${op} accepts a public https URL`, async () => {
      const { event: e, calls } = event({
        id: "wh1",
        label: "L",
        url: "https://hooks.example.com/x",
        events: [EVENT],
      });
      expect(statusOf(await actions[op](e))).toBe(200);
      expect(calls).toHaveLength(1);
    });
  }
});
