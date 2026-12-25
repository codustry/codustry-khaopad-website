# MCP server: use Khao Pad from Claude and ChatGPT

Khao Pad has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server. You can connect Claude (claude.ai, Claude Desktop, Claude Code) or ChatGPT to your site, then ask in plain Thai or English:

- "How did sales go last week compared with the week before?"
- "Which products are almost out of stock?"
- "Draft a blog post about our new collection in Thai and English."

|                   |                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| Endpoint          | `https://<your-site>/mcp`                                                                              |
| Transport         | Streamable HTTP (stateless JSON responses)                                                             |
| Protocol versions | `2025-11-25`, `2025-06-18`, `2025-03-26`                                                               |
| Auth              | OAuth 2.1 (authorization code + PKCE, dynamic client registration) **or** an API key as a bearer token |
| Set-up needed     | None: it ships with the app. Deploy, run migrations, then connect.                                     |

## Connect

### Claude (claude.ai, Desktop, mobile)

1. Settings → **Connectors** → **Add custom connector**. On Team and Enterprise plans, an owner adds it under Organization settings → Connectors.
2. Name: your site name. URL: `https://<your-site>/mcp`. Leave the OAuth client fields empty: Claude registers itself.
3. Click **Connect**. Your site opens. Sign in to the admin if asked, check the consent screen, and click **Allow**.
4. In a chat, turn the connector on from the tools menu.

Claude connects from Anthropic's cloud, so the site must be reachable on the public internet. `localhost` will not work here; use Claude Code for local testing.

### Claude Code

With OAuth (opens your browser once):

```bash
claude mcp add --transport http khaopad https://<your-site>/mcp
# then inside Claude Code: /mcp → khaopad → Authenticate
```

With an API key (Admin → API keys → create a key with the scopes you need):

```bash
claude mcp add --transport http khaopad https://<your-site>/mcp \
  --header "Authorization: Bearer $KHAOPAD_API_KEY"
```

Keep the key in an environment variable rather than in shell history.

### ChatGPT (developer mode)

1. Settings → **Apps & Connectors** → **Advanced settings** → turn on **Developer mode**. A workspace admin may need to allow it on Business, Enterprise and Edu plans.
2. **Create** a connector. URL: `https://<your-site>/mcp`. Authentication: **OAuth**.
3. Approve on your site's consent screen.
4. In a chat, choose **Developer mode** from the tools menu and pick the connector.

ChatGPT asks you to approve every write. Khao Pad marks read-only tools with `readOnlyHint`, so reads run without a prompt.

### Other MCP clients

Any client that speaks streamable HTTP works. Clients that discover OAuth start from the `401` response's `WWW-Authenticate` header:

- `/.well-known/oauth-protected-resource/mcp` (RFC 9728)
- `/.well-known/oauth-authorization-server` (RFC 8414)
- `POST /oauth/register` (RFC 7591 dynamic client registration)
- `GET /oauth/authorize`, `POST /oauth/token`

## Who the AI acts as

The connection acts **as the person who approved it** and can do only what that person's role allows **at the time of each call**. Demote or delete the user and their connections lose access on the next request.

| Credential                         | Acts as                              | Limited by                                                              |
| ---------------------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| OAuth connection (Claude, ChatGPT) | The admin user who clicked **Allow** | Their role, plus the `mcp:read` / `mcp:write` scope granted             |
| API key                            | The key's creator                    | The creator's role **and** the key's scopes                             |
| API key with no creator            | Nobody                               | Public tools only (`site_info`, `search`, `fetch` on published content) |

Customers (shopper accounts) can never approve a connection.

Customer personal data (emails, addresses) is shown only to **admin** and **super admin** users. An API key also needs the `customers:read` scope for it.

### Disconnecting

Admin → **Connected AI apps** (`/admin/oauth/apps`) lists every connection with its last use and call count. Admins see all of them; other staff see their own. **Disconnect** revokes it immediately. Delete or revoke API keys under Admin → API keys.

## Tools

Tools you can't use are not listed and cannot be called, so the AI only sees what fits your role. Shop tools appear only when the shop plugin is enabled.

### Read

| Tool                            | What it does                                                                     | Minimum role | API key scope     |
| ------------------------------- | -------------------------------------------------------------------------------- | ------------ | ----------------- |
| `site_info`                     | Site name, languages, plugins, your access                                       | any          | any key           |
| `search`                        | Search articles, pages and products                                              | any          | `articles:read`   |
| `fetch`                         | Full text of a search result                                                     | any          | `articles:read`   |
| `list_articles` / `get_article` | Articles, both languages, including drafts you may see                           | author       | `articles:read`   |
| `list_pages` / `get_page`       | Static pages                                                                     | author       | `pages:read`      |
| `list_categories_and_tags`      | Taxonomy                                                                         | author       | `categories:read` |
| `list_products` / `get_product` | Products, variants, prices, stock                                                | editor       | `products:read`   |
| `get_inventory`                 | Stock by SKU                                                                     | admin        | `inventory:read`  |
| `list_orders` / `get_order`     | Orders, lines, timeline (customer details and the pay link only with PII access) | admin        | `orders:read`     |
| `sales_summary`                 | Paid orders, gross sales, average order, top products for a date range           | admin        | `orders:read`     |

`get_order` includes `pay_link` for an order still awaiting payment, when the caller may see customer details: the customer's order page, signed so it opens without their email until the order is paid (the same link as **Copy pay link** on the admin order page). Share it only with that customer.

Authors see published articles and their own drafts only.

### Write

| Tool                                    | What it does                         | Minimum role          | API key scope        | Confirmation                              |
| --------------------------------------- | ------------------------------------ | --------------------- | -------------------- | ----------------------------------------- |
| `create_article_draft`                  | New article, always a draft          | author                | `articles:write`     | none (draft)                              |
| `update_article`                        | Edit EN/TH title, excerpt, body, SEO | author (own) / editor | `articles:write`     | none                                      |
| `publish_article` / `unpublish_article` | Go live / take down                  | editor                | `articles:write`     | **preview + confirm**                     |
| `create_page_draft`                     | New page, always a draft             | editor                | `pages:write`        | none (draft)                              |
| `update_page`                           | Edit EN/TH page text                 | editor                | `pages:write`        | **preview + confirm** if the page is live |
| `adjust_inventory`                      | Stock by delta or to an exact count  | editor                | `inventory:write`    | **preview + confirm**                     |
| `update_variant_price`                  | Price / compare-at price             | editor                | `products:write`     | **preview + confirm**                     |
| `add_order_note`                        | Internal note on an order            | admin                 | `orders:write`       | none (internal)                           |
| `fulfill_order`                         | Mark shipped, emails the customer    | admin                 | `fulfillments:write` | **preview + confirm**                     |

**Refunds are not available over MCP.** They move real money through the payment provider, so they stay a human action in the admin.

#### How confirmation works

A tool marked _preview + confirm_ changes nothing on the first call. It returns a description of the change ("price ฿890.00 → ฿790.00 (−11%)") and a `confirm` token. The AI shows you the preview; after you agree it calls again with the token.

The token is tied to that exact change **and** the record's current state. If anything changes in between (someone else edits the price, stock moves, the arguments differ), the token is rejected and a fresh preview is needed. A model cannot skip the preview by guessing.

Price changes of 50% or more carry an extra warning, because satang/baht mix-ups are the most common mistake.

### Resources and prompts

- Resource `khaopad://site`: the same facts as `site_info`.
- Prompt `weekly_sales_report`: last 7 days vs the previous 7, in Thai or English.
- Prompt `draft_bilingual_article`: a natural TH + EN article, saved as a draft.
- Prompt `restock_check`: variants with 3 or fewer available.

## Conventions

- **Money** is always integer **satang** (฿1 = 100 satang) in structured output. Text output also shows baht.
- **Languages**: content tools return `en` and `th` side by side. Slugs are English-only and shared across languages, so a new article needs an English title.
- **Pagination**: list tools take `limit` (≤ 50) and an opaque `cursor`, and return `next_cursor` (`null` on the last page).
- **Errors**: bad input comes back as a tool result with `isError: true` and a readable message, so the AI can correct itself. Calling a tool you aren't allowed to use gives the same answer as calling a tool that doesn't exist.

## Security

- Tokens: access tokens (`kp_oat_…`) last 1 hour; refresh tokens (`kp_ort_…`) last 60 days and rotate on every use. Codes are single-use and expire after 10 minutes. Only SHA-256 hashes are stored.
- **Refresh reuse detection**: if a refresh token is used twice, the whole connection is revoked, because one of the two users is not the real client.
- Tokens are bound to this site's `/mcp` resource (RFC 8707). A token issued for another server is refused.
- PKCE `S256` is required for every client. Redirect URIs must be HTTPS, loopback, or a private app scheme, and must match a registered URI exactly. Unregistered redirect URIs are never followed.
- Rate limits: 60 tool calls per minute per connection or key; 20 client registrations per hour per IP.
- Audit log: every successful write is logged as `mcp.<tool>` with the acting user, the client (`mcp:Claude`, `mcp:api-key:<label>`) and the credential id.
- Responses are `Cache-Control: no-store`. The endpoint uses bearer tokens only, never cookies, so CORS is open for browser-based MCP clients.

## Troubleshooting

| Symptom                                     | Cause                                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Claude says it can't reach the server       | The site isn't public (localhost, VPN, Cloudflare Access in front of `/mcp`).                      |
| Consent screen says "Staff only"            | You are signed in with a customer account. Sign in as a staff user.                                |
| "Unknown application" on the consent screen | The client's registration was deleted. Remove the connector and add it again.                      |
| Shop tools missing                          | The shop plugin is disabled, or your role is below editor/admin.                                   |
| A write tool is missing                     | The connection was granted read-only, or your role is too low. Reconnect and approve write access. |
| `429`                                       | More than 60 tool calls in a minute. Wait a minute.                                                |

## Testing locally

```bash
pnpm dev --port 5295
# create an API key in http://localhost:5295/admin/api-keys, then:
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: http://localhost:5295/mcp,
# Header: Authorization: Bearer <key>
```

The integration tests (`src/lib/server/mcp/*.test.ts`) run the full OAuth flow and every tool against a migrated SQLite database.

_Last updated: 2026-12-25_
