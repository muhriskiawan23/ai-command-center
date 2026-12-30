#!/usr/bin/env bash
# Deploys the isolated DOKU sandbox staging Worker. Never targets production.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${BOR_STAGING_AUTH_D1_ID:?set the dedicated staging auth D1 id}"
: "${BOR_STAGING_AUTH_D1_NAME:?set the dedicated staging auth D1 name}"
: "${BOR_STAGING_GOOGLE_CLIENT_ID:?set the staging Google OAuth client id}"
export BOR_STAGING_COMMERCIAL_D1_ID="${BOR_STAGING_COMMERCIAL_D1_ID:-802872fb-25a6-4275-a9c7-08c1a2a744e2}"
export BOR_STAGING_LIBRARY_LIMITER_NAMESPACE="${BOR_STAGING_LIBRARY_LIMITER_NAMESPACE:-849001}"
export BOR_STAGING_CHECKOUT_LIMITER_NAMESPACE="${BOR_STAGING_CHECKOUT_LIMITER_NAMESPACE:-849002}"
export BOR_STAGING_AUTH_LIMITER_NAMESPACE="${BOR_STAGING_AUTH_LIMITER_NAMESPACE:-849003}"
export BOR_STAGING_ENABLE_SANDBOX=true BOR_STAGING_WORKERS_DEV=true
CONFIG=wrangler.doku-staging.generated.json
WRANGLER="npx --yes wrangler@4.172.1"
node -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<22||(a===22&&b<13)){console.error("Node 22.13+ required");process.exit(1)}'
npm ci --ignore-scripts
npm test
npm run build:runtime-assets
rm -f "$CONFIG"
node scripts/build-doku-staging-config.mjs
# Backs up, rehearses, then runs all database migrations. No migration may run before this.
node scripts/apply-doku-staging-schema.mjs
$WRANGLER deploy --config "$CONFIG"
existing="$($WRANGLER secret list --config "$CONFIG")"
for name in DOKU_SANDBOX_CLIENT_ID DOKU_SANDBOX_SECRET_KEY; do
  grep -q "\"$name\"" <<<"$existing" || $WRANGLER secret put "$name" --config "$CONFIG"
done
# Stop loudly if a secret prompt was skipped or failed. Only names are listed, never values.
secrets="$($WRANGLER secret list --config "$CONFIG")"
for name in DOKU_SANDBOX_CLIENT_ID DOKU_SANDBOX_SECRET_KEY; do
  grep -q "\"$name\"" <<<"$secrets" || { echo "Missing secret: $name" >&2; exit 1; }
done
echo "Set the DOKU sandbox Notification URL to <worker URL above>/api/billing/doku/webhook"
