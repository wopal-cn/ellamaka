#!/bin/bash
set -e

self="$(basename "$0")"

resolve() {
  local src="$1"
  while [ -L "$src" ]; do
    local dir="$(cd "$(dirname "$src")" && pwd)"
    src="$(readlink "$src")"
    [[ "$src" != /* ]] && src="$dir/$src"
  done
  echo "$src"
}

find_space_root() {
  local curr="$1"
  while [ "$curr" != "/" ] && [ -n "$curr" ]; do
    # A directory that merely holds a .wopal-space does not count: dev.sh used
    # to mkdir -p $space/.wopal-space/logs, which made any worktree look like a
    # space root on the next run and split the shared ledger in two. Only a
    # real space (REGULATIONS.md present) may anchor the logs.
    if [ -f "$curr/.wopal-space/REGULATIONS.md" ]; then
      (cd "$curr" && pwd -P)
      return 0
    fi
    if [[ "$curr" == *"/.worktrees/"* ]] || [[ "$curr" == *"/.worktrees"* ]]; then
      local base="${curr%%/.worktrees*}"
      if [ -n "$base" ] && [ -f "$base/.wopal-space/REGULATIONS.md" ]; then
        (cd "$base" && pwd -P)
        return 0
      fi
    fi
    curr="$(dirname "$curr")"
  done
  echo "$(cd "$1/../.." 2>/dev/null && pwd -P || echo "$1")"
}

# Canonical (physical) paths throughout: /Users/sam/coding is a symlink to
# /Volumes/U500G/coding, so a logical $PWD yields a different scope hash, a
# different registry entry, and an $root that matches no process argv — the
# same worktree becomes two buckets and live instances go unrecognized.
root="$(cd "$(dirname "$(resolve "${BASH_SOURCE[0]}")")/.." && pwd -P)"
source "$root/scripts/lib/version.sh"
source "$root/scripts/lib/desktop-cdp.sh"
space="$(find_space_root "$root")"
opencode_entry="$root/packages/opencode/src/index.ts"
opencode_dir="$root/packages/opencode"
opencode_preload="$opencode_dir/node_modules/@opentui/solid/scripts/preload.ts"
if [ ! -f "$opencode_preload" ]; then
  opencode_preload="$root/node_modules/@opentui/solid/scripts/preload.ts"
fi
dsh_diagnostic_preload="$root/packages/ellamaka-cordis/src/runtime/preload.ts"
ellamaka_app_dir="$root/packages/ellamaka-app"
DESKTOP_DIR_ABS="$root/packages/ellamaka-desktop"

# Each worktree gets its own pidfile and dev logs, keyed by a hash of the
# worktree path: status/stop/restart are scoped to the directory the script
# runs in, and separate worktrees can run dev instances side by side without
# stealing each other's records. A central registry maps each scope hash back
# to its project root so global views can label buckets with real paths.
LOGDIR="$space/.wopal-space/logs"
# `md5` is macOS-only; Linux ships `md5sum`. Both produce the same digest, so
# the scope hash is identical on either host. There is deliberately no
# different-algorithm fallback: a non-md5 hash would silently point a worktree
# at a different bucket and orphan its running instances' records. Missing both
# tools is a hard failure with a clear message instead.
if command -v md5 >/dev/null 2>&1; then
  DEV_SCOPE="$(printf '%s' "$root" | md5 -q)"
elif command -v md5sum >/dev/null 2>&1; then
  DEV_SCOPE="$(printf '%s' "$root" | md5sum | cut -d' ' -f1)"
else
  echo "dev-legacy.sh: needs md5 (macOS) or md5sum (Linux) to locate this worktree's dev records" >&2
  DEV_SCOPE=""
fi
DEV_SCOPE="${DEV_SCOPE:0:10}"
DEV_DIR="$LOGDIR/dev/$DEV_SCOPE"
DEV_REGISTRY="$LOGDIR/dev/registry"
PIDFILE="$DEV_DIR/ellamaka-dev.pid"
BACKEND_LOG="$DEV_DIR/ellamaka-dev-backend.log"
FRONTEND_LOG="$DEV_DIR/ellamaka-dev-frontend.log"
DESKTOP_LOG="$DEV_DIR/ellamaka-dev-desktop.log"
SIDECAR_LOG="$DEV_DIR/ellamaka-dev-sidecar.log"
DOC_LOG="$DEV_DIR/ellamaka-dev-doc.log"
PLUGIN_DEBUG_LOG="$LOGDIR/wopal-plugins-debug.log"
# Tolerate a ps failure at source time: under `set -e` a failing substitution
# aborts the whole script, which made every source-only test fail in a sandbox
# that denies ps. An empty value means "unknown"; group_running then refuses to
# signal rather than allowing `$pgid != ""` to exempt every group.
SELF_PGID="$(ps -o pgid= -p "$$" 2>/dev/null | tr -d '[:space:]' || true)"
# Per-bucket project root used by is_service_process to judge cross-worktree
# records against their own paths. Empty means "the current $root".
SCOPE_ROOT=""

usage() {
  cat <<EOF
Usage: $self <command> [options]

Commands:
  tui        Start TUI (default: in-process backend)
  serve      Start HTTP backend + Workbench
  restart    Restart backend, Workbench, or both (not desktop)
  status     Show running dev instances
  desktop    Build and start Electron desktop app (background)
  stop       Stop backend, Workbench, desktop, or all
  help       Show this help

$self tui [options]
  -a, --attach      Start backend + workbench, then attach TUI client
  --port <port>     Backend port (default: 4096)
  --app-port <port> Workbench port (default: 3000, attach mode only)
  --debug [mods]    Debug mode (modules: task,rules; default: all)
  -ns               Disable WopalSpace mode
  -- <args>         Forward args to ellamaka

$self serve [options]
  --port <port>     Backend port (default: 4096)
  --app-port <port> Workbench port (default: 3000)
  --debug [mods]    Debug mode
  --backend-only    Start only the backend server (skip Workbench)
  --with-doc        Also start the Scalar API reference (port 4100, auto-bumped)
  --cdp-debug       Launch Chrome with CDP debugging (port 9222) and open the Workbench

$self restart [target]
  backend           Restart only the backend server (keep Workbench alive)
  frontend          Restart only the Workbench dev server (keep backend alive)
  doc               Restart only the Scalar API reference (keep backend alive)
  all               Restart everything that is running (default)
  Desktop is not supported. Use 'stop desktop && $self desktop'.

$self stop [target]
  backend           Stop only the backend server (keep others alive)
  frontend          Stop only the Workbench dev server (keep others alive)
  desktop           Stop only the Electron desktop app (keep others alive)
  doc               Stop only the Scalar API reference (keep others alive)
  all               Stop all dev instances (default)

$self desktop [options]
  --debug [mods]    Debug mode (modules: task,rules; default: all)
  --rebuild         Rebuild sidecar bundle and re-copy icons before launch
  --cdp-debug [port] Enable Desktop DevTools Protocol debugging (default: 9222)
  Desktop runs in background. Close the Electron window or use 'stop desktop'.
  By default sidecar build is skipped (assumes dist/node/node.js is current).
  Sidecar log: $SIDECAR_LOG
EOF
  exit 0
}

# Show a path relative to the space root when it lives under it (keeps status
# / serve / desktop output short); absolute paths stay absolute otherwise.
space_rel_path() {
  local p="$1"
  case "$p" in
    "$space/"*) p="${p#"$space"/}" ;;
  esac
  printf '%s' "$p"
}

is_running() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

# In `dev.sh serve` the app UI is served by the Vite dev server, NOT by
# the backend: the backend prints a `workbench: <backend-url>` or
# `onboarding: <backend-url>` line for its own standalone serve mode, where the
# embedded UI exists. Relaying that line verbatim (or pointing at the backend
# port at all) hands the user a 404. Query the live backend setup endpoint first
# so `restart frontend` reflects onboarding completion after boot, fall back to
# the backend log when unreachable, and default to `/startup` (never guessing
# `/workbench`) when neither confirms an entry.
dev_entry_url() {
  local port="$1"
  local backend_port="${2:-}"
  local line entry="" url token="" inspect_json=""
  if [ -n "$backend_port" ]; then
    inspect_json="$(backend_curl "http://127.0.0.1:$backend_port/wopal-space/setup/inspect" 2>/dev/null || true)"
    if [ -n "$inspect_json" ]; then
      entry="$(
        INSPECT_JSON="$inspect_json" bun -e '
          try {
            const d = JSON.parse(process.env.INSPECT_JSON ?? "");
            if (typeof d?.home?.binding?.locked === "boolean" && typeof d?.state?.completed === "boolean") {
              process.stdout.write(d.home.binding.locked && d.state.completed ? "workbench" : "onboarding");
            }
          } catch {}
        ' 2>/dev/null || true
      )"
    fi
  fi
  line="$(grep -m1 -E '^(workbench|onboarding): ' "$BACKEND_LOG" 2>/dev/null || true)"
  if [ -z "$entry" ]; then
    case "$line" in
      workbench:*) entry="workbench" ;;
      onboarding:*) entry="onboarding" ;;
      *) entry="startup" ;;
    esac
  fi
  url="http://127.0.0.1:$port/$entry"
  case "$line" in
    *auth_token=*)
      token="${line#*auth_token=}"
      token="${token%%[&[:space:]]*}"
      ;;
  esac
  if [ -z "$token" ] && [ -n "${ELLAMAKA_SERVER_PASSWORD:-}" ]; then
    token="$(
      bun -e '
        const user = process.env.ELLAMAKA_SERVER_USERNAME || "ellamaka";
        const pass = process.env.ELLAMAKA_SERVER_PASSWORD ?? "";
        process.stdout.write(Buffer.from(`${user}:${pass}`).toString("base64"));
      ' 2>/dev/null || true
    )"
  fi
  if [ -n "$token" ]; then
    url="$url?auth_token=$token"
  fi
  printf '%s' "$url"
}

# The health probe rides the same Basic auth the backend enforces:
# when a password is configured (ELLAMAKA_SERVER_PASSWORD), an anonymous
# probe gets 401 and the wait loop would kill a perfectly healthy server.
# The username defaults to the engine default (ellamaka); ELLAMAKA_SERVER_USERNAME
# overrides it exactly like the backend reads it.
backend_curl() {
  if [ -n "${ELLAMAKA_SERVER_PASSWORD:-}" ]; then
    curl -sf --max-time 1 -u "${ELLAMAKA_SERVER_USERNAME:-ellamaka}:$ELLAMAKA_SERVER_PASSWORD" "$@"
  else
    curl -sf --max-time 1 "$@"
  fi
}

backend_healthy() {
  backend_curl "http://127.0.0.1:$1/global/health" >/dev/null 2>&1
}

wait_backend() {
  local port="$1" i pid
  for i in $(seq 1 30); do
    backend_healthy "$port" && return 0
    # A backend that already exited will never become healthy. Without this
    # the caller sat through the full 15s timeout before reporting a failure
    # that was known after 100ms.
    pid="$(read_record backend >/dev/null 2>&1 && printf '%s' "$RECORD_PID")"
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      return 1
    fi
    sleep 0.5
  done
  return 1
}

# The reason a backend failed to start is in its log, so print it instead of
# sending the user to open a file themselves. Argument errors put the message
# on the first line; runtime crashes put the stack at the end — show both ends.
report_backend_failure() {
  echo "backend failed to start" >&2
  if [ -s "$BACKEND_LOG" ]; then
    echo "--- $(space_rel_path "$BACKEND_LOG") ---" >&2
    head -n 5 "$BACKEND_LOG" >&2
    echo "..." >&2
    tail -n 10 "$BACKEND_LOG" >&2
    echo "---" >&2
  else
    echo "  log is empty; see $(space_rel_path "$BACKEND_LOG")" >&2
  fi
}

pgid_of() {
  ps -o pgid= -p "$1" 2>/dev/null | tr -d '[:space:]'
}

process_stamp() {
  # Locale-proof: a localized lstart ("二 9月/ 1 12:58:02") is unreadable by a
  # different-locale reader and collides across processes started the same
  # second, which once made WeChat pass as the desktop sidecar.
  LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | tr -d '[:space:]'
}

# Gate every dsh dev startup path on manifest freshness (W-04): the embedded
# dsh-runtime-manifest.json must match the exact direct-dependency versions in
# packages/ellamaka-cordis/package.json before the backend / sidecar boots, or
# the dev instance would materialise a stale closure. Serves as the dev-side
# equivalent of the CI/release --check gate. Fail-fast with a pointer to the
# generator.
require_dsh_manifest_fresh() {
  local manifest_generator="$root/packages/ellamaka-cordis/script/generate-dsh-runtime-manifest.ts"
  if [ ! -f "$manifest_generator" ]; then
    return 0
  fi
  if ! (cd "$root" && bun "$manifest_generator" --check >/dev/null 2>&1); then
    echo "dsh runtime manifest is out of date; re-run:" >&2
    echo "  (cd $root && bun $manifest_generator)" >&2
    return 1
  fi
  return 0
}

group_running() {
  local pgid="$1" pid state
  [ -n "$SELF_PGID" ] || return 1
  [[ "$pgid" =~ ^[1-9][0-9]*$ ]] && [ "$pgid" != "$SELF_PGID" ] || return 1
  while IFS= read -r pid; do
    state="$(ps -o stat= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
    [[ "$state" != Z* ]] && return 0
  done < <(pgrep -g "$pgid" 2>/dev/null || true)
  return 1
}

record_matches() {
  [ "$1" = "$2" ] || [[ "$1" == "$2"-* ]]
}

records_for_service() {
  local service="$1" label port pid pgid stamp
  [ -f "$PIDFILE" ] || return 0
  while IFS=$' \t' read -r label port pid pgid stamp; do
    [ -n "$label" ] || continue
    record_matches "$label" "$service" && printf '%s %s %s %s %s\n' "$label" "$port" "$pid" "$pgid" "$stamp"
  done < "$PIDFILE"
}

read_record() {
  local wanted="$1" label port pid pgid stamp
  RECORD_PORT=""
  RECORD_PID=""
  RECORD_PGID=""
  RECORD_STAMP=""
  [ -f "$PIDFILE" ] || return 1
  while IFS=$' \t' read -r label port pid pgid stamp; do
    [ "$label" = "$wanted" ] || continue
    RECORD_PORT="$port"
    RECORD_PID="$pid"
    RECORD_PGID="${pgid:-$(pgid_of "$pid")}"
    RECORD_STAMP="$stamp"
    return 0
  done < "$PIDFILE"
  return 1
}

cwd_of() {
  # Empty for processes we cannot inspect (not owned by us, already gone).
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1
}

# Best-effort identity check for "is pid $1 plausibly service $2 of THIS
# project". The command match alone is too loose: any `vite` process answers to
# it, including one another worktree started on the same port. The cwd narrows
# it to this project.
#
# The cwd probe must never be allowed to DISPROVE identity. It returns empty for
# processes we lack permission to inspect or that have already exited, and
# treating that as "foreign" would break stop/restart against a perfectly
# healthy service. When the probe is inconclusive we fall back to the command
# match, i.e. the pre-existing behaviour.
is_service_process() {
  local pid="$1" label="$2" command cwd expected
  # Per-bucket project root: records belonging to another worktree must be
  # judged against THEIR paths, not this script's $root. Without this, a
  # status/stop run from one worktree would classify every other worktree's
  # healthy processes as foreign and sweep their buckets out from under them.
  # SCOPE_ROOT is "" (unset) for the current root, "-" when the target bucket's
  # root is unknown, or an absolute path resolved from the registry.
  local root_="${SCOPE_ROOT:-$root}"
  local opencode_entry_="" opencode_dir_="" ellamaka_app_dir_="" desktop_dir_=""
  if [ "$root_" != "-" ]; then
    opencode_entry_="$root_/packages/opencode/src/index.ts"
    opencode_dir_="$root_/packages/opencode"
    ellamaka_app_dir_="$root_/packages/ellamaka-app"
    desktop_dir_="$root_/packages/ellamaka-desktop"
  fi
  command="$(ps -o command= -p "$pid" 2>/dev/null)"
  case "$label" in
    backend)
      # Suffix match, not absolute-prefix match: the argv records the path form
      # the STARTING shell had — /Users/... or /Volumes/... for the same
      # worktree — so an exact "$opencode_entry_" prefix can never match across
      # forms. Uniqueness within this worktree is the cwd check's job.
      [[ "$command" == *"packages/opencode/src/index.ts"* ]] || return 1
      expected="$opencode_dir_"
      ;;
    frontend)
      [[ "$command" == *"bun run dev"* || "$command" == *"vite"* ]] || return 1
      expected="$ellamaka_app_dir_"
      ;;
    tui)
      # The interactive tui/attach client execs from the caller's cwd, so
      # unlike backend/frontend there is no expected cwd — the engine entry
      # path in the command line is the identity. Suffix match for the same
      # reason as backend: argv may carry either path form.
      [[ "$command" == *"packages/opencode/src/index.ts"* ]] || return 1
      ;;
    desktop) [[ "$command" == *"electron-vite"* ]] || return 1 ;;
    desktop-sidecar)
      # utilityProcess.fork: an Electron Helper running the bundled sidecar as
      # a node.mojom.NodeService utility. cwd is inherited from the Electron
      # main process, which electron-vite starts in the desktop package dir.
      [[ "$command" == *"node.mojom.NodeService"* ]] || return 1
      expected="$desktop_dir_"
      ;;
    desktop-vite|desktop-devtools)
      [[ "$command" == *"electron-vite"* ]] || return 1
      expected="$desktop_dir_"
      ;;
    desktop-crashpad|desktop-crashpad-*)
      [[ "$command" == *crashpad* ]] || return 1
      expected="$desktop_dir_"
      ;;
    doc)
      [[ "$command" == *"scripts/scalar-doc.ts"* ]] || return 1
      expected="$root_"
      ;;
    *) return 1 ;;
  esac
  [ -n "${expected:-}" ] || return 0
  cwd="$(cwd_of "$pid")"
  [ -n "$cwd" ] || return 0
  # macOS resolves symlinked paths (/tmp -> /private/tmp) in lsof output while
  # the root may still be the symlinked form, so compare resolved paths.
  [ "$cwd" = "$expected" ] || [ "$(resolve_path "$cwd")" = "$(resolve_path "$expected")" ]
}

resolve_path() {
  # pwd -P resolves EVERY symlinked component (not just the final one): with
  # /Users/sam/coding -> /Volumes/U500G/coding, lsof reports a physical cwd
  # while $root stays in logical form, and a final-segment-only loop left both
  # sides unnormalized so every live instance was misjudged as foreign and
  # swept (pidfile + logs deleted) on the next status run.
  (cd "$1" 2>/dev/null && pwd -P)
}

record_is_current() {
  local label="$1" pid="$2" stamp="$3"
  # Identity first, stamp second: a matching stamp alone is meaningless (two
  # processes can start the same second; a foreign process can even inherit a
  # recycled pid). Every record — including desktop sidecars/vite/crashpads —
  # must answer "is this pid plausibly our service?" before anything else.
  is_service_process "$pid" "$label" || return 1
  if [ -n "$stamp" ]; then
    [ "$(process_stamp "$pid")" = "$stamp" ] || return 1
    return 0
  fi
  # No stamp (drift-fallback path): the command/cwd match above is the check.
  return 0
}

rewrite_records() {
  local mode="$1" value="$2" label port pid pgid stamp tmp
  mkdir -p "$DEV_DIR"
  tmp="$(mktemp "$PIDFILE.XXXXXX")"
  if [ -f "$PIDFILE" ]; then
    while IFS=$' \t' read -r label port pid pgid stamp; do
      [ -n "$label" ] || continue
      case "$mode" in
        label) record_matches "$label" "$value" && [ "$label" = "$value" ] && continue ;;
        service) record_matches "$label" "$value" && continue ;;
      esac
      printf '%s %s %s %s %s\n' "$label" "$port" "$pid" "$pgid" "$stamp" >> "$tmp"
    done < "$PIDFILE"
  fi
  if [ -s "$tmp" ]; then
    mv "$tmp" "$PIDFILE"
  else
    rm -f "$tmp" "$PIDFILE"
  fi
}

write_record() {
  local label="$1" port="$2" pid="$3" pgid="$4" stamp="${5:-}" line_label line_port line_pid line_pgid line_stamp tmp
  [ -n "$pgid" ] || pgid="$(pgid_of "$pid")"
  [ -n "$stamp" ] || stamp="$(process_stamp "$pid")"
  [[ "$pid" =~ ^[1-9][0-9]*$ && "$pgid" =~ ^[1-9][0-9]*$ ]] || {
    echo "cannot register $label: invalid pid or process group" >&2
    return 1
  }
  mkdir -p "$DEV_DIR"
  registry_update
  tmp="$(mktemp "$PIDFILE.XXXXXX")"
  if [ -f "$PIDFILE" ]; then
    while IFS=$' \t' read -r line_label line_port line_pid line_pgid line_stamp; do
      [ -n "$line_label" ] || continue
      [ "$line_label" = "$label" ] && continue
      printf '%s %s %s %s %s\n' "$line_label" "$line_port" "$line_pid" "$line_pgid" "$line_stamp" >> "$tmp"
    done < "$PIDFILE"
  fi
  printf '%s %s %s %s %s\n' "$label" "$port" "$pid" "$pgid" "$stamp" >> "$tmp"
  mv "$tmp" "$PIDFILE"
}

remove_service_records() {
  rewrite_records service "$1"
}

service_running() {
  local service="$1" label port pid pgid stamp
  while IFS=' ' read -r label port pid pgid stamp; do
    [ -n "$pgid" ] || pgid="$(pgid_of "$pid")"
    if record_is_current "$label" "$pid" "$stamp" && group_running "$pgid"; then
      return 0
    fi
    # Recorded PID may have drifted: `bun run dev` (the recorded parent) can
    # exit while its `vite` child keeps listening on the port. Trust the port:
    # if a process matching this service is still listening, the service is
    # alive — refresh the record so stop/restart target the real listener
    # instead of misreporting "not running" and orphaning the listener.
    if listener_matches_service "$label" "$port"; then
      write_record "$label" "$port" "$LISTENER_PID" "$LISTENER_PGID"
      return 0
    fi
  done < <(records_for_service "$service")
  return 1
}

service_has_records() {
  local service="$1" label port pid pgid stamp
  while IFS=' ' read -r label port pid pgid stamp; do
    return 0
  done < <(records_for_service "$service")
  return 1
}

# Refuse to start when a dev.sh-managed instance is already live, but tolerate
# a foreign listener on the port we want. Bumping past a foreign listener keeps
# worktrees from blocking each other and is safe because the chosen port is
# reported to the caller. Bumping past our own live instance is not: the
# pidfile holds one record per service, so the first copy would become
# unreachable while still holding its port.
require_stopped() {
  local service
  for service in "$@"; do
    if service_running "$service"; then
      echo "$service is already running; run '$self stop $service' first"
      return 1
    fi
    if service_has_records "$service"; then
      remove_service_records "$service"
      confirm_log_cleanup "clean up $service logs ($DEV_DIR)?" && cleanup_service_logs "$service"
    fi
  done
  return 0
}

# Like require_stopped, but a foreign listener on $2 only causes a bump instead
# of an abort, because the caller hands $2 to choose_free_port right after.
# Exit code 2 means "this worktree's own instance is already running" — the
# caller shows a status summary instead of starting a second copy.
require_own_instance_stopped() {
  local service="$1" port="$2"
  if service_running "$service"; then
    echo "$service is already running in this worktree"
    return 2
  fi
  if service_has_records "$service"; then
    remove_service_records "$service"
    confirm_log_cleanup "clean up $service logs ($DEV_DIR)?" && cleanup_service_logs "$service"
  fi
  if is_running "$port"; then
    echo "port :$port is held by a process outside dev.sh; picking another port"
  fi
  return 0
}

# Ports already handed out by choose_free_port during the current command.
# Nothing binds until start_backend/start_frontend run, so a plain lsof probe
# still reports a claimed port as free — without this bookkeeping two services
# asked for the same port would both accept it, and the second one to bind
# (vite, launched with --strictPort) would exit with "port already in use".
# Space-delimited with leading/trailing delimiters; bash 3.2 has no assoc arrays.
CLAIMED_PORTS=" "

claim_ports_reset() { CLAIMED_PORTS=" "; }

port_claimed() { [[ "$CLAIMED_PORTS" == *" $1 "* ]]; }

claim_port() { port_claimed "$1" || CLAIMED_PORTS="${CLAIMED_PORTS}$1 "; }

# Must be called directly, never inside $( ): SELECTED_PORT is set in the
# caller's shell, and command substitution would trap the assignment in a
# subshell. bash 3.2 has no `local -n`, so a nameref is not an option.
next_free_port() {
  local port="$1"
  while is_running "$port" || port_claimed "$port"; do port=$((port + 1)); done
  SELECTED_PORT="$port"
}

choose_free_port() {
  local name="$1" port="$2"
  next_free_port "$port"
  claim_port "$SELECTED_PORT"
  [ "$SELECTED_PORT" = "$port" ] && return 0
  if is_running "$port"; then
    echo "port :$port in use, auto-bumped $name → :$SELECTED_PORT"
  else
    echo "port :$port reserved by another service, auto-bumped $name → :$SELECTED_PORT"
  fi
}

# Desktop keeps 5173 fixed for electron-vite; the CDP port is whichever one
# `desktop --cdp-debug [port]` resolved (see scripts/lib/desktop-cdp.sh).
require_free_ports() {
  local port
  for port in "$@"; do
    [ "$port" = "-" ] && continue
    if is_running "$port"; then
      echo "port :$port is already in use; stop its owner first"
      return 1
    fi
  done
}

wait_for_group_exit() {
  local pgid="$1" i
  for i in $(seq 1 30); do
    group_running "$pgid" || return 0
    sleep 0.1
  done
  return 1
}

append_unique() {
  case " $PROCESS_GROUPS " in
    *" $1 "*) ;;
    *) PROCESS_GROUPS="${PROCESS_GROUPS:+$PROCESS_GROUPS }$1" ;;
  esac
}

# Startup-failure switch: when a start path tears a just-failed service down
# with stop_service, the service log is the only diagnostic evidence and the
# caller has just told the user to read it. With KEEP_LOGS=true, stop_service
# still kills stragglers and removes records, but keeps the logs and the
# bucket directory holding them. Set only via stop_keep_logs on failure paths.
KEEP_LOGS=false

# Ask before destroying a bucket's logs. Empty answer / EOF (= non-interactive)
# means clean; only an explicit "n" keeps them. The decision is cached for the
# whole command run: `stop all` walks four services and must ask once, not
# once per service.
LOG_CLEANUP=""

confirm_log_cleanup() {
  if [ -z "$LOG_CLEANUP" ]; then
    local answer=""
    printf '%s (Y/n) ' "$1"
    read -r answer || true
    case "$answer" in
      n|N|no|No|NO) LOG_CLEANUP=no ;;
      *) LOG_CLEANUP=yes ;;
    esac
  fi
  [ "$LOG_CLEANUP" = yes ]
}

has_logs() {
  [ -n "$(find "$1" -maxdepth 1 -name '*.log' -print -quit 2>/dev/null)" ]
}

# Failure-path teardown: same as stop_service, but always keeps the service
# logs (the caller has just told the user to read them) and leaves no
# registration behind — a service that never started successfully must not
# stay in the pidfile or the registry.
stop_keep_logs() {
  KEEP_LOGS=true
  stop_service "$1" || true
  KEEP_LOGS=false
  # A service that failed to start must not keep its registry entry: when the
  # teardown left no pidfile behind, this bucket has no live instance and the
  # registry line for it is a stale registration — drop it without asking.
  if [ ! -f "$PIDFILE" ]; then
    registry_remove "$DEV_SCOPE"
  fi
}

cleanup_service_logs() {
  # Startup-failure path: keep every log so the failure can be diagnosed.
  [ "$KEEP_LOGS" = true ] && return 0
  case "$1" in
    backend)
      rm -f "$BACKEND_LOG"
      if ! service_running desktop; then rm -f "$PLUGIN_DEBUG_LOG"; fi
      ;;
    frontend) rm -f "$FRONTEND_LOG" ;;
    doc) rm -f "$DOC_LOG" ;;
    desktop)
      rm -f "$DESKTOP_LOG" "$SIDECAR_LOG"
      if ! service_running backend; then rm -f "$PLUGIN_DEBUG_LOG"; fi
      ;;
  esac
}

plugin_debug_modules() {
  [ "$1" = "all" ] && return 0
  printf '%s' "$1"
}

stop_service() {
  local service="$1" label port pid pgid stamp failed=false
  local PROCESS_GROUPS=""

  while IFS=' ' read -r label port pid pgid stamp; do
    # Identity first: only kill process groups that actually belong to this
    # service. record_is_current answers "is this pid plausibly ours?" (command
    # + cwd + start stamp); a stale record whose pid/pgid was recycled by an
    # unrelated process must never be killed.
    if record_is_current "$label" "$pid" "$stamp"; then
      # Trust the live pid, not the recorded pgid: the process may have been
      # reparented or the record written before the group settled. Re-read the
      # current group and only kill it if it is still alive.
      pgid="$(pgid_of "$pid")"
      group_running "$pgid" && append_unique "$pgid"
    elif listener_matches_service "$label" "$port"; then
      # PID drifted (e.g. bun dead, vite child still listening) — kill the
      # real listener's process group so stop actually reclaims the port.
      append_unique "$LISTENER_PGID"
    fi
  done < <(records_for_service "$service")

  if [ -z "$PROCESS_GROUPS" ]; then
    if service_has_records "$service"; then remove_service_records "$service"; fi
    if [ "$KEEP_LOGS" = true ]; then
      # Startup-failure path: nothing to kill — leave the log the caller just
      # pointed the user at, and do not print a misleading "no X running".
      return 0
    fi
    # Print "logs kept" only when THIS call is the one that asked the user;
    # with the batch-cached answer the stop-all preamble already printed it.
    local asked_new=""
    [ -z "$LOG_CLEANUP" ] && asked_new=1
    if confirm_log_cleanup "clean up $service logs ($DEV_DIR)?"; then
      cleanup_service_logs "$service"
    else
      [ -n "$asked_new" ] && echo "logs kept: $DEV_DIR"
    fi
    echo "stop: no $service running"
    return 0
  fi

  for pgid in $PROCESS_GROUPS; do
    echo "stopping $service process group $pgid..."
    kill -TERM -"$pgid" 2>/dev/null || true
  done

  for pgid in $PROCESS_GROUPS; do
    wait_for_group_exit "$pgid" && continue
    echo "forcing $service process group $pgid..."
    kill -KILL -"$pgid" 2>/dev/null || true
    wait_for_group_exit "$pgid" || failed=true
  done

  if $failed; then
    echo "stop: $service still has live processes; pidfile was preserved" >&2
    return 1
  fi

  remove_service_records "$service"
  local keep=false
  if [ "$KEEP_LOGS" = true ]; then
    # Startup-failure path: keep the logs unconditionally and silently —
    # the caller has just told the user where they are.
    keep=true
  else
    # Print "logs kept" only when THIS call is the one that asked the user;
    # with the batch-cached answer the stop-all preamble already printed it.
    local asked_new=""
    [ -z "$LOG_CLEANUP" ] && asked_new=1
    if confirm_log_cleanup "clean up $service logs ($DEV_DIR)?"; then
      cleanup_service_logs "$service"
    else
      [ -n "$asked_new" ] && echo "logs kept: $DEV_DIR"
      keep=true
    fi
  fi
  if $keep; then
    # Logs survive in the bucket dir: do not let sweep_bucket rm -rf it.
    return 0
  fi
  # The stop may have taken the bucket's last live record: drop an empty
  # pidfile, its log leftovers, the bucket dir, and the registry entry too,
  # instead of waiting for some future status to sweep them.
  sweep_bucket "$DEV_DIR" "$DEV_SCOPE"
  echo "stopped $service"
}

start_process() {
  local service="$1" port="$2" log="$3" dir="$4"
  shift 4
  mkdir -p "$(dirname "$log")"
  (
    cd "$dir" || exit 1
    exec perl -e 'use POSIX; POSIX::setsid(); exec @ARGV' nohup "$@"
  ) < /dev/null > "$log" 2>&1 &
  local pid=$! pgid attempt
  for attempt in $(seq 1 10); do
    pgid="$(pgid_of "$pid")"
    if [ -n "$pgid" ] && [ "$pgid" = "$pid" ]; then
      break
    fi
    sleep 0.1
  done

  if [ "$pgid" != "$pid" ]; then
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "failed to start $service process (process died immediately); see $log" >&2
    else
      echo "failed to isolate $service process" >&2
      kill -TERM "$pid" 2>/dev/null || true
    fi
    return 1
  fi
  write_record "$service" "$port" "$pid" "$pgid"
}

start_backend() {
  local port="$1" debug="$2" debug_modules="$3" preload="$4"
  shift 4
  local plugin_modules=""
  local -a env_args=(WOPAL_DEV=1 WOPAL_DEBUG_LOG_DIR="$DEV_DIR" ELLAMAKA_MODELS_FALLBACK_PATH="$root/.ci/models.json")
  # Official rc.1 packages resolve their harness home through $DSH_HOME
  # directly (e.g. dsh-agent-presets' user preset root), bypassing every
  # ctx/config seam the integration owns. Point it at the official-layout
  # home so those resolutions land inside $WOPAL_HOME/dsh/home (A1 layout
  # alignment) and never touch ~/.dsh.
  env_args+=(DSH_HOME="${WOPAL_HOME:-$HOME/.wopal}/dsh/home")
  local -a args=(serve --port "$port" --print-logs)
  if [ "$debug" = true ]; then
    plugin_modules="$(plugin_debug_modules "$debug_modules")"
    args+=(--log-level DEBUG)
    env_args+=(WOPAL_PLUGIN_LOG_LEVEL=debug WOPAL_PLUGIN_LOG_MODULES="$plugin_modules" WOPAL_PLUGIN_LOG_FILE="$PLUGIN_DEBUG_LOG")
  else
    args+=(--log-level INFO)
  fi
  args+=("$@")
  [ -f "$preload" ] || { echo "missing OpenTUI preload: $preload"; return 1; }
  start_process backend "$port" "$BACKEND_LOG" "$opencode_dir" env "${env_args[@]}" bun --preload "$dsh_diagnostic_preload" --preload "$preload" "$opencode_entry" "${args[@]}"
}

start_frontend() {
  local port="$1" backend_port="$2"
  [ -d "$ellamaka_app_dir" ] || { echo "missing Ellamaka Workbench: $ellamaka_app_dir"; return 1; }
  # The Vite dev server proxies `/dsh` onto the backend origin. Its built-in
  # fallback is the standalone-serve default (4097); point the proxy chain at
  # the backend this worktree actually started while the SDK client uses
  # VITE_ELLAMAKA_SERVER_PORT directly.
  start_process frontend "$port" "$FRONTEND_LOG" "$ellamaka_app_dir" env VITE_ELLAMAKA_SERVER_PORT="$backend_port" ELLAMAKA_DSH_PROXY_TARGET="http://127.0.0.1:$backend_port" bun run dev -- --host 127.0.0.1 --port "$port" --strictPort
}

# Scalar API reference. Optional: `serve --with-doc` only. It generates the
# OpenAPI spec from source at startup and proxies API calls to the backend
# this worktree actually started.
start_doc() {
  local port="$1" backend_port="$2"
  start_process doc "$port" "$DOC_LOG" "$root" env SCALAR_PORT="$port" SCALAR_API="http://127.0.0.1:$backend_port" bun run scripts/scalar-doc.ts --no-open
}

wait_doc() {
  local port="$1" i
  for i in $(seq 1 20); do
    curl -sf --max-time 1 "http://127.0.0.1:$port/api/doc.json" >/dev/null 2>&1 && return 0
    sleep 0.25
  done
  return 1
}

listener_pid() {
  lsof -nP -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null | { IFS= read -r pid || true; printf '%s' "$pid"; }
}

record_listener() {
  local label="$1" port="$2" pid pgid
  pid="$(listener_pid "$port")"
  [ -n "$pid" ] || return 1
  # Never ledger a foreign listener: port 14013 belongs to whoever grabbed it
  # (it was WeChat once). If the process does not match this service's
  # command/cwd, refuse to write the record instead of making it unkillable.
  is_service_process "$pid" "$label" || return 1
  pgid="$(pgid_of "$pid")"
  write_record "$label" "$port" "$pid" "$pgid"
}

# Port-based fallback for drifted records: the recorded PID (e.g. `bun run dev`)
# may be gone while a child process (`vite`) is still listening on the port.
# Finds the actual listener on $2 and confirms it belongs to service $1 via
# record_is_current's command check. Sets LISTENER_PID / LISTENER_PGID on match.
listener_matches_service() {
  LISTENER_PID=""
  LISTENER_PGID=""
  local label="$1" port="$2" pid pgid
  [ "$port" != "-" ] || return 1
  pid="$(listener_pid "$port")"
  [ -n "$pid" ] || return 1
  record_is_current "$label" "$pid" "" || return 1
  pgid="$(pgid_of "$pid")"
  [ -n "$pgid" ] || return 1
  LISTENER_PID="$pid"
  LISTENER_PGID="$pgid"
  return 0
}

record_crashpads() {
  local pid pgid
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    pgid="$(pgid_of "$pid")"
    [ -n "$pgid" ] || continue
    # Same rule as record_listener: only ledger crashpads whose cwd/command
    # identify them as ours; a same-second foreign crashpad must not ride in.
    is_service_process "$pid" "desktop-crashpad" || continue
    write_record "desktop-crashpad-$pid" - "$pid" "$pgid"
  done < <(pgrep -f 'ai\.ellamaka\.desktop\.local/Crashpad' 2>/dev/null || true)
}

cmd_stop() {
  local target="${1:-all}" failed=false
  case "$target" in
    backend|frontend|desktop|doc|tui|all|--everywhere) ;;
    -h|--help)
      cat <<EOF
Usage: $self stop [target] [--everywhere]

Targets:
  backend    Stop only the backend server (keep Workbench alive)
  frontend   Stop only the Workbench dev server (keep backend alive)
  desktop    Stop only the Electron desktop app (keep backend/Workbench alive)
  doc        Stop only the Scalar API reference (started with serve --with-doc)
  tui        Stop a registered foreground tui/attach client of this worktree
  all        Stop all dev instances in THIS worktree (default)

--everywhere
             Stop dev instances in every worktree registered in the space.
             With a target (e.g. "stop backend --everywhere") only that
             service is stopped in each worktree.
EOF
      return 0
      ;;
    *) target="all" ;;
  esac

  # --everywhere may appear in any position.
  local args=() t everywhere=false
  for t in "$target" "$@"; do
    if [ "$t" = "--everywhere" ]; then everywhere=true; else args+=("$t"); fi
  done
  target="${args[0]:-all}"

  if $everywhere; then
    stop_everywhere "$target"
    return
  fi

  case "$target" in
    backend|frontend|desktop|doc|tui) stop_service "$target" ;;
    all)
      # Ask once up front for the whole batch: per-service prompts inside
      # stop_service would fire once per running service.
      LOG_CLEANUP=""
      if has_logs "$DEV_DIR"; then
        confirm_log_cleanup "clean up dev logs ($DEV_DIR)?" || echo "logs kept: $DEV_DIR"
      else
        LOG_CLEANUP=yes
      fi
      stop_service frontend || failed=true
      stop_service doc || failed=true
      stop_service desktop || failed=true
      stop_service backend || failed=true
      stop_service tui || failed=true
      if $failed; then return 1; fi
      ;;
  esac
}

# Stop matching services in every registered worktree bucket, not just this
# one. Walks the ledger of scope directories, kills each live record's process
# group, then sweeps dead records. Scoped records stay readable even when this
# worktree's own scope differs.
stop_everywhere() {
  local target="${1:-all}" dir scope label port pid pgid stamp service failed=false shown_root
  local tmp saved_scope_root
  for dir in "$LOGDIR"/dev/*/; do
    [ -d "$dir" ] || continue
    scope="$(basename "$dir")"
    if shown_root="$(registry_lookup "$scope")" && [ -d "$shown_root" ]; then
      echo "== $shown_root =="
    else
      echo "== [$scope] =="
    fi
    local pidfile="$dir/ellamaka-dev.pid"
    [ -f "$pidfile" ] || { echo "   (no instances)"; continue; }
    # Validate this bucket's records against its OWN project root, so a live
    # instance in a sibling worktree is recognised and only it is killed.
    saved_scope_root="$SCOPE_ROOT"
    SCOPE_ROOT="$(registry_lookup "$scope")"
    [ -n "$SCOPE_ROOT" ] || SCOPE_ROOT="-"
    while IFS=$' \t' read -r label port pid pgid stamp; do
      [ -n "$label" ] || continue
      service="${label%%-*}"
      case "$service" in
        backend|frontend|desktop|doc|tui) ;;
        *) continue ;;
      esac
      # Respect the requested target; crashpad/sidecar/vite sub-records ride
      # along with their parent service via prefix matching.
      case "$target" in
        all) ;;
        backend) [ "$service" = backend ] || continue ;;
        frontend) [ "$service" = frontend ] || continue ;;
        desktop) [ "$service" = desktop ] || continue ;;
        doc) [ "$service" = doc ] || continue ;;
        tui) [ "$service" = tui ] || continue ;;
      esac
      # Identity check BEFORE killing, mirroring stop_service: a recycled
      # pid/pgid in a stale record must not translate into killing an
      # unrelated process. Read the live pgid from the pid, not the record.
      if record_is_current "$label" "$pid" "$stamp"; then
        pgid="$(pgid_of "$pid")"
        if [[ "$pgid" =~ ^[1-9][0-9]*$ ]] && group_running "$pgid"; then
          echo "   stopping $label (pid $pid, port $port)"
          kill -TERM -"$pgid" 2>/dev/null || true
        fi
      fi
    done < "$pidfile"
    SCOPE_ROOT="$saved_scope_root"
    sweep_bucket "$dir" "$scope"
  done
  echo
  echo "all instances stopped (run any worktree's 'dev.sh status' to confirm)"
}

# Shared interactive log injection for the `tui` and `attach` entries. The
# engine no longer promotes the dev channel implicitly (D-09), so both paths
# inject the default level explicitly; `--debug` additionally opens the plugin
# debug channel. Both call sites expand this one construction so the two paths
# cannot drift apart.
interactive_log_injection() {
  INTERACTIVE_LOG_ARGS=(--log-level DEBUG)
  INTERACTIVE_LOG_ENV=()
  if [ "$1" = true ]; then
    local modules
    modules="$(plugin_debug_modules "$2")"
    INTERACTIVE_LOG_ENV+=(WOPAL_PLUGIN_LOG_LEVEL=debug WOPAL_PLUGIN_LOG_MODULES="$modules" WOPAL_PLUGIN_LOG_FILE="$PLUGIN_DEBUG_LOG")
  fi
}

cmd_tui() {
  local attach=false PORT=4096 APP_PORT=3000 debug=false debug_modules="all" ns=false passthrough=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --) shift; passthrough+=("$@"); break ;;
      -a|--attach) attach=true; shift ;;
      --port) PORT="$2"; shift 2 ;;
      --app-port) APP_PORT="$2"; shift 2 ;;
      --debug)
        debug=true
        [[ $# -gt 1 && ! "$2" =~ ^- ]] && { debug_modules="$2"; shift 2; } || { debug_modules="all"; shift; }
        ;;
      -ns) ns=true; shift ;;
      -h|--help) usage ;;
      *) passthrough+=("$1"); shift ;;
    esac
  done

  # W-04: the TUI boots the dsh runtime in-process; gate the manifest first.
  require_dsh_manifest_fresh || return 1

  local ns_arg=()
  $ns && ns_arg=(--disable-wopalspace)

  if $attach; then
    mkdir -p "$DEV_DIR"
    local caller_pwd="$(pwd)" attach_env=(WOPAL_DEV=1 WOPAL_DEBUG_LOG_DIR="$DEV_DIR" ELLAMAKA_MODELS_FALLBACK_PATH="$root/.ci/models.json") attach_args=()
    interactive_log_injection "$debug" "$debug_modules"
    attach_env+=("${INTERACTIVE_LOG_ENV[@]}")
    attach_args+=("${INTERACTIVE_LOG_ARGS[@]}")

    if read_record backend && service_running backend && backend_healthy "$RECORD_PORT"; then
      echo "attaching to running server :$RECORD_PORT"
      if ! read_record frontend || ! service_running frontend; then
        claim_ports_reset
        choose_free_port workbench "$APP_PORT"; APP_PORT="$SELECTED_PORT"
        start_frontend "$APP_PORT" "$RECORD_PORT" || { echo "workbench failed to start; see $FRONTEND_LOG"; return 1; }
        echo "  workbench :$APP_PORT"
      fi
      cd "$opencode_dir"
      write_record tui - "$$" "$(pgid_of "$$")"
      exec env "${attach_env[@]}" bun --preload "$dsh_diagnostic_preload" --preload "$opencode_preload" "$opencode_entry" "${attach_args[@]}" "${ns_arg[@]}" attach "http://localhost:$RECORD_PORT" --dir "$caller_pwd"
    fi

    if ! require_own_instance_stopped backend "$PORT" || ! require_own_instance_stopped frontend "$APP_PORT"; then
      echo
      cmd_status
      echo
      echo "  → restart them: $self restart    ·    stop them: $self stop all"
      return 0
    fi
    claim_ports_reset
    choose_free_port backend "$PORT"; PORT="$SELECTED_PORT"
    choose_free_port workbench "$APP_PORT"; APP_PORT="$SELECTED_PORT"
    start_backend "$PORT" "$debug" "$debug_modules" "$opencode_preload" "${passthrough[@]}" || return 1
    if ! wait_backend "$PORT"; then
      echo "backend failed to start; see $BACKEND_LOG"
      stop_keep_logs backend
      return 1
    fi
    start_frontend "$APP_PORT" "$PORT" || { stop_keep_logs backend; return 1; }
    echo "  backend :$PORT, workbench :$APP_PORT"
    echo "  → $(dev_entry_url "$APP_PORT" "$PORT")"
    cd "$opencode_dir"
    write_record tui - "$$" "$(pgid_of "$$")"
    exec env "${attach_env[@]}" bun --preload "$dsh_diagnostic_preload" --preload "$opencode_preload" "$opencode_entry" "${attach_args[@]}" "${ns_arg[@]}" attach "http://localhost:$PORT" --dir "$caller_pwd"
  fi

  mkdir -p "$DEV_DIR"
  local caller_pwd="$(pwd)" tui_env=(WOPAL_DEV=1 WOPAL_DEBUG_LOG_DIR="$DEV_DIR" ELLAMAKA_MODELS_FALLBACK_PATH="$root/.ci/models.json") tui_args=()
  interactive_log_injection "$debug" "$debug_modules"
  tui_env+=("${INTERACTIVE_LOG_ENV[@]}")
  tui_args+=("${INTERACTIVE_LOG_ARGS[@]}")
  if $debug; then
    echo "debug enabled (modules: $debug_modules)"
    echo "  plugin log: $PLUGIN_DEBUG_LOG"
    echo "watch: tail -f $PLUGIN_DEBUG_LOG"
  fi
  cd "$caller_pwd"
  write_record tui - "$$" "$(pgid_of "$$")"
  exec env "${tui_env[@]}" bun --preload "$dsh_diagnostic_preload" --preload "$opencode_preload" "$opencode_entry" "${tui_args[@]}" "${ns_arg[@]}" "${passthrough[@]}"
}

cmd_serve() {
  local PORT=4096 APP_PORT=3000 debug=false debug_modules="all" backend_only=false cdp_debug=false with_doc=false passthrough=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --) shift; passthrough+=("$@"); break ;;
      --port) PORT="$2"; shift 2 ;;
      --app-port) APP_PORT="$2"; shift 2 ;;
      --debug)
        debug=true
        [[ $# -gt 1 && ! "$2" =~ ^- ]] && { debug_modules="$2"; shift 2; } || { debug_modules="all"; shift; }
        ;;
      --backend-only) backend_only=true; shift ;;
      --cdp-debug) cdp_debug=true; shift ;;
      --with-doc) with_doc=true; shift ;;
      -h|--help) usage ;;
      *) passthrough+=("$1"); shift ;;
    esac
  done

  # W-04: serve boots the dsh runtime in-process; gate the manifest first.
  require_dsh_manifest_fresh || return 1

  if $backend_only; then
    if ! require_own_instance_stopped backend "$PORT"; then
      echo
      cmd_status
      return 0
    fi
  else
    # Same-worktree instance already serving? Show where, then stop.
    if ! require_own_instance_stopped backend "$PORT" || ! require_own_instance_stopped frontend "$APP_PORT"; then
      echo
      cmd_status
      echo
      echo "  → restart them: $self restart    ·    stop them: $self stop all"
      return 0
    fi
  fi
  claim_ports_reset
  choose_free_port backend "$PORT"; PORT="$SELECTED_PORT"
  if ! $backend_only; then
    choose_free_port workbench "$APP_PORT"; APP_PORT="$SELECTED_PORT"
  fi

  mkdir -p "$DEV_DIR"
  $debug && echo "debug: modules=$debug_modules"
  start_backend "$PORT" "$debug" "$debug_modules" "$opencode_preload" "${passthrough[@]}" || return 1
  if ! wait_backend "$PORT"; then
    report_backend_failure
    stop_keep_logs backend
    return 1
  fi
  if $backend_only; then
    echo "  backend :$PORT (backend-only)"
    echo "  pidfile $(space_rel_path "$PIDFILE")"
    echo "  logs    $(space_rel_path "$BACKEND_LOG")"
    if $with_doc; then
      choose_free_port doc 4100
      local doc_port="$SELECTED_PORT"
      if start_doc "$doc_port" "$PORT" && wait_doc "$doc_port"; then
        echo "  doc     :$doc_port → http://127.0.0.1:$doc_port"
      else
        echo "  ⚠  doc failed to start; see $(space_rel_path "$DOC_LOG")"
        stop_keep_logs doc
      fi
    fi
    return 0
  fi

  start_frontend "$APP_PORT" "$PORT" || { stop_keep_logs backend; return 1; }
  echo "  backend :$PORT, workbench :$APP_PORT"
  echo "  pidfile $(space_rel_path "$PIDFILE")"
  echo "  logs    $(space_rel_path "$BACKEND_LOG") / $(space_rel_path "$FRONTEND_LOG")"
  echo "  → $(dev_entry_url "$APP_PORT" "$PORT")"
  if $with_doc; then
    choose_free_port doc 4100
    local doc_port="$SELECTED_PORT"
    if start_doc "$doc_port" "$PORT" && wait_doc "$doc_port"; then
      echo "  doc     :$doc_port → http://127.0.0.1:$doc_port"
    else
      echo "  ⚠  doc failed to start; see $(space_rel_path "$DOC_LOG")"
      stop_keep_logs doc
    fi
  fi

  if $cdp_debug; then
    if is_running 9222; then
      echo "  ⚠  --cdp-debug: port 9222 already in use; skipping browser launch"
    else
      echo "  --cdp-debug: launching Chrome with CDP on 9222..."
      "$root/../../scripts/chrome_remote" "http://127.0.0.1:$APP_PORT/workbench" || echo "  ⚠  failed to launch Chrome"
    fi
  fi
}

cmd_restart() {
  local target="${1:-all}"
  case "$target" in
    backend|frontend|doc|all) ;;
    -h|--help|"")
      cat <<EOF
Usage: $self restart [target]

Targets:
  backend    Restart only the backend server (keep Workbench alive)
  frontend   Restart only the Workbench dev server (keep backend alive)
  doc        Restart only the Scalar API reference (keep backend/Workbench alive)
  all        Restart everything that is running (default)

Note: desktop is not supported here. Use "stop desktop && dev.sh desktop" instead.
EOF
      return 0
      ;;
    desktop) echo "restart: desktop not supported (use 'stop desktop && $self desktop')"; return 1 ;;
    tui) echo "restart: tui not supported (use 'stop tui && $self tui')"; return 1 ;;
    *) echo "Unknown restart target: $target (expected: backend|frontend|doc|all)"; return 1 ;;
  esac

  case "$target" in
    backend)
      read_record backend && service_running backend || { echo "restart: backend not running"; return 1; }
      local backend_port="$RECORD_PORT"
      stop_service backend || return 1
      # Re-pick rather than reuse: the port may have been taken during the
      # restart, and vite/ellamaka both bind with strictPort semantics.
      claim_ports_reset
      choose_free_port backend "$backend_port"; local new_backend_port="$SELECTED_PORT"
      start_backend "$new_backend_port" false all "$opencode_preload" || return 1
      wait_backend "$new_backend_port" || { echo "restart: backend failed to start; see $BACKEND_LOG"; return 1; }
      echo "  backend :$new_backend_port restarted"
      if [ "$new_backend_port" != "$backend_port" ] && service_running frontend; then
        echo "  ⚠  backend moved :$backend_port → :$new_backend_port"
        echo "     the workbench still points at :$backend_port; run '$self restart frontend' to rebind it"
      fi
      ;;
    frontend)
      read_record frontend && service_running frontend || { echo "restart: frontend not running"; return 1; }
      local frontend_port="$RECORD_PORT"
      read_record backend && service_running backend || { echo "restart: backend not running"; return 1; }
      local frontend_backend_port="$RECORD_PORT"
      stop_service frontend || return 1
      claim_ports_reset
      claim_port "$frontend_backend_port"
      choose_free_port workbench "$frontend_port"; local new_frontend_port="$SELECTED_PORT"
      start_frontend "$new_frontend_port" "$frontend_backend_port" || return 1
      echo "  workbench :$new_frontend_port restarted  → $(dev_entry_url "$new_frontend_port" "$frontend_backend_port")"
      ;;
    doc)
      read_record doc && service_running doc || { echo "restart: doc not running"; return 1; }
      local doc_old_port="$RECORD_PORT"
      read_record backend && service_running backend || { echo "restart: backend not running"; return 1; }
      local doc_backend_port="$RECORD_PORT"
      stop_service doc || return 1
      claim_ports_reset
      claim_port "$doc_backend_port"
      choose_free_port doc "$doc_old_port"; local new_doc_port="$SELECTED_PORT"
      start_doc "$new_doc_port" "$doc_backend_port" && wait_doc "$new_doc_port" || return 1
      echo "  doc :$new_doc_port restarted → http://127.0.0.1:$new_doc_port"
      ;;
    all)
      local restart_backend=false restart_frontend=false restart_doc=false backend_port="" frontend_port="" doc_port=""
      if read_record backend && service_running backend; then restart_backend=true; backend_port="$RECORD_PORT"; fi
      if read_record frontend && service_running frontend; then restart_frontend=true; frontend_port="$RECORD_PORT"; fi
      if read_record doc && service_running doc; then restart_doc=true; doc_port="$RECORD_PORT"; fi
      $restart_backend || $restart_frontend || $restart_doc || { echo "restart: no dev instance running"; return 1; }
      if $restart_frontend; then stop_service frontend || return 1; fi
      if $restart_doc; then stop_service doc || return 1; fi
      if $restart_backend; then stop_service backend || return 1; fi
      claim_ports_reset
      if $restart_backend; then
        choose_free_port backend "$backend_port"; backend_port="$SELECTED_PORT"
        start_backend "$backend_port" false all "$opencode_preload" || return 1
        wait_backend "$backend_port" || { echo "restart: backend failed to start; see $BACKEND_LOG"; return 1; }
        echo "  backend :$backend_port restarted"
      fi
      if $restart_frontend; then
        $restart_backend || { echo "restart: backend not running"; return 1; }
        # The workbench bakes its backend port in at start, so it always
        # rebinds to the backend port resolved above, bumped or not.
        claim_port "$backend_port"
        choose_free_port workbench "$frontend_port"; frontend_port="$SELECTED_PORT"
        start_frontend "$frontend_port" "$backend_port" || return 1
        echo "  workbench :$frontend_port restarted  → $(dev_entry_url "$frontend_port" "$backend_port")"
      fi
      if $restart_doc; then
        $restart_backend || { echo "restart: backend not running"; return 1; }
        claim_port "$backend_port"
        choose_free_port doc "$doc_port"; doc_port="$SELECTED_PORT"
        start_doc "$doc_port" "$backend_port" && wait_doc "$doc_port" || return 1
        echo "  doc :$doc_port restarted → http://127.0.0.1:$doc_port"
      fi
      echo "restarted dev services"
      ;;
  esac
}

ensure_desktop_pnpm_resources() {
  local desktop_dir="$1"
  echo "==> Copying bundled pnpm..."
  (cd "$desktop_dir" && bun ./scripts/copy-pnpm.ts)
}

electron_binary_ready() {
  local electron_dir="$1" exec_rel pkg_ver dist_ver
  [ -f "$electron_dir/path.txt" ] || return 1
  [ -f "$electron_dir/dist/version" ] || return 1
  [ -f "$electron_dir/package.json" ] || return 1
  exec_rel="$(tr -d '\r\n' < "$electron_dir/path.txt")"
  [ -n "$exec_rel" ] || return 1
  [ -x "$electron_dir/dist/$exec_rel" ] || return 1
  pkg_ver="$(node -p "require(process.argv[1]).version.replace(/^v/, '')" "$electron_dir/package.json" 2>/dev/null)" || return 1
  dist_ver="$(tr -d '\r\n' < "$electron_dir/dist/version" | sed 's/^v//')"
  [ -n "$dist_ver" ] || return 1
  [ "$dist_ver" = "$pkg_ver" ] || return 1
  return 0
}

ensure_electron_binary() {
  local desktop_dir="$1" root_dir="$2" space_dir="$3" electron_dir="" candidate
  if [ -n "${ELECTRON_EXEC_PATH:-}" ]; then
    if [ -x "$ELECTRON_EXEC_PATH" ]; then return 0; fi
    echo "error: ELECTRON_EXEC_PATH is not executable: $ELECTRON_EXEC_PATH" >&2
    return 1
  fi
  for candidate in "$desktop_dir/node_modules/electron" "$root_dir/node_modules/electron" "$space_dir/node_modules/electron"; do
    if [ -f "$candidate/package.json" ]; then
      electron_dir="$candidate"
      break
    fi
  done
  if [ -z "$electron_dir" ] || [ ! -f "$electron_dir/install.js" ]; then
    echo "error: electron package not found; run 'bun install --frozen-lockfile' first" >&2
    return 1
  fi
  if electron_binary_ready "$electron_dir"; then return 0; fi
  echo "==> Installing Electron binary (uses local cache when available)..."
  if ! node "$electron_dir/install.js"; then
    echo "error: failed to install Electron binary via $electron_dir/install.js" >&2
    return 1
  fi
  if ! electron_binary_ready "$electron_dir"; then
    echo "error: Electron binary is still incomplete after running $electron_dir/install.js" >&2
    return 1
  fi
}

desktop_log_state() {
  local log_path="$1"
  [ -f "$log_path" ] || { echo "pending"; return 0; }
  if grep -qE "error during start dev server and electron app" "$log_path" 2>/dev/null; then
    echo "failed"
  elif grep -v "awaiting server ready" "$log_path" 2>/dev/null | grep -qE "(^|[^[:alnum:]])server ready($|[^[:alnum:]])"; then
    echo "ready"
  else
    echo "pending"
  fi
}

detect_desktop_sidecar_port() {
  local desktop_pid="$1" reserved_ports="$2" child_pids="" port=""
  child_pids="$(pgrep -P "$desktop_pid" 2>/dev/null | tr '\n' ',' | sed 's/,$//' || true)"
  [ -n "$child_pids" ] || return 0
  port="$(lsof -nP -a -p "$child_pids" -iTCP -sTCP:LISTEN 2>/dev/null | awk '/127\.0\.0\.1:|\[::1\]:/ {print $9}' | grep -vE ":($reserved_ports)$" | head -1 | sed 's/.*://' || true)"
  if [[ "$port" =~ ^[1-9][0-9]*$ ]]; then
    echo "$port"
  fi
}

cmd_desktop() {
  local CHANNEL="local" debug=false debug_modules="all" rebuild=false cdp_debug=false cdp_port=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --debug)
        debug=true
        [[ $# -gt 1 && ! "$2" =~ ^- ]] && { debug_modules="$2"; shift 2; } || { debug_modules="all"; shift; }
        ;;
      --rebuild) rebuild=true; shift ;;
      --cdp-debug)
        cdp_debug=true
        if [[ $# -gt 1 && "$2" =~ ^[0-9]+$ ]]; then
          cdp_port="$(desktop_cdp_resolve_port "$2")"
          shift 2
        else
          cdp_port="$(desktop_cdp_resolve_port)"
          shift
        fi
        ;;
      -h|--help) usage ;;
      *) echo "Unknown option: $1"; usage ;;
    esac
  done

  local DESKTOP_DIR="$root/packages/ellamaka-desktop"
  # 5173 (electron-vite) is always required; the selected CDP port only
  # when --cdp-debug. A caller may have another browser on the default 9222.
  local -a free_ports=(5173)
  $cdp_debug && free_ports+=("$cdp_port")

  require_stopped desktop || return 1
  require_free_ports "${free_ports[@]}" || return 1
  local desktop_sidecar_port="${ELLAMAKA_PORT:-4097}"
  choose_free_port desktop-sidecar "$desktop_sidecar_port"
  desktop_sidecar_port="$SELECTED_PORT"
  export ELLAMAKA_CHANNEL="$CHANNEL"
  echo "🖥  Starting Desktop (channel: $CHANNEL)..."
  if $rebuild; then
    echo "==> Rebuilding sidecar (packages/opencode)..."
    if [ -z "${ELLAMAKA_VERSION:-}" ]; then
      export ELLAMAKA_VERSION="$(resolve_build_version "ellamaka-desktop" "$CHANNEL" "$root")"
    fi
    echo "==> Sidecar version: $ELLAMAKA_VERSION"
    (cd "$opencode_dir" && bun ../ellamaka-release/src/cli/build-node.ts)
    echo "==> Copying icons..."
    (cd "$DESKTOP_DIR" && bun ./scripts/copy-icons.ts "$CHANNEL")
  else
    echo "==> Skipping sidecar build (use --rebuild to force)"
  fi

  mkdir -p "$DEV_DIR"
  local plugin_modules=""
  local -a desktop_env=(ELLAMAKA_DESKTOP_DEV=1 ELLAMAKA_LOG_LEVEL="$($debug && echo DEBUG || echo INFO)" WOPAL_DEBUG_LOG_DIR="$DEV_DIR" WOPAL_DEV=1 ELLAMAKA_PORT="$desktop_sidecar_port" ELLAMAKA_DSH_PROXY_TARGET="http://127.0.0.1:$desktop_sidecar_port")
  # The sidecar's dshmarket install worker re-launches this command for
  # `dsh plugin` installs (Bun installer). Point it at the worktree CLI
  # entry run via bun — no engine build required; the sidecar falls back to
  # <WOPAL_HOME>/bin/ellamaka when unset.
  if [ -f "$root/packages/opencode/src/index.ts" ]; then
    desktop_env+=(ELLAMAKA_DSH_INSTALL_COMMAND="bun $root/packages/opencode/src/index.ts")
  fi
  if $cdp_debug; then
    # Single source of truth: the same resolved port is written to the
    # environment that Electron reads, so the free-port check and the bind
    # cannot drift apart.
    while IFS= read -r line; do
      [ -n "$line" ] && desktop_env+=("$line")
    done < <(desktop_cdp_env_flags "$cdp_port")
  fi
  if [ -n "$WOPAL_HOME" ]; then
    desktop_env+=(WOPAL_HOME="$WOPAL_HOME")
    echo "📌 Using Custom WOPAL_HOME: ${WOPAL_HOME}"
  fi
  if $debug; then
    plugin_modules="$(plugin_debug_modules "$debug_modules")"
    desktop_env+=(WOPAL_PLUGIN_LOG_LEVEL=debug WOPAL_PLUGIN_LOG_FILE="$PLUGIN_DEBUG_LOG" WOPAL_PLUGIN_LOG_MODULES="$plugin_modules")
    echo "debug: modules=$debug_modules"
  fi

  local electron_vite_bin=""
  if [ -f "$DESKTOP_DIR/node_modules/.bin/electron-vite" ]; then
    electron_vite_bin="./node_modules/.bin/electron-vite"
  elif [ -f "$root/node_modules/.bin/electron-vite" ]; then
    electron_vite_bin="$root/node_modules/.bin/electron-vite"
  elif [ -f "$space/node_modules/.bin/electron-vite" ]; then
    electron_vite_bin="$space/node_modules/.bin/electron-vite"
  fi

  ensure_desktop_pnpm_resources "$DESKTOP_DIR" || return 1
  ensure_electron_binary "$DESKTOP_DIR" "$root" "$space" || return 1

  echo "==> Starting Electron (background)..."
  if [ -n "$electron_vite_bin" ]; then
    start_process desktop - "$DESKTOP_LOG" "$DESKTOP_DIR" env "${desktop_env[@]}" "$electron_vite_bin" dev || return 1
  else
    start_process desktop - "$DESKTOP_LOG" "$DESKTOP_DIR" env "${desktop_env[@]}" bun run dev || return 1
  fi
  read_record desktop
  local desktop_pid="$RECORD_PID" elapsed=0 sidecar_url sidecar_port="-" log_state
  local reserved_ports="5173"
  $cdp_debug && reserved_ports="5173|$cdp_port"
  printf "  waiting for Electron to start"
  while [ "$elapsed" -lt 300 ]; do
    service_running desktop || { echo ""; echo "Electron exited unexpectedly; see $DESKTOP_LOG"; remove_service_records desktop; return 1; }
    log_state="$(desktop_log_state "$DESKTOP_LOG")"
    if [ "$log_state" = "failed" ]; then
      echo ""
      echo "Electron failed to start; see $DESKTOP_LOG"
      stop_keep_logs desktop
      return 1
    fi
    if [ "$log_state" = "ready" ]; then break; fi
    sidecar_port="$(detect_desktop_sidecar_port "$desktop_pid" "$reserved_ports")"
    if [ -n "$sidecar_port" ]; then break; fi
    printf "."
    sleep 1
    elapsed=$((elapsed + 1))
  done
  echo ""
  if [ "$elapsed" -eq 300 ]; then
    echo "⚠  Electron did not become ready within ${elapsed}s (still running)"
    echo "  Check logs: $DESKTOP_LOG / $SIDECAR_LOG"
    return 1
  fi

  # The sidecar listens on an ephemeral port; the log only ever shows the
  # vite renderer URL (localhost or 127.0.0.1, IPv4 or ::1). Probing the real
  # listener of the desktop process is the only trustworthy source; falling
  # back to 5173 wrote wrong ports into the ledger.
  if [[ ! "$sidecar_port" =~ ^[1-9][0-9]*$ ]]; then
    sidecar_port="$(detect_desktop_sidecar_port "$desktop_pid" "$reserved_ports")"
  fi
  if [[ ! "$sidecar_port" =~ ^[1-9][0-9]*$ ]]; then
    sidecar_port="-"
  fi
  write_record desktop "$sidecar_port,5173" "$desktop_pid" "$RECORD_PGID"
  if [ "$sidecar_port" != "-" ]; then
    record_listener desktop-sidecar "$sidecar_port" || true
  fi
  record_listener desktop-vite 5173 || true
  if $cdp_debug; then
    record_listener desktop-devtools "$cdp_port" || true
  fi
  record_crashpads

  echo "  Electron ready (${elapsed}s)"
  echo "  pidfile: $(space_rel_path "$PIDFILE")"
  echo "  desktop log: $(space_rel_path "$DESKTOP_LOG")"
  echo "  sidecar log: $(space_rel_path "$SIDECAR_LOG")"
}

# Registry bookkeeping: one line "scope root" per known worktree. Every dev.sh
# run upserts its own entry so global views can label buckets with real paths
# even when they were written from a different directory.
registry_remove() {
  # No-op when the entry is absent; never touches other lines.
  [ -n "${1:-}" ] || return 0
  [ -f "$DEV_REGISTRY" ] || return 0
  local tmp
  tmp="$(mktemp "$DEV_REGISTRY.XXXXXX")"
  grep -v "^$1 " "$DEV_REGISTRY" > "$tmp" 2>/dev/null || true
  if [ -s "$tmp" ]; then
    mv "$tmp" "$DEV_REGISTRY"
  else
    rm -f "$tmp" "$DEV_REGISTRY"
  fi
}

registry_update() {
  # Read fully before writing: redirecting a { ... } block onto the file would
  # truncate it before the first grep runs, wiping every other entry. grep
  # exits 1 on "no matching lines", which must not trip set -e — hence the ||
  # true on the capture itself, not just the write.
  local existing=""
  [ -f "$DEV_REGISTRY" ] && existing="$(grep -v "^$DEV_SCOPE " "$DEV_REGISTRY" || true)"
  printf '%s\n%s %s\n' "$existing" "$DEV_SCOPE" "$root" | grep -v '^$' > "$DEV_REGISTRY" 2>/dev/null || true
}

registry_lookup() {
  local scope="$1" line
  [ -f "$DEV_REGISTRY" ] || return 1
  line="$(grep "^$scope " "$DEV_REGISTRY" | tail -1 | cut -d' ' -f2-)"
  [ -n "$line" ] && { printf '%s' "$line"; return 0; }
  return 1
}

# Sweep stale records in one bucket: dead services lose their lines; a bucket
# with no live records — including one that holds only leftover logs once its
# pidfile is gone — is removed entirely, registry entry along with it.
# Prints nothing.
#
# Records are validated against the bucket's OWN project root (looked up from
# the registry), never against this script's $root: a bucket whose root lives
# in a different worktree must have its live processes recognised, otherwise
# we would sweep a healthy sibling instance's logs and pidfile out from under
# it. When the registry has no entry for the scope, validation falls back to
# command-only matching (root "-") rather than misclassifying live processes.
sweep_bucket() {
  local dir="$1" scope="$2" label port pid pgid stamp tmp service live=false
  local saved_scope_root="$SCOPE_ROOT"
  SCOPE_ROOT="$(registry_lookup "$scope")"
  [ -n "$SCOPE_ROOT" ] || SCOPE_ROOT="-"
  pidfile="$dir/ellamaka-dev.pid"
  if [ ! -f "$pidfile" ]; then
    # No ledger: the bucket holds nothing but leftover logs — often from a
    # failed startup the user may still need to read. Ask before destroying
    # them; an empty answer (or EOF in a non-interactive run) cleans.
    if [ -d "$dir" ] && has_logs "$dir"; then
      if confirm_log_cleanup "leftover logs in $dir; clean up?"; then
        rm -rf "$dir"
        registry_remove "$scope"
      fi
    elif [ -d "$dir" ]; then
      rm -rf "$dir"
      registry_remove "$scope"
    fi
    SCOPE_ROOT="$saved_scope_root"
    return 0
  fi
  tmp="$(mktemp "$pidfile.XXXXXX")"
  while IFS=$' \t' read -r label port pid pgid stamp; do
    [ -n "$label" ] || continue
    if record_is_current "$label" "$pid" "$stamp" && group_running "${pgid:-$(pgid_of "$pid")}"; then
      printf '%s %s %s %s %s\n' "$label" "$port" "$pid" "$pgid" "$stamp" >> "$tmp"
      live=true
    fi
  done < "$pidfile"
  if $live; then
    mv "$tmp" "$pidfile"
  else
    rm -f "$tmp" "$pidfile"
    rm -rf "$dir"
    registry_remove "$scope"
  fi
  SCOPE_ROOT="$saved_scope_root"
  return 0
}

# Show every bucket that still holds live instances. Buckets with nothing
# running are swept silently — listing them only added noise; "(no instances
# anywhere)" is the only empty-state output. Each bucket is validated against
# its OWN project root and printed with the log directory it maps to.
show_all_buckets() {
  local current_scope="$DEV_SCOPE" any=false scope dir pidfile label port pid pgid stamp alive
  local shown_root marker log_dir bucket_scope_root saved_scope_root
  # Collect scopes: any bucket dir on disk, then registry-only strays.
  local scopes=""
  for dir in "$LOGDIR"/dev/*/; do
    [ -d "$dir" ] || continue
    scopes+=" $(basename "$dir")"
  done
  if [ -f "$DEV_REGISTRY" ]; then
    while read -r scope _; do
      case " $scopes " in *" $scope "*) ;; *) scopes+=" $scope" ;; esac
    done < "$DEV_REGISTRY"
  fi
  for scope in $scopes; do
    [ -n "$scope" ] || continue
    dir="$LOGDIR/dev/$scope"
    sweep_bucket "$dir" "$scope"
    pidfile="$dir/ellamaka-dev.pid"
    if [ ! -f "$pidfile" ]; then
      # sweep_bucket left a no-ledger bucket behind only when the user chose
      # to keep its logs — show it so "logs kept" is not invisible.
      if [ -d "$dir" ]; then
        shown_root="$(registry_lookup "$scope" 2>/dev/null)" || shown_root="(kept logs)"
        case "$shown_root" in "$space/"*) shown_root="${shown_root#"$space"/}" ;; esac
        echo "  ○  $shown_root (no running instances; kept logs)"
        echo "          logs: ${dir#"$space"/}"
        any=true
      fi
      continue
    fi
    marker="○"
    shown_root="(unknown directory)"
    bucket_scope_root="-"
    if shown_root="$(registry_lookup "$scope")"; then
      bucket_scope_root="$shown_root"
      [ -d "$shown_root" ] || shown_root="$shown_root  (dir gone)"
    fi
    [ "$scope" = "$current_scope" ] && marker="●"
    log_dir="${dir#"$space"/}"   # space-relative; stays absolute only if outside space
    # Display the worktree path relative to the space root too; keep the
    # "(unknown directory)" and "(dir gone)" annotations untouched.
    case "$shown_root" in
      "$space/"*) shown_root="${shown_root#"$space"/}" ;;
    esac
    echo "  $marker  $shown_root"
    echo "          logs: $log_dir"
    # Validate this bucket's records against its own root, not this script's.
    saved_scope_root="$SCOPE_ROOT"
    SCOPE_ROOT="$bucket_scope_root"
    while IFS=$' \t' read -r label port pid pgid stamp; do
      [ -n "$label" ] || continue
      if record_is_current "$label" "$pid" "$stamp" && group_running "${pgid:-$(pgid_of "$pid")}"; then
        alive="alive"
      else
        alive="DEAD"
      fi
      printf '      %-9s port %-12s pid %-7s pgid %-7s %s\n' "$label" "$port" "$pid" "$pgid" "$alive"
      if [ "$label" = "doc" ]; then
        printf '                url http://127.0.0.1:%s\n' "$port"
      fi
    done < "$pidfile"
    SCOPE_ROOT="$saved_scope_root"
    any=true
  done
  $any || echo "  (no instances anywhere)"
}

cmd_status() {
  show_all_buckets
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  # Nothing is created here on purpose: mkdir/registry_update used to run for
  # EVERY command, resurrecting buckets and registry entries a sweep had just
  # removed. Both happen lazily in write_record when an instance actually
  # starts, so status/stop leave no trace.
  cmd="${1:-help}"
  shift 2>/dev/null || true
  case "$cmd" in
    tui) cmd_tui "$@" ;;
    serve) cmd_serve "$@" ;;
    restart) cmd_restart "$@" ;;
    status) cmd_status ;;
    desktop) cmd_desktop "$@" ;;
    stop) cmd_stop "$@" ;;
    help|*) usage ;;
  esac
fi
