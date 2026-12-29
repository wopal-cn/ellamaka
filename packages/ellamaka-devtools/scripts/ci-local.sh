#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
case "${1:-}" in
  --print-steps) [ "$#" -eq 1 ] && exec "$root/scripts/ci/verify.sh" --print-local-steps ;;
  --help|-h) [ "$#" -eq 1 ] && exec "$root/scripts/ci/verify.sh" --list ;;
  '') [ "$#" -eq 0 ] && exec "$root/scripts/ci/verify.sh" ci-local ;;
esac
printf '%s\n' 'Usage: bun run ci:local' >&2
exit 1
