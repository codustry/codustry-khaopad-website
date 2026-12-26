/**
 * Public write endpoints: newsletter subscribe, forms, comments and the
 * analytics beacon. Handlers are called directly with a fake event.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("$plugins/shop/cart-cookie", () => ({
  readCartSession: (c: { get(n: string): string | undefined }) =>
    c.get("khaopad_shop_cart") ?? null,
  ensureCartSession: () => {
    throw new Error("public endpoints must not mint the cart cookie");
  },
}));

const trackDynamic = vi.fn(async () => {});
vi.mock("$lib/server/analytics/track", async (orig) => ({
  ...(await orig<typeof import("$lib/server/analytics/track")>()),
  trackDynamic,
  track: vi.fn(async () => {}),
}));

vi.mock("$lib/server/audit", () => ({ logAudit: vi.fn(async () => {}) }));
vi.mock("$lib/server/webhooks", () => ({
  dispatchEvent: vi.fn(async () => 0),
}));

const sendEmail = vi.fn(async () => ({ ok: true as const }));
vi.mock("$lib/server/newsletter", async (orig) => ({
  ...(await orig<typeof import("$lib/server/newsletter")>()),
  sendEmail,
}));

const verifyTurnstile = vi.fn();
vi.mock("$lib/server/turnstile", async (orig) => ({
  ...(await orig<typeof import("$lib/server/turnstile")>()),
  verifyTurnstile,
}));

const { POST: newsletterPOST } = await import("./newsletter/subscribe/+server");
const { POST: formsPOST } = await import("./forms/[key]/+server");
const { POST: commentsPOST } = await import("./comments/+server");
const { POST: trackPOST } = await import("./analytics/track/+server");

const ORIGIN = "https://site.example";
const status = (e: unknown) => (e as { status?: number })?.status;
const call = async <T>(fn: () => T) => {
  try {
    return await fn();
  } catch (e) {
    return e;
  }
};

/** In-memory stand-in for the auth_reset_throttle claim statement. */
function throttleDb() {
  const rows = new Map<string, { start: number; n: number }>();
  return {
    rows,
    prepare: () => ({
      bind: (key: string, now: number, cutoff: number, max: number) => ({
        run: async () => {
          const r = rows.get(key);
          if (!r || r.start <= cutoff) {
            rows.set(key, { start: now, n: 1 });
            return { meta: { changes: 1 } };
          }
          if (r.n < max) {
            r.n++;
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
      }),
    }),
  };
}

function newsletterEvent(opts: {
  settings?: Record<string, unknown>;
  env?: Record<string, unknown>;
  email?: string;
  ip?: string;
}) {
  const createSubscriber = vi.fn(
    async (d: { email: string; autoConfirm: boolean }) => ({
      id: "s1",
      email: d.email,
      token: "t",
      confirmedAt: d.autoConfirm ? "now" : null,
    }),
  );
  const ev = {
    request: new Request(`${ORIGIN}/api/newsletter/subscribe`, {
      method: "POST",
      body: new URLSearchParams({ email: opts.email ?? "a@b.co" }),
    }),
    url: new URL(`${ORIGIN}/api/newsletter/subscribe`),
    locals: {
      content: {
        getSettings: async () => opts.settings ?? {},
        getSubscriberByEmail: async () => null,
        createSubscriber,
      },
    },
    platform: { env: { BETTER_AUTH_SECRET: "s", ...opts.env } },
    getClientAddress: () => opts.ip ?? "1.2.3.4",
  } as unknown as Parameters<typeof newsletterPOST>[0];
  return { ev, createSubscriber };
}

describe("POST /api/newsletter/subscribe", () => {
  it("refuses signups (503) when no provider is set and single opt-in is unset", async () => {
    const { ev, createSubscriber } = newsletterEvent({});
    expect(status(await call(() => newsletterPOST(ev)))).toBe(503);
    expect(createSubscriber).not.toHaveBeenCalled();
  });

  it("auto-confirms only on an explicit allowSingleOptIn: true", async () => {
    const { ev, createSubscriber } = newsletterEvent({
      settings: { "newsletter.allowSingleOptIn": true },
    });
    const res = (await newsletterPOST(ev)) as Response;
    expect(res.status).toBe(200);
    expect(createSubscriber.mock.calls[0][0]).toMatchObject({
      autoConfirm: true,
    });
  });

  it("applies the ratelimit binding, keyed on the keyed IP hash", async () => {
    const keys: string[] = [];
    let n = 0;
    const AUTH_RATE_LIMITER = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: ++n <= 2 };
      },
    };
    const codes: Array<number | undefined> = [];
    for (let i = 0; i < 3; i++) {
      const { ev } = newsletterEvent({
        settings: { "newsletter.allowSingleOptIn": true },
        env: { AUTH_RATE_LIMITER },
      });
      const r = await call(() => newsletterPOST(ev));
      codes.push(r instanceof Response ? r.status : status(r));
    }
    expect(codes).toEqual([200, 200, 429]);
    expect(keys[0]).toMatch(/^newsletter\|[0-9a-f]{16}$/);
    expect(keys.join()).not.toContain("1.2.3.4");
  });

  it("applies a durable per-IP window in D1", async () => {
    const DB = throttleDb();
    const codes: Array<number | undefined> = [];
    for (let i = 0; i < 11; i++) {
      const { ev } = newsletterEvent({
        settings: { "newsletter.allowSingleOptIn": true },
        env: { DB },
        email: `u${i}@b.co`,
      });
      const r = await call(() => newsletterPOST(ev));
      codes.push(r instanceof Response ? r.status : status(r));
    }
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
    expect([...DB.rows.keys()].join()).not.toContain("1.2.3.4");
  });

  it("sends at most one confirmation email per address per window", async () => {
    sendEmail.mockClear();
    const DB = throttleDb();
    const settings = {
      "newsletter.resendKey": "re_x",
      "newsletter.senderAddress": "Site <a@b.co>",
    };
    for (let i = 0; i < 3; i++) {
      const { ev } = newsletterEvent({
        settings,
        env: { DB },
        ip: `10.0.0.${i}`,
        email: "victim@example.com",
      });
      expect(((await newsletterPOST(ev)) as Response).status).toBe(200);
    }
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect([...DB.rows.keys()].join()).not.toContain("victim");
  });

  it("rejects an address with invisible characters", async () => {
    const { ev } = newsletterEvent({
      settings: { "newsletter.allowSingleOptIn": true },
      email: "a​@b.co",
    });
    expect(status(await call(() => newsletterPOST(ev)))).toBe(400);
  });
});

function formEvent(opts: {
  env?: Record<string, unknown>;
  body?: Record<string, string>;
  created?: unknown;
}) {
  const createFormSubmissionWithinLimit = vi.fn(
    async () =>
      (opts.created === undefined ? { id: "sub1" } : opts.created) as unknown,
  );
  const ev = {
    request: new Request(`${ORIGIN}/api/forms/contact`, {
      method: "POST",
      body: new URLSearchParams(opts.body ?? { email: "a@b.co" }),
    }),
    params: { key: "contact" },
    locals: {
      content: {
        getFormByKey: async () => ({
          id: "f1",
          key: "contact",
          label: "Contact",
          enabled: true,
          fields: [
            { name: "email", label: "Email", kind: "email", required: true },
          ],
          successMessages: {},
        }),
        createFormSubmissionWithinLimit,
      },
    },
    platform: { env: { BETTER_AUTH_SECRET: "s", ...opts.env } },
    getClientAddress: () => "1.2.3.4",
  } as unknown as Parameters<typeof formsPOST>[0];
  return { ev, createFormSubmissionWithinLimit };
}

describe("POST /api/forms/[key]", () => {
  it("stores through the atomic limited insert with a keyed IP hash", async () => {
    const { ev, createFormSubmissionWithinLimit } = formEvent({});
    const res = (await formsPOST(ev)) as Response;
    expect(res.status).toBe(201);
    const [data, limit] = createFormSubmissionWithinLimit.mock
      .calls[0] as unknown as [{ ipHash: string }, { max: number }];
    expect(data.ipHash).toMatch(/^[0-9a-f]{16}$/);
    expect(limit.max).toBe(3);
  });

  it("answers 429 when the limited insert is refused", async () => {
    const { ev } = formEvent({ created: null });
    expect(status(await call(() => formsPOST(ev)))).toBe(429);
  });

  it("skips Turnstile when no secret is configured", async () => {
    verifyTurnstile.mockClear();
    await formsPOST(formEvent({}).ev);
    expect(verifyTurnstile).not.toHaveBeenCalled();
  });

  it("requires a valid Turnstile token when TURNSTILE_SECRET_KEY is set", async () => {
    verifyTurnstile.mockReset();
    verifyTurnstile.mockResolvedValueOnce({ ok: false, reason: "invalid" });
    const bad = formEvent({
      env: { TURNSTILE_SECRET_KEY: "sec" },
      body: { email: "a@b.co", "cf-turnstile-response": "nope" },
    });
    expect(status(await call(() => formsPOST(bad.ev)))).toBe(400);
    expect(bad.createFormSubmissionWithinLimit).not.toHaveBeenCalled();
    expect(verifyTurnstile.mock.calls[0]).toEqual(["sec", "nope", "1.2.3.4"]);

    verifyTurnstile.mockResolvedValueOnce({ ok: false, reason: "unavailable" });
    const down = formEvent({ env: { TURNSTILE_SECRET_KEY: "sec" } });
    expect(status(await call(() => formsPOST(down.ev)))).toBe(503);

    verifyTurnstile.mockResolvedValueOnce({ ok: true });
    const good = formEvent({
      env: { TURNSTILE_SECRET_KEY: "sec" },
      body: { email: "a@b.co", "cf-turnstile-response": "tok" },
    });
    expect(((await formsPOST(good.ev)) as Response).status).toBe(201);
    // The token is not stored with the submission.
    const [data] = good.createFormSubmissionWithinLimit.mock
      .calls[0] as unknown as [{ data: Record<string, string> }];
    expect(Object.keys(data.data)).toEqual(["email"]);
  });
});

describe("POST /api/comments", () => {
  function commentEvent(created: unknown, email = "a@b.co") {
    const createCommentWithinLimit = vi.fn(async () => created);
    const ev = {
      request: new Request(`${ORIGIN}/api/comments`, {
        method: "POST",
        body: new URLSearchParams({
          article_id: "a1",
          name: "N",
          email,
          body: "hi",
        }),
      }),
      url: new URL(`${ORIGIN}/api/comments`),
      cookies: { get: () => undefined, set: vi.fn() },
      locals: {
        user: null,
        content: {
          getArticle: async () => ({
            id: "a1",
            slug: "s",
            status: "published",
            commentsMode: "on",
          }),
          getSettings: async () => ({ commentsEnabled: true }),
          createCommentWithinLimit,
        },
      },
      platform: { env: { BETTER_AUTH_SECRET: "s" } },
      getClientAddress: () => "1.2.3.4",
    } as unknown as Parameters<typeof commentsPOST>[0];
    return { ev, createCommentWithinLimit };
  }

  it("uses the atomic limited insert and answers 429 when refused", async () => {
    const ok = commentEvent({ id: "c1" });
    expect(((await commentsPOST(ok.ev)) as Response).status).toBe(201);
    expect(ok.createCommentWithinLimit).toHaveBeenCalledTimes(1);
    expect(status(await call(() => commentsPOST(commentEvent(null).ev)))).toBe(
      429,
    );
  });

  it("rejects an email with a bidi override", async () => {
    const { ev, createCommentWithinLimit } = commentEvent(
      { id: "c1" },
      "moc.elpmaxe@‮ab",
    );
    expect(status(await call(() => commentsPOST(ev)))).toBe(400);
    expect(createCommentWithinLimit).not.toHaveBeenCalled();
  });
});

describe("POST /api/analytics/track", () => {
  function event(
    body: string,
    headers: Record<string, string>,
    env: Record<string, unknown> = { DB: {} },
    cookie?: string,
  ) {
    const set = vi.fn();
    const url = new URL(`${ORIGIN}/api/analytics/track`);
    return {
      ev: {
        request: new Request(url, { method: "POST", body, headers }),
        url,
        cookies: {
          get: (n: string) => (n === "khaopad_shop_cart" ? cookie : undefined),
          set,
        },
        locals: { user: null },
        platform: { env },
        getClientAddress: () => "1.2.3.4",
      } as unknown as Parameters<typeof trackPOST>[0],
      set,
    };
  }
  const same = { "sec-fetch-site": "same-origin" };
  const good = JSON.stringify({
    name: "cta_click",
    properties: { ctaId: "join", junk: "x" },
  });

  it("records a same-origin beacon with catalog keys only and sets no cookie", async () => {
    trackDynamic.mockClear();
    const { ev, set } = event(good, same);
    const res = await trackPOST(ev);
    expect(res.status).toBe(200);
    expect(set).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
    const [, name, props, ctx] = trackDynamic.mock.calls[0] as unknown as [
      unknown,
      string,
      Record<string, unknown>,
      { sessionId: string },
    ];
    expect(name).toBe("cta_click");
    expect(props).toEqual({ ctaId: "join" });
    expect(ctx.sessionId).toBe("anonymous");
  });

  it("reuses an existing cart cookie as the session id", async () => {
    trackDynamic.mockClear();
    await trackPOST(event(good, same, { DB: {} }, "existing-cart-id-123").ev);
    const ctx = (trackDynamic.mock.calls[0] as unknown[])[3] as {
      sessionId: string;
    };
    expect(ctx.sessionId).toBe("existing-cart-id-123");
  });

  it("refuses cross-origin, header-less, oversized and server-only beacons", async () => {
    trackDynamic.mockClear();
    expect(
      (await trackPOST(event(good, { "sec-fetch-site": "cross-site" }).ev))
        .status,
    ).toBe(403);
    expect(
      (await trackPOST(event(good, { origin: "https://evil.example" }).ev))
        .status,
    ).toBe(403);
    expect((await trackPOST(event(good, {}).ev)).status).toBe(403);
    const big = JSON.stringify({
      name: "search",
      properties: { query: "x".repeat(5000) },
    });
    expect((await trackPOST(event(big, same).ev)).status).toBe(413);
    for (const name of [
      "purchase",
      "refund",
      "subscribe",
      "form_submit",
      "comment_submit",
      "__proto__",
      "nope",
    ]) {
      const res = await trackPOST(event(JSON.stringify({ name }), same).ev);
      expect(res.status, name).toBe(400);
    }
    expect(trackDynamic).not.toHaveBeenCalled();
  });

  it("applies the per-IP limit through the optional binding", async () => {
    trackDynamic.mockClear();
    const keys: string[] = [];
    let n = 0;
    const ANALYTICS_RATE_LIMITER = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: ++n <= 2 };
      },
    };
    const env = { DB: {}, ANALYTICS_RATE_LIMITER, BETTER_AUTH_SECRET: "s" };
    const codes = [];
    for (let i = 0; i < 4; i++) {
      codes.push((await trackPOST(event(good, same, env).ev)).status);
    }
    expect(codes).toEqual([200, 200, 429, 429]);
    expect(trackDynamic).toHaveBeenCalledTimes(2);
    expect(keys[0]).toMatch(/^analytics\|[0-9a-f]{16}$/);
    expect(keys.join()).not.toContain("1.2.3.4");
  });
});
