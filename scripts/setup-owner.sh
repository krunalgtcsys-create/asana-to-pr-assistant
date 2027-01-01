#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
if [[ -e .env.local || -L .env.local ]]; then
  printf 'Setup is already present in .env.local. No changes made.\n' >&2
  exit 1
fi
if [[ ! -t 0 ]]; then
  printf 'Run npm run setup:owner in an interactive terminal.\n' >&2
  exit 1
fi
IFS= read -r -p 'Owner email: ' email
if [[ ! "$email" =~ ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ ]]; then
  printf 'Enter a valid email address.\n' >&2
  exit 1
fi
IFS= read -r -s -p 'Password (12+ characters): ' password; printf '\n'
IFS= read -r -s -p 'Confirm password: ' confirm; printf '\n'
if [[ "$password" != "$confirm" ]]; then
  printf 'Passwords do not match.\n' >&2
  exit 1
fi
hash="$(printf '%s' "$password" | node backend/scripts/password-hash.cjs)"
unset password confirm
umask 077
(set -o noclobber; printf 'ASANA_OWNER_EMAIL=%s\nASANA_OWNER_PASSWORD_HASH=%s\n' "$email" "$hash" > .env.local)
printf 'Local owner configured. Start the apps with npm run dev.\n'
