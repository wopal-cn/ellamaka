#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
if ! command -v bun >/dev/null; then
  printf '%s\n' 'BLOCKED: Install the repository-pinned Bun version. Not Verified: all selected checks.' >&2
  exit 2
fi
exec bun --no-env-file "$root/packages/ellamaka-devtools/src/verify.ts" "$@"
