#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
export NEXT_TELEMETRY_DISABLED=1
workdir="$(mktemp -d /tmp/asana-to-pr-check.XXXXXX)"
export SMOKE_SCREENSHOT_DIR="$workdir"
export ASANA_DB_PATH="$workdir/mvp.sqlite"
export ASANA_OWNER_EMAIL="owner@example.test" SMOKE_EMAIL="owner@example.test"
export SMOKE_PASSWORD="$(node -e 'console.log(require("node:crypto").randomBytes(20).toString("hex"))')"
export ASANA_OWNER_PASSWORD_HASH="$(printf %s "$SMOKE_PASSWORD" | node backend/scripts/password-hash.cjs)"
unset ASANA_OLLAMA_MODEL ASANA_SECURE_COOKIES ASANA_JWT_SECRET ASANA_PAT ASANA_ALLOW_WRITE ASANA_ALLOWED_PROJECTS ASANA_GITHUB_TOKEN ASANA_GITHUB_REPOS ASANA_DELIVERY_CHECKOUTS ASANA_GITHUB_WRITE_TOKEN ASANA_GITHUB_ALLOW_WRITE ASANA_GITHUB_WRITE_REPOSITORIES ASANA_OLLAMA_CODING_MODEL ASANA_TEST_PROFILES_JSON ASANA_DOCUMENT_OCR ASANA_WHISPER_MODEL
fixture="$workdir/source"
mkdir "$fixture"
git -C "$fixture" init -q -b main
printf 'before\n' > "$fixture/example.txt"
git -C "$fixture" add example.txt
git -C "$fixture" -c core.hooksPath=/dev/null -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -qm fixture
export ASANA_DELIVERY_CHECKOUTS="$fixture" SMOKE_CHECKOUT="$fixture"
if curl -s --max-time 1 http://127.0.0.1:4320/ >/dev/null || curl -s --max-time 1 http://127.0.0.1:4321/api/health >/dev/null; then
  printf 'Stop the local preview before using ports 4320 and 4321 for isolated tests.\n' >&2
  exit 1
fi
node backend/dist/main.js >"$workdir/api.log" 2>&1 & apid=$!
(cd frontend && exec ../node_modules/.bin/next start --hostname 127.0.0.1 --port 4320) >"$workdir/ui.log" 2>&1 & webpid=$!
trap 'kill "$apid" "$webpid" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4320/api/health >/dev/null 2>&1; then break; fi
  if ! kill -0 "$apid" "$webpid" 2>/dev/null; then cat "$workdir/api.log" "$workdir/ui.log"; exit 1; fi
  sleep 1
done
curl -fsS http://127.0.0.1:4320/api/health
printf '\n'
npm run test:smoke
npm run test:browser
node frontend/tests/coding-approval.mjs
test "$(cat "$fixture/example.txt")" = before
test "$(git -C "$fixture" --no-optional-locks branch --show-current)" = main
test -z "$(git -C "$fixture" --no-optional-locks status --porcelain)"
printf 'Browser screenshots: %s\n' "$workdir"
