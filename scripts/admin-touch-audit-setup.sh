#!/usr/bin/env bash
# Local fixture for scripts/admin-touch-audit.mjs (used by CI, and by hand).
#
# Builds a throwaway local D1/R2 (.wrangler/) with the demo catalogue,
# orders, a few media files and a super_admin demo account, so every
# audited screen has real rows and controls to measure. Local only: it
# never touches a remote database.
#
#   bash scripts/admin-touch-audit-setup.sh [port]
#
# Then: pnpm preview --port <port> & pnpm run guard:touch --base http://127.0.0.1:<port>
set -euo pipefail

PORT="${1:-4173}"
export CI=1

# Secrets for the local runtime only. Never reuse this value anywhere.
if [ ! -f .dev.vars ]; then
  printf 'BETTER_AUTH_SECRET=touch-audit-local-only-not-a-secret-0123456789\nBETTER_AUTH_URL=http://127.0.0.1:%s\n' "$PORT" > .dev.vars
fi

pnpm run db:migrate
pnpm run db:seed
pnpm run db:seed:shop
pnpm exec tsx scripts/seed-demo-user.ts --role super_admin
pnpm exec wrangler d1 execute khaopad-db --local \
  --command "INSERT OR REPLACE INTO site_settings (key, value) VALUES ('enabledPlugins', '[\"shop\"]');"

# One promotion (engine v2), so the discounts list renders its v2 row
# (title link, value, "Manage" link) and the audit measures those too.
pnpm exec wrangler d1 execute khaopad-db --local --command "INSERT OR REPLACE INTO shop_discount_codes (id, code, kind, value_percent, active, description, created_at, updated_at, method, engine_version, title, title_localizations_json, type, discount_class, value_json, source, status) VALUES ('dsc_touch_audit_v2', 'AUTO-TOUCHAUDITV2', 'percent', 10, 1, 'Touch audit promotion', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'automatic', 2, 'Touch audit 10% off', '{\"en\":\"Touch audit 10% off\",\"th\":\"ลด 10% (ตรวจปุ่ม)\"}', 'amount_off_order', 'order', '{\"kind\":\"percent\",\"percent\":10,\"max_discount_satang\":null}', 'admin', 'active');"

# Media: a tiny 8×8 JPEG per product slug, enough to render the media grid
# with its per-tile actions.
IMAGES="$(mktemp -d)"
JPEG='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDcooornNj/2Q=='
for slug in canvas-tote-bag celadon-rice-bowl clay-teapot brass-fountain-pen; do
  printf '%s' "$JPEG" | base64 -d > "$IMAGES/$slug.jpg"
done
pnpm run db:seed:media -- --images "$IMAGES"
rm -rf "$IMAGES"
