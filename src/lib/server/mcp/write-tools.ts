/**
 * MCP write tools.
 *
 * Safety model:
 *   - Each tool re-checks the same role the admin UI requires for the
 *     same action, against the user's role NOW.
 *   - Anything that is public-facing, touches stock or money, or emails a
 *     customer is two-step: called without `confirm`, the tool changes
 *     nothing and returns a preview plus a `confirm` token. The token is a
 *     hash of the exact change AND the current state, so it goes stale if
 *     the record changes in between (another admin edits the price, stock
 *     moves) and cannot be reused for a different change.
 *   - Drafts and internal notes are one-step: nothing a visitor or
 *     customer sees changes.
 *   - Successful writes are audit-logged by the protocol layer as
 *     `mcp.<tool>` with the acting user and client (`mcp:<client>`).
 *   - Refunds are deliberately not offered: they move real money through
 *     the payment provider and stay a human action in the admin.
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { canEditArticle } from "$lib/server/auth/permissions";
import { background } from "$lib/server/background";
import type {
  LocalizedContent,
  PageLocalizedContent,
} from "$lib/server/content/types";
import { slugify } from "$lib/utils";
import { dispatchEvent } from "$lib/server/webhooks";
import { ShopService, ShopValidationError } from "$plugins/shop/service";
import { OrderService } from "$plugins/shop/order-service";
import { shopProductVariants } from "$plugins/shop/schema";
import { CARRIERS } from "$plugins/shop/carriers";
import { sendShippedEmail } from "$plugins/shop/email";
import { notifyBackInStock } from "$plugins/shop/back-in-stock";
import { stockOwner } from "$lib/server/connectors/tonbab";
import { productSyncInfo } from "$lib/server/connectors/product-sync/engine";
import { int, oneOf, str, ToolInputError } from "./args";
import { sha256Hex } from "./crypto";
import type { McpTool, ToolContext, ToolResult } from "./tools";

const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

function obj(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}

const confirmProp = {
  type: "string",
  description:
    "Leave out on the first call to get a preview. After the user approves the preview, call again with the same arguments and confirm set to the token from the preview.",
};

const locContentProp = {
  type: "object",
  properties: {
    title: { type: "string", maxLength: 300 },
    excerpt: { type: "string", maxLength: 1000 },
    body: { type: "string", description: "Markdown", maxLength: 100000 },
    seo_title: { type: "string", maxLength: 300 },
    seo_description: { type: "string", maxLength: 500 },
  },
  additionalProperties: false,
};

function adminUrl(ctx: ToolContext, path: string) {
  return `${ctx.origin}/admin/${path}`;
}

/** Token binding a preview to the exact change and the state it was made against. */
export async function planToken(
  ctx: ToolContext,
  tool: string,
  parts: unknown,
): Promise<string> {
  return (
    await sha256Hex(JSON.stringify([tool, ctx.principal.credentialId, parts]))
  ).slice(0, 24);
}

async function twoStep(
  ctx: ToolContext,
  tool: string,
  args: Record<string, unknown>,
  state: unknown,
  preview: { text: string; structured: Record<string, unknown> },
  apply: () => Promise<ToolResult>,
): Promise<ToolResult> {
  const token = await planToken(ctx, tool, state);
  const given = str(args, "confirm", { max: 64 });
  if (!given) {
    return {
      text: `PREVIEW — nothing has changed yet.\n${preview.text}\n\nShow this to the user. If they approve, call ${tool} again with the same arguments and confirm: "${token}".`,
      structured: { ...preview.structured, preview: true, confirm: token },
    };
  }
  if (given !== token) {
    throw new ToolInputError(
      "confirm token does not match: the record changed or the arguments differ. Call again without confirm for a fresh preview.",
    );
  }
  return apply();
}

function requireUser(ctx: ToolContext) {
  const u = ctx.principal.user;
  if (!u) throw new ToolInputError("this tool needs a signed-in user");
  return u;
}

function readLoc(
  raw: unknown,
  key: string,
): Partial<LocalizedContent> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw))
    throw new ToolInputError(`"${key}" must be an object`);
  const r = raw as Record<string, unknown>;
  const out: Partial<LocalizedContent> = {};
  const s = (k: string, max: number) => str(r, k, { max });
  const title = s("title", 300);
  const excerpt = s("excerpt", 1000);
  const body = s("body", 100000);
  const seoTitle = s("seo_title", 300);
  const seoDescription = s("seo_description", 500);
  if (title !== undefined) out.title = title;
  if (excerpt !== undefined) out.excerpt = excerpt;
  if (body !== undefined) out.body = body;
  if (seoTitle !== undefined) out.seoTitle = seoTitle;
  if (seoDescription !== undefined) out.seoDescription = seoDescription;
  return out;
}

// ─── Articles ────────────────────────────────────────────────

const createArticleDraft: McpTool = {
  name: "create_article_draft",
  title: "Create article draft",
  description:
    "Create a blog article as a DRAFT (never published). English is required (the URL slug comes from the English title); Thai is optional. Returns the admin link for review.",
  inputSchema: obj(
    {
      en: { ...locContentProp, required: ["title"] },
      th: locContentProp,
      category_id: { type: "string" },
      tag_ids: { type: "array", items: { type: "string" }, maxItems: 20 },
    },
    ["en"],
  ),
  annotations: WRITE,
  minRole: "author",
  keyScope: "articles:write",
  async run(ctx, args) {
    const user = requireUser(ctx);
    const en = readLoc(args.en, "en");
    if (!en?.title) throw new ToolInputError('"en.title" is required');
    if (!slugify(en.title))
      throw new ToolInputError(
        "the English title must contain Latin letters or digits (it becomes the URL slug)",
      );
    const th = readLoc(args.th, "th");
    const tagIds = Array.isArray(args.tag_ids)
      ? args.tag_ids.filter((t): t is string => typeof t === "string")
      : undefined;
    const a = await ctx.content.createArticle({
      authorId: user.id,
      status: "draft",
      categoryId: str(args, "category_id", { max: 64 }),
      tagIds,
      localizations: {
        en: {
          title: en.title,
          excerpt: en.excerpt ?? "",
          body: en.body ?? "",
          seoTitle: en.seoTitle,
          seoDescription: en.seoDescription,
        },
        ...(th?.title
          ? {
              th: {
                title: th.title,
                excerpt: th.excerpt ?? "",
                body: th.body ?? "",
                seoTitle: th.seoTitle,
                seoDescription: th.seoDescription,
              },
            }
          : {}),
      },
    });
    const url = adminUrl(ctx, `articles/${a.id}`);
    return {
      text: `Draft created: "${en.title}" (slug ${a.slug}). Review it at ${url}`,
      structured: { id: a.id, slug: a.slug, status: a.status, admin_url: url },
    };
  },
};

const updateArticle: McpTool = {
  name: "update_article",
  title: "Update article",
  description:
    "Change an article's title, excerpt, body or SEO text in English and/or Thai. Only the fields you pass change. Does not publish; the slug never changes. Authors can edit only their own articles.",
  inputSchema: obj(
    { id: { type: "string" }, en: locContentProp, th: locContentProp },
    ["id"],
  ),
  annotations: { ...WRITE, idempotentHint: true },
  minRole: "author",
  keyScope: "articles:write",
  async run(ctx, args) {
    const user = requireUser(ctx);
    const id = str(args, "id", { required: true, max: 64 })!;
    const a = await ctx.content.getArticle(id);
    if (!a || !canEditArticle(user, a.authorId))
      throw new ToolInputError("not found");
    const localizations: Partial<Record<"en" | "th", LocalizedContent>> = {};
    for (const loc of ["en", "th"] as const) {
      const patch = readLoc(args[loc], loc);
      if (!patch || !Object.keys(patch).length) continue;
      const cur = a.localizations[loc];
      const merged = {
        title: patch.title ?? cur?.title ?? "",
        excerpt: patch.excerpt ?? cur?.excerpt ?? "",
        body: patch.body ?? cur?.body ?? "",
        seoTitle: patch.seoTitle ?? cur?.seoTitle,
        seoDescription: patch.seoDescription ?? cur?.seoDescription,
      };
      if (!merged.title)
        throw new ToolInputError(
          `"${loc}.title" is required for a new language`,
        );
      localizations[loc] = merged;
    }
    if (!Object.keys(localizations).length)
      throw new ToolInputError('pass "en" and/or "th" with fields to change');
    await ctx.content.updateArticle(id, { localizations, actorId: user.id });
    const url = adminUrl(ctx, `articles/${id}`);
    return {
      text: `Updated ${Object.keys(localizations).join(" + ")} of "${a.localizations.en?.title ?? id}" [${a.status}]. ${url}`,
      structured: {
        id,
        status: a.status,
        changed: Object.keys(localizations),
        admin_url: url,
      },
    };
  },
};

function publishTool(publish: boolean): McpTool {
  const name = publish ? "publish_article" : "unpublish_article";
  return {
    name,
    title: publish ? "Publish article" : "Unpublish article",
    description: publish
      ? "Make an article public on the website. Two steps: the first call returns a preview and a confirm token; call again with confirm after the user agrees."
      : "Take a published article off the website (back to draft). Two steps, like publish_article.",
    inputSchema: obj({ id: { type: "string" }, confirm: confirmProp }, ["id"]),
    annotations: {
      ...WRITE,
      destructiveHint: !publish,
      openWorldHint: publish,
    },
    minRole: "editor",
    keyScope: "articles:write",
    async run(ctx, args) {
      const user = requireUser(ctx);
      const id = str(args, "id", { required: true, max: 64 })!;
      const a = await ctx.content.getArticle(id);
      if (!a) throw new ToolInputError("not found");
      const target = publish ? "published" : "draft";
      if (a.status === target)
        return {
          text: `Already ${target}.`,
          structured: { id, status: a.status },
        };
      if (publish && !a.localizations.en?.body?.trim())
        throw new ToolInputError(
          "the English body is empty; add content first",
        );
      const settings = await ctx.content.getSettings();
      const publicUrl = `${ctx.origin}/${settings.defaultLocale}/blog/${a.slug}`;
      const title = a.localizations.en?.title ?? a.slug;
      return twoStep(
        ctx,
        name,
        args,
        [id, a.status, a.updatedAt],
        {
          text: `${publish ? "Publish" : "Unpublish"} "${title}" (now ${a.status}). Languages: ${Object.keys(a.localizations).join(", ")}. URL: ${publicUrl}`,
          structured: { id, title, from: a.status, to: target, url: publicUrl },
        },
        async () => {
          await ctx.content.updateArticle(id, {
            status: target,
            ...(publish && !a.publishedAt
              ? { publishedAt: new Date().toISOString() }
              : {}),
            actorId: user.id,
          });
          return {
            text: `${publish ? "Published" : "Unpublished"} "${title}". ${publish ? publicUrl : ""}`.trim(),
            structured: { id, status: target, url: publicUrl },
          };
        },
      );
    },
  };
}

// ─── Pages ───────────────────────────────────────────────────

const createPageDraft: McpTool = {
  name: "create_page_draft",
  title: "Create page draft",
  description:
    "Create a static page (About, FAQ, …) as a DRAFT. English title is required; Thai optional. Body is markdown.",
  inputSchema: obj(
    {
      en: {
        type: "object",
        properties: { title: { type: "string" }, body: { type: "string" } },
        required: ["title"],
        additionalProperties: false,
      },
      th: {
        type: "object",
        properties: { title: { type: "string" }, body: { type: "string" } },
        additionalProperties: false,
      },
      parent_id: { type: "string" },
    },
    ["en"],
  ),
  annotations: WRITE,
  minRole: "editor",
  keyScope: "pages:write",
  async run(ctx, args) {
    const user = requireUser(ctx);
    const en = readLoc(args.en, "en");
    if (!en?.title || !slugify(en.title))
      throw new ToolInputError(
        '"en.title" is required and must contain Latin letters or digits',
      );
    const th = readLoc(args.th, "th");
    const loc = (l: Partial<LocalizedContent>): PageLocalizedContent => ({
      title: l.title ?? "",
      body: l.body ?? "",
    });
    const p = await ctx.content.createPage({
      authorId: user.id,
      status: "draft",
      parentId: str(args, "parent_id", { max: 64 }) ?? null,
      localizations: { en: loc(en), ...(th?.title ? { th: loc(th) } : {}) },
    });
    const url = adminUrl(ctx, `pages/${p.id}`);
    return {
      text: `Draft page created: "${en.title}" (slug ${p.slug}). Review it at ${url}`,
      structured: { id: p.id, slug: p.slug, status: p.status, admin_url: url },
    };
  },
};

const updatePage: McpTool = {
  name: "update_page",
  title: "Update page",
  description:
    "Change a page's title or body in English and/or Thai. Only the fields you pass change. If the page is published, changes are live immediately, so this is two-step for published pages.",
  inputSchema: obj(
    {
      id: { type: "string" },
      en: {
        type: "object",
        properties: { title: { type: "string" }, body: { type: "string" } },
        additionalProperties: false,
      },
      th: {
        type: "object",
        properties: { title: { type: "string" }, body: { type: "string" } },
        additionalProperties: false,
      },
      confirm: confirmProp,
    },
    ["id"],
  ),
  annotations: { ...WRITE, idempotentHint: true },
  minRole: "editor",
  keyScope: "pages:write",
  async run(ctx, args) {
    const id = str(args, "id", { required: true, max: 64 })!;
    const p = await ctx.content.getPage(id);
    if (!p) throw new ToolInputError("not found");
    const localizations: Partial<Record<"en" | "th", PageLocalizedContent>> =
      {};
    for (const loc of ["en", "th"] as const) {
      const patch = readLoc(args[loc], loc);
      if (!patch || !Object.keys(patch).length) continue;
      const cur = p.localizations[loc];
      const title = patch.title ?? cur?.title ?? "";
      if (!title)
        throw new ToolInputError(
          `"${loc}.title" is required for a new language`,
        );
      localizations[loc] = {
        ...cur,
        title,
        body: patch.body ?? cur?.body ?? "",
      };
    }
    if (!Object.keys(localizations).length)
      throw new ToolInputError('pass "en" and/or "th" with fields to change');
    const apply = async (): Promise<ToolResult> => {
      await ctx.content.updatePage(id, { localizations });
      return {
        text: `Updated ${Object.keys(localizations).join(" + ")} of page "${p.localizations.en?.title ?? p.slug}" [${p.status}].`,
        structured: {
          id,
          status: p.status,
          changed: Object.keys(localizations),
        },
      };
    };
    if (p.status !== "published") return apply();
    return twoStep(
      ctx,
      "update_page",
      args,
      [id, p.updatedAt, localizations],
      {
        text: `Page "${p.localizations.en?.title ?? p.slug}" is LIVE; these changes go public immediately: ${Object.keys(localizations).join(" + ")}.`,
        structured: {
          id,
          status: p.status,
          changed: Object.keys(localizations),
        },
      },
      apply,
    );
  },
};

// ─── Shop ────────────────────────────────────────────────────

async function findVariant(ctx: ToolContext, args: Record<string, unknown>) {
  const variantId = str(args, "variant_id", { max: 64 });
  const sku = str(args, "sku", { max: 100 });
  if (!variantId && !sku)
    throw new ToolInputError('pass "variant_id" or "sku"');
  const db = drizzle(ctx.d1);
  const v = await db
    .select()
    .from(shopProductVariants)
    .where(
      variantId
        ? eq(shopProductVariants.id, variantId)
        : eq(shopProductVariants.sku, sku!),
    )
    .get();
  if (!v) throw new ToolInputError("no such variant");
  const product = await new ShopService(ctx.d1).getProduct(v.productId);
  const full = product?.variants.find((x) => x.id === v.id);
  return { v, product, full };
}

const adjustInventory: McpTool = {
  name: "adjust_inventory",
  title: "Adjust stock",
  description:
    "Change on-hand stock for one variant, by a delta (+10 received, -2 damaged) or to an exact count (set_on_hand). Two steps: preview, then confirm.",
  inputSchema: obj({
    variant_id: { type: "string" },
    sku: { type: "string" },
    delta: { type: "integer", minimum: -100000, maximum: 100000 },
    set_on_hand: { type: "integer", minimum: 0, maximum: 1000000 },
    reason: { type: "string", maxLength: 200 },
    confirm: confirmProp,
  }),
  annotations: WRITE,
  minRole: "editor",
  keyScope: "inventory:write",
  needsShop: true,
  async run(ctx, args) {
    const { v, full } = await findVariant(ctx, args);
    if (!full?.inventory)
      throw new ToolInputError("this variant does not track stock");
    // Same rule as the admin editor and the Admin API: while a paired
    // connector owns stock, SKU'd variants are changed there, not here.
    const owner = v.sku ? await stockOwner(ctx.d1) : null;
    if (owner)
      throw new ToolInputError(
        `stock for ${v.sku} is managed in ${owner.name}; change it there`,
      );
    const delta = int(args, "delta", { min: -100000, max: 100000 });
    const setTo = int(args, "set_on_hand", { min: 0, max: 1000000 });
    if ((delta === undefined) === (setTo === undefined))
      throw new ToolInputError('pass exactly one of "delta" or "set_on_hand"');
    const change = setTo !== undefined ? setTo - full.inventory.onHand : delta!;
    if (change === 0)
      return {
        text: "No change needed.",
        structured: { variant_id: v.id, on_hand: full.inventory.onHand },
      };
    const next = full.inventory.onHand + change;
    if (next < 0)
      throw new ToolInputError(
        `stock cannot go below 0 (on hand ${full.inventory.onHand})`,
      );
    const label = `${v.titleCached ?? v.id}${v.sku ? ` (${v.sku})` : ""}`;
    return twoStep(
      ctx,
      "adjust_inventory",
      args,
      [v.id, full.inventory.onHand, change],
      {
        text: `${label}: on hand ${full.inventory.onHand} → ${next} (${change > 0 ? "+" : ""}${change}). Reserved ${full.inventory.reserved}.`,
        structured: {
          variant_id: v.id,
          sku: v.sku,
          from: full.inventory.onHand,
          to: next,
          change,
        },
      },
      async () => {
        try {
          const r = await new ShopService(ctx.d1).adjustInventory(v.id, change);
          if (change > 0 && ctx.platform?.env) {
            background(
              ctx.platform,
              notifyBackInStock(ctx.platform.env, ctx.d1, v.id),
            );
          }
          return {
            text: `${label}: on hand is now ${r.onHand}.`,
            structured: {
              id: v.id,
              variant_id: v.id,
              on_hand: r.onHand,
              reserved: r.reserved,
              change,
              reason: str(args, "reason", { max: 200 }) ?? null,
            },
          };
        } catch (err) {
          if (err instanceof ShopValidationError)
            throw new ToolInputError(err.message);
          throw err;
        }
      },
    );
  },
};

const updateVariantPrice: McpTool = {
  name: "update_variant_price",
  title: "Change price",
  description:
    "Change one variant's price (and optionally its compare-at price). Amounts are in satang (฿1 = 100). Two steps: preview, then confirm.",
  inputSchema: obj(
    {
      variant_id: { type: "string" },
      sku: { type: "string" },
      price_satang: { type: "integer", minimum: 0, maximum: 100000000 },
      compare_at_satang: {
        type: ["integer", "null"],
        minimum: 0,
        maximum: 100000000,
      },
      confirm: confirmProp,
    },
    ["price_satang"],
  ),
  annotations: WRITE,
  minRole: "editor",
  keyScope: "products:write",
  needsShop: true,
  async run(ctx, args) {
    const { v } = await findVariant(ctx, args);
    const price = int(args, "price_satang", {
      required: true,
      min: 0,
      max: 100000000,
    })!;
    const compare =
      args.compare_at_satang === null
        ? null
        : int(args, "compare_at_satang", { min: 0, max: 100000000 });
    if (compare !== undefined && compare !== null && compare <= price)
      throw new ToolInputError(
        "compare_at_satang must be higher than price_satang (or null to clear it)",
      );
    // Product sync: when Tonbab owns the price of this variant, only the
    // compare-at price may change here (same rule as the admin editor).
    if (price !== v.priceSatang) {
      const sync = await productSyncInfo(ctx.d1, v.productId);
      if (
        sync.lockedFields.includes("price") &&
        sync.linkedVariantIds.includes(v.id)
      )
        throw new ToolInputError(
          "this variant's price is managed in Tonbab; change it there (compare_at_satang can still be changed here with the current price_satang)",
        );
    }
    const b = (s: number | null | undefined) =>
      s === null || s === undefined ? "none" : `฿${(s / 100).toFixed(2)}`;
    const pct = v.priceSatang
      ? Math.round(((price - v.priceSatang) / v.priceSatang) * 100)
      : null;
    const label = `${v.titleCached ?? v.id}${v.sku ? ` (${v.sku})` : ""}`;
    return twoStep(
      ctx,
      "update_variant_price",
      args,
      [v.id, v.priceSatang, v.compareAtSatang, price, compare],
      {
        text: `${label}: price ${b(v.priceSatang)} → ${b(price)}${pct !== null ? ` (${pct > 0 ? "+" : ""}${pct}%)` : ""}${compare !== undefined ? `; compare-at ${b(v.compareAtSatang)} → ${b(compare)}` : ""}.${pct !== null && Math.abs(pct) >= 50 ? " WARNING: change of 50% or more — double-check the amount (satang, not baht)." : ""}`,
        structured: {
          variant_id: v.id,
          sku: v.sku,
          from_satang: v.priceSatang,
          to_satang: price,
          change_percent: pct,
        },
      },
      async () => {
        try {
          await new ShopService(ctx.d1).updateVariant(v.id, {
            priceSatang: price,
            ...(compare !== undefined ? { compareAtSatang: compare } : {}),
          });
        } catch (err) {
          if (err instanceof ShopValidationError)
            throw new ToolInputError(err.message);
          throw err;
        }
        return {
          text: `${label}: price is now ${b(price)}.`,
          structured: { id: v.id, variant_id: v.id, price_satang: price },
        };
      },
    );
  },
};

async function findOrder(ctx: ToolContext, args: Record<string, unknown>) {
  const id = str(args, "order_id", { max: 64 });
  const number = str(args, "order_number", { max: 64 });
  if (!id && !number)
    throw new ToolInputError('pass "order_id" or "order_number"');
  const svc = new OrderService(ctx.d1);
  const o = id ? await svc.getOrder(id) : await svc.getOrderByNumber(number!);
  if (!o) throw new ToolInputError("order not found");
  return o;
}

const addOrderNote: McpTool = {
  name: "add_order_note",
  title: "Add order note",
  description:
    "Add an internal staff note to an order's timeline. Customers never see it.",
  inputSchema: obj(
    {
      order_id: { type: "string" },
      order_number: { type: "string" },
      message: { type: "string", maxLength: 2000 },
    },
    ["message"],
  ),
  annotations: WRITE,
  minRole: "admin",
  keyScope: "orders:write",
  needsShop: true,
  async run(ctx, args) {
    const o = await findOrder(ctx, args);
    const message = str(args, "message", { required: true, max: 2000 })!;
    try {
      await new OrderService(ctx.d1).addOrderNote({
        orderId: o.id,
        message: `${message}\n— via ${ctx.principal.clientName}`,
        actorEmail: ctx.principal.user?.email ?? null,
      });
    } catch (err) {
      if (err instanceof ShopValidationError)
        throw new ToolInputError(err.message);
      throw err;
    }
    return {
      text: `Note added to order ${o.orderNumber}.`,
      structured: { id: o.id, order_number: o.orderNumber },
    };
  },
};

const fulfillOrder: McpTool = {
  name: "fulfill_order",
  title: "Mark order shipped",
  description:
    "Mark a paid order as fulfilled (shipped), with optional carrier and tracking number. This emails the customer a shipping notice. Two steps: preview, then confirm.",
  inputSchema: obj({
    order_id: { type: "string" },
    order_number: { type: "string" },
    carrier: { type: "string", enum: CARRIERS.map((c) => c.id) },
    tracking_number: { type: "string", maxLength: 100 },
    confirm: confirmProp,
  }),
  annotations: { ...WRITE, openWorldHint: true },
  minRole: "admin",
  keyScope: "fulfillments:write",
  needsShop: true,
  async run(ctx, args) {
    const o = await findOrder(ctx, args);
    const carrier =
      oneOf(
        args,
        "carrier",
        CARRIERS.map((c) => c.id),
      ) ?? null;
    const tracking = str(args, "tracking_number", { max: 100 })?.trim() || null;
    if (
      o.financialStatus !== "paid" &&
      o.financialStatus !== "partially_refunded"
    )
      throw new ToolInputError(
        `order ${o.orderNumber} is not paid (${o.financialStatus})`,
      );
    if (o.fulfillmentStatus === "fulfilled")
      return {
        text: `Order ${o.orderNumber} is already fulfilled.`,
        structured: { id: o.id, fulfillment_status: o.fulfillmentStatus },
      };
    const items = o.items
      .map(
        (i) =>
          `${i.quantity}× ${i.titleSnapshot || i.skuSnapshot || i.variantId}`,
      )
      .join(", ");
    return twoStep(
      ctx,
      "fulfill_order",
      args,
      [o.id, o.fulfillmentStatus, o.updatedAt, carrier, tracking],
      {
        text: `Ship order ${o.orderNumber}: ${items}. Carrier: ${carrier ?? "none"}, tracking: ${tracking ?? "none"}. The customer will get a shipping email.`,
        structured: {
          id: o.id,
          order_number: o.orderNumber,
          carrier,
          tracking_number: tracking,
          item_count: o.items.length,
        },
      },
      async () => {
        const svc = new OrderService(ctx.d1, {
          emitEvent: (event, payload) =>
            background(
              ctx.platform ?? null,
              dispatchEvent(ctx.content, { event, payload }),
            ),
        });
        const f = await svc.markFulfilled(o.id, {
          carrier,
          trackingNumber: tracking,
          actorEmail: ctx.principal.user?.email ?? null,
        });
        if (!f) throw new ToolInputError("order is not in a fulfillable state");
        let emailed = false;
        const fresh = await svc.getOrder(o.id);
        if (fresh && ctx.platform?.env) {
          emailed = await sendShippedEmail(ctx.platform.env, fresh, f);
          if (emailed) await svc.markFulfillmentNotified(f.id);
        }
        return {
          text: `Order ${o.orderNumber} marked fulfilled.${emailed ? " Shipping email sent." : " No email was sent (email not configured)."}`,
          structured: {
            id: o.id,
            order_number: o.orderNumber,
            fulfillment_id: f.id,
            emailed,
          },
        };
      },
    );
  },
};

export const WRITE_TOOLS: McpTool[] = [
  createArticleDraft,
  updateArticle,
  publishTool(true),
  publishTool(false),
  createPageDraft,
  updatePage,
  adjustInventory,
  updateVariantPrice,
  addOrderNote,
  fulfillOrder,
];
