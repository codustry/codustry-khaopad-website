/**
 * MCP over streamable HTTP, stateless JSON mode.
 *
 * Each POST carries one JSON-RPC message (or, for 2025-03-26 clients, a
 * batch). Requests get a JSON response; notifications get 202. There is
 * no session id and no server-initiated stream, so the endpoint needs no
 * Durable Object and every request is independently authorized.
 */
import { logAudit } from "$lib/server/audit";
import {
  TOOLS,
  toolAllowed,
  ToolInputError,
  type McpTool,
  type ToolContext,
} from "./tools";

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
export const SERVER_INFO = {
  name: "khaopad",
  title: "Khao Pad",
  version: "1.0.0",
};

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | {
      jsonrpc: "2.0";
      id: string | number | null;
      error: { code: number; message: string; data?: unknown };
    };

export const RPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

function ok(id: JsonRpcRequest["id"], result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, result };
}
function fail(
  id: JsonRpcRequest["id"],
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function negotiateVersion(requested: unknown): string {
  return typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
}

const INSTRUCTIONS =
  "Khao Pad is a Thai-first CMS and web shop. Call site_info first. Money is integer satang " +
  "(฿1 = 100 satang). Content has English (en) and Thai (th) versions. Tools that publish, change " +
  "stock or prices, or email customers are two-step: the first call changes nothing and returns a " +
  "preview with a confirm token. Show the preview to the user, and only call again with that token " +
  "after they clearly agree. Refunds are not available here; send the user to the admin.";

// ─── Resources & prompts ─────────────────────────────────────

const RESOURCES = [
  {
    uri: "khaopad://site",
    name: "site",
    title: "Site info",
    description: "Site name, languages, enabled plugins and your access.",
    mimeType: "application/json",
  },
];

const PROMPTS = [
  {
    name: "weekly_sales_report",
    title: "Weekly sales report",
    description:
      "Summarise the last 7 days of sales with top products and anything unusual.",
    arguments: [
      {
        name: "language",
        description: "th or en (default th)",
        required: false,
      },
    ],
  },
  {
    name: "draft_bilingual_article",
    title: "Draft a bilingual article",
    description: "Draft a blog post in Thai and English as a draft for review.",
    arguments: [
      {
        name: "topic",
        description: "What the article is about",
        required: true,
      },
    ],
  },
  {
    name: "restock_check",
    title: "Restock check",
    description:
      "Find active products that are out of stock or low, and suggest what to reorder.",
    arguments: [],
  },
];

function promptMessages(
  name: string,
  args: Record<string, string>,
): string | null {
  switch (name) {
    case "weekly_sales_report": {
      const lang = args.language === "en" ? "English" : "Thai";
      return `Use sales_summary for the last 7 days and the 7 days before it, then write a short report in ${lang}: paid orders, gross sales, average order, top products, and changes versus the previous week. Amounts are satang; show baht.`;
    }
    case "draft_bilingual_article":
      return `Write a blog article about: ${args.topic ?? "(topic)"}. Produce an English version (title, excerpt, markdown body) and a natural Thai version (not a word-for-word translation). Check list_categories_and_tags for a fitting category. Save it with create_article_draft as a DRAFT only, then show me the result and the admin link.`;
    case "restock_check":
      return "Use list_products (status active) and get_product for each, find variants with available stock of 3 or fewer, and give me a reorder list grouped by product with current stock.";
    default:
      return null;
  }
}

// ─── Dispatcher ──────────────────────────────────────────────

/** Audit metadata keeps the shape of the call, not bodies of text. */
function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "confirm") continue;
    if (typeof v === "string")
      out[k] = v.length > 120 ? `${v.slice(0, 120)}…` : v;
    else if (typeof v === "number" || typeof v === "boolean" || v === null)
      out[k] = v;
    else out[k] = Array.isArray(v) ? `[${v.length} items]` : "{…}";
  }
  return out;
}

async function visibleTools(ctx: ToolContext): Promise<McpTool[]> {
  const shopOn = await ctx.shopEnabled();
  return TOOLS.filter(
    (t) => toolAllowed(ctx.principal, t) && (!t.needsShop || shopOn),
  );
}

function toolListing(t: McpTool) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, ...t.annotations },
  };
}

export async function handleMessage(
  msg: unknown,
  ctx: ToolContext,
  opts: { protocolVersion?: string } = {},
): Promise<JsonRpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return fail(null, RPC.INVALID_REQUEST, "invalid JSON-RPC message");
  }
  const m = msg as Partial<JsonRpcRequest> & {
    result?: unknown;
    error?: unknown;
  };
  // Responses from the client (we never send requests) are ignored.
  if (m.method === undefined && ("result" in m || "error" in m)) return null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") {
    return fail(m.id, RPC.INVALID_REQUEST, "invalid JSON-RPC message");
  }
  const isNotification = m.id === undefined;
  const params = (
    m.params && typeof m.params === "object" ? m.params : {}
  ) as Record<string, unknown>;

  if (isNotification) return null; // notifications/initialized, cancelled, …

  switch (m.method) {
    case "initialize":
      return ok(m.id, {
        protocolVersion: negotiateVersion(
          params.protocolVersion ?? opts.protocolVersion,
        ),
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false, subscribe: false },
          prompts: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return ok(m.id, {});
    case "tools/list":
      return ok(m.id, { tools: (await visibleTools(ctx)).map(toolListing) });
    case "tools/call": {
      const name = params.name;
      const args = (
        params.arguments && typeof params.arguments === "object"
          ? params.arguments
          : {}
      ) as Record<string, unknown>;
      const tool = (await visibleTools(ctx)).find((t) => t.name === name);
      if (!tool) {
        // Same answer for "does not exist" and "not allowed": no probing.
        return fail(m.id, RPC.INVALID_PARAMS, `Unknown tool: ${String(name)}`);
      }
      try {
        const res = await tool.run(ctx, args);
        // Audit every change that actually happened (previews change
        // nothing). Actor = the human the credential acts as; the
        // client rides along as `mcp:<client>`.
        if (
          !tool.annotations.readOnlyHint &&
          !res.isError &&
          res.structured?.preview !== true
        ) {
          await logAudit(
            ctx.d1,
            ctx.principal.user?.id ?? null,
            `mcp.${tool.name}`,
            String(res.structured?.id ?? tool.name),
            {
              actor: `mcp:${ctx.principal.clientName}`,
              via: ctx.principal.via,
              credential: ctx.principal.credentialId,
              args: redactArgs(args),
            },
          );
        }
        return ok(m.id, {
          content: [{ type: "text", text: res.text }],
          ...(res.structured ? { structuredContent: res.structured } : {}),
          isError: res.isError ?? false,
        });
      } catch (err) {
        if (err instanceof ToolInputError) {
          // Tool-level errors go back to the model so it can correct itself.
          return ok(m.id, {
            content: [{ type: "text", text: `Error: ${err.message}` }],
            isError: true,
          });
        }
        console.error(`[mcp] tool ${tool.name} failed`, err);
        return ok(m.id, {
          content: [
            { type: "text", text: "Error: the tool failed. Try again later." },
          ],
          isError: true,
        });
      }
    }
    case "resources/list":
      return ok(m.id, { resources: RESOURCES });
    case "resources/templates/list":
      return ok(m.id, { resourceTemplates: [] });
    case "resources/read": {
      if (params.uri !== "khaopad://site")
        return fail(m.id, -32002, "Resource not found");
      const site = TOOLS.find((t) => t.name === "site_info")!;
      const res = await site.run(ctx, {});
      return ok(m.id, {
        contents: [
          {
            uri: "khaopad://site",
            mimeType: "application/json",
            text: JSON.stringify(res.structured),
          },
        ],
      });
    }
    case "prompts/list":
      return ok(m.id, { prompts: PROMPTS });
    case "prompts/get": {
      const name = String(params.name ?? "");
      const pargs = (
        params.arguments && typeof params.arguments === "object"
          ? params.arguments
          : {}
      ) as Record<string, string>;
      const text = promptMessages(name, pargs);
      if (!text)
        return fail(m.id, RPC.INVALID_PARAMS, `Unknown prompt: ${name}`);
      const p = PROMPTS.find((x) => x.name === name)!;
      return ok(m.id, {
        description: p.description,
        messages: [{ role: "user", content: { type: "text", text } }],
      });
    }
    case "logging/setLevel":
      return ok(m.id, {});
    default:
      return fail(m.id, RPC.METHOD_NOT_FOUND, `Method not found: ${m.method}`);
  }
}

/** Handle a POST body (single message or batch). Returns null when nothing needs a body (202). */
export async function handleBody(
  body: unknown,
  ctx: ToolContext,
  opts: { protocolVersion?: string } = {},
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > 20)
      return fail(null, RPC.INVALID_REQUEST, "batch must have 1-20 messages");
    const out: JsonRpcResponse[] = [];
    for (const m of body) {
      const r = await handleMessage(m, ctx, opts);
      if (r) out.push(r);
    }
    return out.length ? out : null;
  }
  return handleMessage(body, ctx, opts);
}

export { RESOURCES, PROMPTS };
