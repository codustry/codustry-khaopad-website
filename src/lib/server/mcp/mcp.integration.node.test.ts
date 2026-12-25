/**
 * MCP server + OAuth: real SQLite with every migration, the real
 * content provider, and the /mcp, /oauth/token, /oauth/register and
 * metadata route handlers called directly.
 */
import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { OAuthStore, ACCESS_TTL_SECONDS } from "./oauth";
import { resolvePrincipal } from "./principal";
import { handleMessage } from "./protocol";
import type { ToolContext } from "./tools";
import { POST as mcpPOST, GET as mcpGET } from "../../../routes/mcp/+server";
import { POST as tokenPOST } from "../../../routes/oauth/token/+server";
import { POST as registerPOST } from "../../../routes/oauth/register/+server";
import { GET as authorizeGET } from "../../../routes/oauth/authorize/+server";
import { GET as prmGET } from "../../../routes/.well-known/oauth-protected-resource/[...path]/+server";
import { GET as asmGET } from "../../../routes/.well-known/oauth-authorization-server/[...path]/+server";

vi.mock("$lib/server/audit", () => ({ logAudit: vi.fn(async () => {}) }));

const ORIGIN = "https://shop.example";
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

// Response bodies in these tests are asserted field-by-field.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const read = (r: Response): Promise<Json> => r.json();

let sqlite: Database.Database;
let d1: D1Database;
let content: D1ContentProvider;

function b64url(buf: Buffer) {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
const VERIFIER = "v".repeat(20) + "erifier-0123456789-abcdefghijk"; // 50 chars
const CHALLENGE = b64url(createHash("sha256").update(VERIFIER).digest());

function addUser(id: string, role: string) {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
    )
    .run(id, `User ${id}`, `${id}@example.com`, role, now, now);
}

function enableShop() {
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value) VALUES ('enabledPlugins', ?)",
    )
    .run(JSON.stringify(["shop"]));
}

async function connect(
  userId: string,
  scope = "mcp:read",
  store = new OAuthStore(d1),
) {
  const client = await store.registerClient({
    client_name: "Claude",
    redirect_uris: [REDIRECT],
  });
  const code = await store.createCode({
    clientId: client.client_id,
    userId,
    redirectUri: REDIRECT,
    scopes: scope.split(" ") as never,
    codeChallenge: CHALLENGE,
    resource: RESOURCE,
  });
  return { store, client, code };
}

function event(request: Request, url = new URL(request.url)) {
  return {
    request,
    url,
    params: {},
    platform: { env: { DB: d1 } },
    locals: { content, platformReady: true },
    getClientAddress: () => "203.0.113.9",
  } as never;
}

function rpc(
  token: string | null,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(RESOURCE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function form(params: Record<string, string>) {
  return new Request(`${ORIGIN}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  content = new D1ContentProvider(d1);
  addUser("u-admin", "admin");
  addUser("u-author", "author");
  addUser("u-customer", "customer");
});

// ─── Metadata ────────────────────────────────────────────────

describe("discovery metadata", () => {
  it("serves RFC 9728 and RFC 8414 documents at the plain and /mcp-suffixed paths", async () => {
    for (const path of [undefined, "mcp"]) {
      const prm = await read(
        await prmGET({
          url: new URL(`${ORIGIN}/.well-known/oauth-protected-resource`),
          params: { path },
        } as never),
      );
      expect(prm.resource).toBe(RESOURCE);
      expect(prm.authorization_servers).toEqual([ORIGIN]);
      const asm = await read(
        await asmGET({
          url: new URL(`${ORIGIN}/.well-known/oauth-authorization-server`),
          params: { path },
        } as never),
      );
      expect(asm.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
      expect(asm.code_challenge_methods_supported).toEqual(["S256"]);
    }
  });

  it("401s without a token and points at the resource metadata", async () => {
    const res = await mcpPOST(
      event(
        rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      ),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("GET /mcp is 405 (stateless server, no SSE stream)", async () => {
    const res = await mcpGET(event(new Request(RESOURCE)));
    expect(res.status).toBe(405);
  });
});

// ─── OAuth ───────────────────────────────────────────────────

describe("OAuth: register → authorize → token → refresh", () => {
  it("registers a public client and refuses bad redirect URIs", async () => {
    const ok = await registerPOST(
      event(
        new Request(`${ORIGIN}/oauth/register`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "ChatGPT",
            redirect_uris: [
              "https://chatgpt.com/connector_platform_oauth_redirect",
            ],
          }),
        }),
      ),
    );
    expect(ok.status).toBe(201);
    const body = await read(ok);
    expect(body.client_id).toMatch(/^kp_client_/);
    expect(body.client_secret).toBeUndefined();

    for (const bad of [
      "http://evil.example/cb",
      "javascript:alert(1)",
      "https://x.example/cb#frag",
    ]) {
      const res = await registerPOST(
        event(
          new Request(`${ORIGIN}/oauth/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ redirect_uris: [bad] }),
          }),
        ),
      );
      expect(res.status).toBe(400);
    }
  });

  it("authorize never redirects to an unregistered URI (no open redirect)", async () => {
    const store = new OAuthStore(d1);
    const client = await store.registerClient({ redirect_uris: [REDIRECT] });
    const u = new URL(`${ORIGIN}/oauth/authorize`);
    u.search = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: "https://evil.example/steal",
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
    }).toString();
    const res = await authorizeGET({
      url: u,
      platform: { env: { DB: d1 } },
    } as never);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();

    u.searchParams.set("redirect_uri", REDIRECT);
    const good = await authorizeGET({
      url: u,
      platform: { env: { DB: d1 } },
    } as never);
    expect(good.status).toBe(302);
    expect(good.headers.get("location")).toMatch(
      /^\/admin\/oauth\/authorize\?/,
    );

    u.searchParams.delete("code_challenge");
    const noPkce = await authorizeGET({
      url: u,
      platform: { env: { DB: d1 } },
    } as never);
    expect(
      new URL(noPkce.headers.get("location")!).searchParams.get("error"),
    ).toBe("invalid_request");
  });

  it("full flow: code (PKCE) → token → /mcp → refresh rotates → reusing the old refresh token kills the connection", async () => {
    const { client, code } = await connect("u-admin");
    const tokRes = await tokenPOST(
      event(
        form({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          code_verifier: VERIFIER,
          resource: RESOURCE,
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect(tokRes.status).toBe(200);
    const tok = await read(tokRes);
    expect(tok.access_token).toMatch(/^kp_oat_/);
    expect(tok.expires_in).toBe(ACCESS_TTL_SECONDS);

    const init = await mcpPOST(
      event(
        rpc(tok.access_token, {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        }),
      ),
    );
    expect(init.status).toBe(200);
    const initBody = await read(init);
    expect(initBody.result.protocolVersion).toBe("2025-06-18");
    expect(initBody.result.serverInfo.name).toBe("khaopad");

    // Code is single-use.
    const again = await tokenPOST(
      event(
        form({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          code_verifier: VERIFIER,
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(again)).error).toBe("invalid_grant");

    const r1 = await read(
      await tokenPOST(
        event(
          form({
            grant_type: "refresh_token",
            refresh_token: tok.refresh_token,
            client_id: client.client_id,
          }),
          new URL(`${ORIGIN}/oauth/token`),
        ),
      ),
    );
    expect(r1.access_token).toMatch(/^kp_oat_/);
    expect(r1.refresh_token).not.toBe(tok.refresh_token);

    // Old access token no longer works after rotation.
    expect(
      (
        await mcpPOST(
          event(
            rpc(tok.access_token, { jsonrpc: "2.0", id: 2, method: "ping" }),
          ),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await mcpPOST(
          event(
            rpc(r1.access_token, { jsonrpc: "2.0", id: 2, method: "ping" }),
          ),
        )
      ).status,
    ).toBe(200);

    // Replaying the spent refresh token revokes the grant entirely.
    const replay = await tokenPOST(
      event(
        form({
          grant_type: "refresh_token",
          refresh_token: tok.refresh_token,
          client_id: client.client_id,
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(replay)).error).toBe("invalid_grant");
    expect(
      (
        await mcpPOST(
          event(
            rpc(r1.access_token, { jsonrpc: "2.0", id: 3, method: "ping" }),
          ),
        )
      ).status,
    ).toBe(401);
    const r2 = await tokenPOST(
      event(
        form({
          grant_type: "refresh_token",
          refresh_token: r1.refresh_token,
          client_id: client.client_id,
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(r2)).error).toBe("invalid_grant");
  });

  it("refuses a wrong PKCE verifier, wrong redirect URI, another client, and an expired code", async () => {
    const { store, client, code } = await connect("u-admin");
    const base = {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: client.client_id,
    };
    const bad = await tokenPOST(
      event(
        form({ ...base, code_verifier: "x".repeat(43) }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(bad)).error).toBe("invalid_grant");

    const c2 = await connect("u-admin", "mcp:read", store);
    const wrongRedirect = await tokenPOST(
      event(
        form({
          grant_type: "authorization_code",
          code: c2.code,
          redirect_uri: "https://claude.ai/other",
          client_id: c2.client.client_id,
          code_verifier: VERIFIER,
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(wrongRedirect)).error).toBe("invalid_grant");

    const c3 = await connect("u-admin", "mcp:read", store);
    const other = await store.registerClient({ redirect_uris: [REDIRECT] });
    const wrongClient = await tokenPOST(
      event(
        form({
          grant_type: "authorization_code",
          code: c3.code,
          redirect_uri: REDIRECT,
          client_id: other.client_id,
          code_verifier: VERIFIER,
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(wrongClient)).error).toBe("invalid_grant");

    let now = Date.now();
    const timed = new OAuthStore(d1, () => now);
    const c4 = await connect("u-admin", "mcp:read", timed);
    now += 11 * 60 * 1000;
    await expect(
      timed.exchangeCode({
        client: (await timed.getClient(c4.client.client_id))!,
        code: c4.code,
        redirectUri: REDIRECT,
        codeVerifier: VERIFIER,
        resource: RESOURCE,
      }),
    ).rejects.toThrow(/expired/);
  });

  it("refuses a token request for another resource and an unknown client", async () => {
    const { client, code } = await connect("u-admin");
    const res = await tokenPOST(
      event(
        form({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          code_verifier: VERIFIER,
          resource: "https://other.example/mcp",
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect((await read(res)).error).toBe("invalid_target");
    const unknown = await tokenPOST(
      event(
        form({
          grant_type: "refresh_token",
          refresh_token: "x",
          client_id: "nope",
        }),
        new URL(`${ORIGIN}/oauth/token`),
      ),
    );
    expect(unknown.status).toBe(401);
  });

  it("confidential clients must present their secret", async () => {
    const store = new OAuthStore(d1);
    const c = await store.registerClient({
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(c.client_secret).toMatch(/^kp_cs_/);
    await expect(store.authenticateClient(c.client_id, null)).rejects.toThrow(
      /required/,
    );
    await expect(
      store.authenticateClient(c.client_id, "wrong"),
    ).rejects.toThrow(/failed/);
    await expect(
      store.authenticateClient(c.client_id, c.client_secret!),
    ).resolves.toBeTruthy();
  });
});

// ─── Who the token acts as ───────────────────────────────────

describe("access follows the user and the credential", () => {
  async function tokenFor(userId: string, scope = "mcp:read") {
    const { store, client, code } = await connect(userId, scope);
    return store.exchangeCode({
      client: (await store.getClient(client.client_id))!,
      code,
      redirectUri: REDIRECT,
      codeVerifier: VERIFIER,
      resource: RESOURCE,
    });
  }

  it("a forged, expired or other-resource token is refused", async () => {
    const tok = await tokenFor("u-admin");
    const req = (t: string) =>
      new Request(RESOURCE, { headers: { authorization: `Bearer ${t}` } });
    expect(
      (
        await resolvePrincipal({
          request: req("kp_oat_forged"),
          d1,
          content,
          resource: RESOURCE,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await resolvePrincipal({
          request: req(tok.access_token),
          d1,
          content,
          resource: "https://other.example/mcp",
        })
      ).ok,
    ).toBe(false);
    const later = new OAuthStore(
      d1,
      () => Date.now() + (ACCESS_TTL_SECONDS + 5) * 1000,
    );
    expect(
      (
        await resolvePrincipal({
          request: req(tok.access_token),
          d1,
          content,
          resource: RESOURCE,
          store: later,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await resolvePrincipal({
          request: req(tok.access_token),
          d1,
          content,
          resource: RESOURCE,
        })
      ).ok,
    ).toBe(true);
  });

  it("deleting or demoting the user takes effect on the next call", async () => {
    const tok = await tokenFor("u-author");
    const req = new Request(RESOURCE, {
      headers: { authorization: `Bearer ${tok.access_token}` },
    });
    expect(
      (
        await resolvePrincipal({
          request: req,
          d1,
          content,
          resource: RESOURCE,
        })
      ).ok,
    ).toBe(true);
    sqlite
      .prepare("UPDATE users SET role = 'customer' WHERE id = 'u-author'")
      .run();
    expect(
      (
        await resolvePrincipal({
          request: req,
          d1,
          content,
          resource: RESOURCE,
        })
      ).ok,
    ).toBe(false);
  });

  it("a revoked connection stops working", async () => {
    const tok = await tokenFor("u-admin");
    const store = new OAuthStore(d1);
    const [grant] = await store.listGrants();
    expect(grant.clientName).toBe("Claude");
    expect(await store.revokeGrant(grant.id, "u-author")).toBe(false); // not theirs
    expect(await store.revokeGrant(grant.id)).toBe(true);
    const res = await mcpPOST(
      event(rpc(tok.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })),
    );
    expect(res.status).toBe(401);
  });

  it("an API key acts as its creator; a creator-less key only reaches public tools", async () => {
    const { rawKey: adminKey } = await content.createApiKey({
      label: "cli",
      scopes: ["*:read", "orders:read" as never],
      createdBy: "u-admin",
    });
    const { rawKey: anonKey } = await content.createApiKey({
      label: "anon",
      scopes: ["*:read"],
    });
    enableShop();
    const list = async (k: string) =>
      (
        (
          await read(
            await mcpPOST(
              event(rpc(k, { jsonrpc: "2.0", id: 1, method: "tools/list" })),
            ),
          )
        ).result.tools as Array<{ name: string }>
      ).map((t) => t.name);
    const adminTools = await list(adminKey);
    expect(adminTools).toEqual(
      expect.arrayContaining([
        "site_info",
        "list_articles",
        "list_orders",
        "sales_summary",
      ]),
    );
    expect(adminTools).not.toContain("get_inventory"); // no inventory:read scope
    const anonTools = await list(anonKey);
    expect(anonTools.sort()).toEqual(["fetch", "search", "site_info"]);

    // Creator demoted out of staff → key is dead.
    sqlite
      .prepare("UPDATE users SET role = 'customer' WHERE id = 'u-admin'")
      .run();
    expect(
      (
        await mcpPOST(
          event(rpc(adminKey, { jsonrpc: "2.0", id: 1, method: "ping" })),
        )
      ).status,
    ).toBe(401);
  });
});

// ─── Protocol and tools ──────────────────────────────────────

describe("protocol and tools", () => {
  async function ctxFor(
    userId: string,
    scopes: string[] = ["mcp:read"],
  ): Promise<ToolContext> {
    const row = sqlite
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(userId) as { id: string; name: string; email: string; role: string };
    return {
      principal: {
        via: "oauth",
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          emailVerified: true,
          image: null,
          role: row.role as never,
          createdAt: "",
          updatedAt: "",
        },
        oauthScopes: scopes as never,
        keyScopes: null,
        clientName: "Test",
        credentialId: "g1",
      },
      content,
      d1,
      origin: ORIGIN,
      shopEnabled: async () =>
        (await content.getSettings()).enabledPlugins?.includes("shop") ?? false,
    };
  }

  it("negotiates the protocol version and falls back to the latest", async () => {
    const ctx = await ctxFor("u-admin");
    const a = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      },
      ctx,
    )) as { result: { protocolVersion: string } };
    expect(a.result.protocolVersion).toBe("2025-03-26");
    const b = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "1999-01-01" },
      },
      ctx,
    )) as { result: { protocolVersion: string } };
    expect(b.result.protocolVersion).toBe("2025-11-25");
    expect(
      await handleMessage(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        ctx,
      ),
    ).toBeNull();
    const nf = (await handleMessage(
      { jsonrpc: "2.0", id: 9, method: "nope" },
      ctx,
    )) as { error: { code: number } };
    expect(nf.error.code).toBe(-32601);
  });

  it("tools follow the role: authors see content tools, admins also see shop tools (when the shop is on)", async () => {
    const names = async (c: ToolContext) =>
      (
        (await handleMessage(
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          c,
        )) as {
          result: {
            tools: Array<{
              name: string;
              annotations: { readOnlyHint: boolean };
            }>;
          };
        }
      ).result.tools;
    const authorTools = (await names(await ctxFor("u-author"))).map(
      (t) => t.name,
    );
    expect(authorTools).toContain("list_articles");
    expect(authorTools).not.toContain("list_orders");
    let adminTools = (await names(await ctxFor("u-admin"))).map((t) => t.name);
    expect(adminTools).not.toContain("list_orders"); // shop disabled
    enableShop();
    const listed = await names(await ctxFor("u-admin"));
    adminTools = listed.map((t) => t.name);
    expect(adminTools).toEqual(
      expect.arrayContaining([
        "list_orders",
        "get_order",
        "sales_summary",
        "get_inventory",
        "list_products",
      ]),
    );
    expect(listed.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
  });

  it("calling a tool you cannot see answers exactly like an unknown tool", async () => {
    const ctx = await ctxFor("u-author");
    const hidden = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_orders", arguments: {} },
      },
      ctx,
    )) as { error: { message: string } };
    const unknown = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "does_not_exist", arguments: {} },
      },
      ctx,
    )) as { error: { message: string } };
    expect(hidden.error.message.replace("list_orders", "X")).toBe(
      unknown.error.message.replace("does_not_exist", "X"),
    );
  });

  it("bad input comes back as a tool error the model can read", async () => {
    const ctx = await ctxFor("u-admin");
    const r = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_articles", arguments: { limit: 500 } },
      },
      ctx,
    )) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toMatch(/limit/);
  });

  it("site_info, list_articles and get_article return structured content; authors cannot read others' drafts", async () => {
    const draft = await content.createArticle({
      authorId: "u-admin",
      status: "draft",
      localizations: {
        en: { title: "Secret launch", excerpt: "x", body: "Body" },
      },
    });
    const pub = await content.createArticle({
      authorId: "u-admin",
      status: "published",
      publishedAt: new Date().toISOString(),
      localizations: {
        en: { title: "Hello world", excerpt: "x", body: "Hi" },
        th: { title: "สวัสดี", excerpt: "x", body: "สวัสดีครับ" },
      },
    });
    const admin = await ctxFor("u-admin");
    const site = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "site_info", arguments: {} },
      },
      admin,
    )) as { result: { structuredContent: { url: string } } };
    expect(site.result.structuredContent.url).toBe(ORIGIN);
    const list = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_articles", arguments: {} },
      },
      admin,
    )) as { result: { structuredContent: { items: Array<{ id: string }> } } };
    expect(list.result.structuredContent.items.map((i) => i.id).sort()).toEqual(
      [draft.id, pub.id].sort(),
    );

    const author = await ctxFor("u-author");
    const authorList = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_articles", arguments: {} },
      },
      author,
    )) as { result: { structuredContent: { items: Array<{ id: string }> } } };
    expect(authorList.result.structuredContent.items.map((i) => i.id)).toEqual([
      pub.id,
    ]);
    const peek = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_article", arguments: { id: draft.id } },
      },
      author,
    )) as { result: { isError: boolean } };
    expect(peek.result.isError).toBe(true);
    const th = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_article", arguments: { id: pub.id } },
      },
      author,
    )) as {
      result: {
        structuredContent: { localizations: Record<string, { title: string }> };
      };
    };
    expect(th.result.structuredContent.localizations.th.title).toBe("สวัสดี");
  });

  it("sales_summary and list_orders work on an empty shop; list pagination is capped", async () => {
    enableShop();
    const admin = await ctxFor("u-admin");
    const s = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "sales_summary",
          arguments: { from: "2026-01-01", to: "2026-01-31" },
        },
      },
      admin,
    )) as {
      result: {
        isError: boolean;
        structuredContent: { paid_orders: number; gross_satang: number };
      };
    };
    expect(s.result.isError).toBe(false);
    expect(s.result.structuredContent).toMatchObject({
      paid_orders: 0,
      gross_satang: 0,
    });
    const bad = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "sales_summary",
          arguments: { from: "2026-02-01", to: "2026-01-01" },
        },
      },
      admin,
    )) as { result: { isError: boolean } };
    expect(bad.result.isError).toBe(true);
    const orders = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_orders", arguments: { limit: 5 } },
      },
      admin,
    )) as {
      result: {
        structuredContent: { items: unknown[]; next_cursor: string | null };
      };
    };
    expect(orders.result.structuredContent).toEqual({
      items: [],
      next_cursor: null,
    });
  });

  it("resources and prompts are listed and readable", async () => {
    const ctx = await ctxFor("u-admin");
    const res = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: "khaopad://site" },
      },
      ctx,
    )) as { result: { contents: Array<{ text: string }> } };
    expect(JSON.parse(res.result.contents[0].text).url).toBe(ORIGIN);
    const p = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "prompts/get",
        params: { name: "weekly_sales_report", arguments: { language: "en" } },
      },
      ctx,
    )) as { result: { messages: Array<{ content: { text: string } }> } };
    expect(p.result.messages[0].content.text).toMatch(/sales_summary/);
  });

  it("rate-limits tool calls per credential", async () => {
    const { rawKey } = await content.createApiKey({
      label: "loop",
      scopes: ["*:read"],
      createdBy: "u-admin",
    });
    let last = 200;
    for (let i = 0; i < 61; i++) {
      last = (
        await mcpPOST(
          event(
            rpc(rawKey, {
              jsonrpc: "2.0",
              id: i,
              method: "tools/call",
              params: { name: "site_info", arguments: {} },
            }),
          ),
        )
      ).status;
    }
    expect(last).toBe(429);
  });
});

// ─── Consent screen ──────────────────────────────────────────

describe("admin consent screen", () => {
  async function consentUrl(scope = "mcp:read mcp:write") {
    const store = new OAuthStore(d1);
    const client = await store.registerClient({
      client_name: "Claude",
      redirect_uris: [REDIRECT],
    });
    const u = new URL(`${ORIGIN}/admin/oauth/authorize`);
    u.search = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      state: "st-1",
      scope,
    }).toString();
    return { u, client };
  }
  const user = (id: string, role: string) => ({
    id,
    name: id,
    email: `${id}@x`,
    emailVerified: true,
    image: null,
    role,
    createdAt: "",
    updatedAt: "",
  });

  it("approve redirects back with a code that exchanges for tokens; deny returns access_denied", async () => {
    const { actions, load } =
      await import("../../../routes/(admin)/admin/oauth/authorize/+page.server");
    const { u, client } = await consentUrl();
    const ev = {
      url: u,
      platform: { env: { DB: d1 } },
      locals: { user: user("u-admin", "admin") },
    } as never;
    const data = (await load(ev)) as {
      clientName: string;
      scopes: string[];
      query: string;
    };
    expect(data.clientName).toBe("Claude");
    expect(data.scopes).toEqual(["mcp:read", "mcp:write"]);
    expect(data.query).toContain("client_id=");

    const approved = (await actions.approve(ev)) as { redirectTo: string };
    const back = new URL(approved.redirectTo);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st-1");
    const store = new OAuthStore(d1);
    const tokens = await store.exchangeCode({
      client: (await store.getClient(client.client_id))!,
      code: back.searchParams.get("code")!,
      redirectUri: REDIRECT,
      codeVerifier: VERIFIER,
      resource: RESOURCE,
    });
    expect(tokens.scope).toBe("mcp:read mcp:write");

    const denied = (await actions.deny(ev)) as { redirectTo: string };
    expect(new URL(denied.redirectTo).searchParams.get("error")).toBe(
      "access_denied",
    );
  });

  it("customers cannot approve", async () => {
    const { load } =
      await import("../../../routes/(admin)/admin/oauth/authorize/+page.server");
    const { u } = await consentUrl();
    await expect(
      load({
        url: u,
        platform: { env: { DB: d1 } },
        locals: { user: user("u-customer", "customer") },
      } as never),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("only same-site admin paths survive as ?next=", async () => {
    const { safeAdminNext } = await import("$lib/admin-next");
    expect(safeAdminNext("/admin/oauth/authorize?x=1")).toBe(
      "/admin/oauth/authorize?x=1",
    );
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/admin\\..\\x",
      "/blog",
      null,
    ]) {
      expect(safeAdminNext(bad)).toBeNull();
    }
  });
});
