#!/usr/bin/env bash
set -euo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
if ! command -v bun >/dev/null; then
  printf '%s\n' 'dev: Bun is required; install the repository-pinned version and retry.' >&2
  exit 1
fi
exec bun --no-env-file "$here/packages/ellamaka-devtools/src/dev/cli.ts" "$@"
