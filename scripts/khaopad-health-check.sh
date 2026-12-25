#!/usr/bin/env bash
# Probe <base-url>/api/health until it reports healthy, for deploy gates.
#
#   bash scripts/khaopad-health-check.sh https://www.example.com
#
# Uses strict mode (`?strict=1` answers 503 when D1, R2 or KV is not
# reachable) and a unique query string plus no-cache headers on every
# attempt, so neither the CDN nor a browser cache can answer for the new
# deployment. Retries for about a minute, since a new Worker version takes
# a few seconds to reach every location. Exit 0 healthy, 1 not.
set -euo pipefail

BASE="${1:-}"
if [[ ! "$BASE" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]]; then
  echo "::error::Usage: khaopad-health-check.sh https://host"
  exit 1
fi
BASE="${BASE%/}"
ATTEMPTS="${HEALTH_ATTEMPTS:-6}"
DELAY="${HEALTH_DELAY:-10}"

last=""
for ((i = 1; i <= ATTEMPTS; i++)); do
  url="${BASE}/api/health?strict=1&cb=$(date +%s%N)-${RANDOM}"
  body="$(mktemp)"
  code=$(curl -s -o "$body" -w "%{http_code}" --max-time 10 \
    -H "Cache-Control: no-cache" -H "Pragma: no-cache" "$url" || echo "000")
  ok=$(grep -o '"ok":[a-z]*' "$body" | head -1 || true)
  rm -f "$body"
  echo "  attempt ${i}: HTTP ${code} ${ok}"
  last="$code"
  if [[ "$code" == "200" && "$ok" == '"ok":true' ]]; then
    echo "Healthy: ${BASE}/api/health"
    exit 0
  fi
  ((i < ATTEMPTS)) && sleep "$DELAY"
done
echo "::error::${BASE}/api/health did not report healthy (last: HTTP ${last})."
exit 1
