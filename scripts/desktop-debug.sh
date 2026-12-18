#!/usr/bin/env bash
# Launch an installed macOS Desktop with native, local-only CDP.
set -euo pipefail

HOST=127.0.0.1
DEFAULT_PORT=9222
MAX_PORT_ATTEMPTS=100
CHANNELS=(main beta prod)

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: desktop-debug.sh [start|status] [-c main|beta|prod] [-p port]
  start (default)       Launch the installed Main app with CDP.
  status                Inspect all installed channels (or one with -c).
  -c, --channel         main (default for start), beta, prod (stable).
  -p, --port            Start searching at this port (default: 9222).
                        Occupied ports are skipped, never killed.
  -h, --help            Show this help.

CDP listens on 127.0.0.1 only. Quit an already-running normal app
with Cmd+Q before starting. Quit the debug app normally to release its port.
EOF
}

app_name() {
  case "$1" in
    main) echo 'Ellamaka Main.app' ;;
    beta) echo 'Ellamaka Beta.app' ;;
    prod) echo 'Ellamaka.app' ;;
  esac
}

find_binary() {
  local name app exe
  name="$(app_name "$1")"
  for app in "/Applications/$name" "$HOME/Applications/$name"; do
    [[ -d "$app" ]] || continue
    exe="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist" 2>/dev/null)" || continue
    [[ -n "$exe" && "$exe" != */* && -x "$app/Contents/MacOS/$exe" ]] || continue
    printf '%s/%s\n' "$(cd -P "$app/Contents/MacOS" && pwd)" "$exe"
    return 0
  done
  return 1
}

app_pids() {
  local processes
  processes="$(ps -ww -axo pid=,comm=)" || return 1
  printf '%s\n' "$processes" | awk -v binary="$1" '{
    pid=$1; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "");
    if ($0 == binary) print pid
  }'
}

process_port() {
  local args
  args="$(ps -ww -p "$1" -o command=)" || return 1
  if [[ "$args" =~ [[:space:]]--remote-debugging-port=([0-9]+)([[:space:]]|$) ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
}

valid_port() {
  [[ "$1" =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 ))
}

listeners() {
  local result rc=0
  result="$(lsof -nP -w -iTCP:"$1" -sTCP:LISTEN -Fpn 2>&1)" || rc=$?
  if (( rc == 1 )) && [[ -z "$result" ]]; then return 0; fi
  if (( rc != 0 )); then printf '%s\n' "$result" >&2; return 2; fi
  printf '%s\n' "$result"
}

# Do not treat an unrelated listener, wildcard bind or malformed reply as CDP.
listener_state() {
  local data
  data="$(listeners "$2")" || { echo unknown; return; }
  printf '%s\n' "$data" | awk -v pid="$1" -v addr="$HOST:$2" '
    /^p/ { owner=substr($0,2) }
    /^n/ {
      if (owner != pid) foreign=1
      else if (substr($0,2) != addr) unsafe=1
      else local_ok=1
    }
    END {
      if (unsafe) print "unsafe"
      else if (foreign) print "foreign"
      else if (local_ok) print "local"
      else print "none"
    }'
}

cdp_ready() {
  local json
  json="$(curl --noproxy '*' --fail --silent --max-time 1 "http://$HOST:$1/json/version")" || return 1
  printf '%s' "$json" | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
    prefix = "ws://127.0.0.1:" + sys.argv[1] + "/devtools/browser/"
    ok = isinstance(data.get("Browser"), str) and bool(data["Browser"]) and data.get("webSocketDebuggerUrl", "").startswith(prefix)
except (ValueError, AttributeError, TypeError):
    ok = False
sys.exit(0 if ok else 1)
' "$1"
}

probe_port() {
  local data
  data="$(listeners "$1")" || return 2
  [[ -z "$data" ]] || return 1
  # A bind probe also catches listeners invisible to lsof. Close immediately.
  python3 -c '
import errno, socket, sys
with socket.socket() as sock:
    try:
        sock.bind(("127.0.0.1", int(sys.argv[1])))
    except OSError as e:
        if e.errno == errno.EADDRINUSE:
            sys.exit(1)
        print(e, file=sys.stderr)
        sys.exit(2)
' "$1"
}

choose_port() {
  local port="$1" count=0 rc
  while (( port <= 65535 && count < MAX_PORT_ATTEMPTS )); do
    if probe_port "$port"; then printf '%s\n' "$port"; return 0; else rc=$?; fi
    (( rc == 1 )) || return 2
    port=$((port + 1))
    count=$((count + 1))
  done
  return 1
}

log_directory() {
  local dir
  dir="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  while [[ "$dir" != / ]]; do
    if [[ -d "$dir/.wopal-space" ]]; then
      printf '%s\n' "$dir/.wopal-space/logs/desktop-debug"; return
    fi
    dir="$(dirname "$dir")"
  done
  printf '%s\n' "${WOPAL_HOME:-$HOME/.wopal}/logs/desktop-debug"
}

create_log() {
  local dir="$1" channel="$2" stamp path index=0
  stamp="$(date +%Y%m%d-%H%M%S)"
  path="$dir/$channel-$stamp.log"
  while ! (umask 077; set -o noclobber; : > "$path") 2>/dev/null; do
    [[ -e "$path" || -L "$path" ]] || return 1
    index=$((index + 1))
    path="$dir/$channel-$stamp-$index.log"
  done
  printf '%s\n' "$path"
}

print_connection() {
  printf '  CDP: ready (%s:%s)\n  Connect: agent-browser --session <name> connect %s\n' "$HOST" "$1" "$1"
}

inspect_channel() {
  local channel="$1" binary pids pid port state rc=0
  printf '%s:\n' "$channel"
  if ! binary="$(find_binary "$channel")"; then echo '  Not installed'; return 0; fi
  pids="$(app_pids "$binary")" || { echo '  Process inspection failed'; return 1; }
  if [[ -z "$pids" ]]; then echo '  Not running'; return 0; fi
  for pid in $pids; do
    printf '  PID: %s\n' "$pid"
    port="$(process_port "$pid")" || { echo '  Process inspection failed'; rc=1; continue; }
    if [[ -z "$port" ]]; then echo '  Running (CDP disabled)'; continue; fi
    if ! valid_port "$port"; then echo '  CDP port invalid'; rc=1; continue; fi
    port=$((10#$port))
    state="$(listener_state "$pid" "$port")"
    if [[ "$state" == local ]] && cdp_ready "$port"; then
      print_connection "$port"
    else
      printf '  CDP: not verified (port %s, listener %s)\n' "$port" "$state"
      rc=1
    fi
  done
  return "$rc"
}

launch_app() {
  local binary="$1" port="$2" log="$3"
  nohup "$binary" "--remote-debugging-port=$port" "--remote-debugging-address=$HOST" \
    </dev/null >"$log" 2>&1 &
  APP_PID=$!
}

process_alive() { kill -0 "$1" 2>/dev/null; }

start_app() {
  local channel="$1" requested="$2" binary pids port dir log state attempt
  binary="$(find_binary "$channel")" || die "$(app_name "$channel") not installed in Applications."
  pids="$(app_pids "$binary")" || die 'Cannot inspect existing Desktop processes.'
  if [[ -n "$pids" ]]; then
    inspect_channel "$channel" || true
    die 'App already running. Use status to connect, or quit with Cmd+Q before launching again.'
  fi
  port="$(choose_port "$requested")" || die "No usable CDP port found starting at $requested (up to $MAX_PORT_ATTEMPTS attempts)."
  dir="$(log_directory)"
  mkdir -p "$dir"
  log="$(create_log "$dir" "$channel")" || die "Cannot create log in $dir"
  launch_app "$binary" "$port" "$log"
  printf 'Starting %s (PID %s), log: %s\n' "$channel" "$APP_PID" "$log"
  for ((attempt=0; attempt<40; attempt++)); do
    process_alive "$APP_PID" || die "App exited before CDP was ready. See $log"
    state="$(listener_state "$APP_PID" "$port")"
    if [[ "$state" == unsafe || "$state" == unknown ]]; then
      # Only stop the child launched by this invocation, never a port owner.
      kill "$APP_PID" 2>/dev/null || true
      die "Cannot establish local-only listening. Sent TERM to newly launched PID $APP_PID; see $log"
    fi
    if [[ "$state" == local ]] && cdp_ready "$port"; then
      print_connection "$port"
      return 0
    fi
    sleep 0.5
  done
  die "CDP not verified on port $port. App may still be running; see $log and use status."
}

main() {
  local action=start channel= port="$DEFAULT_PORT" port_given=false rc=0 item
  case "${1:-}" in start|status) action="$1"; shift ;; esac
  while (( $# )); do
    case "$1" in
      -h|--help) usage; return ;;
      -c|--channel) (( $# >= 2 )) || die 'Missing channel'; channel="$2"; shift 2 ;;
      -p|--port) (( $# >= 2 )) || die 'Missing port'; port="$2"; port_given=true; shift 2 ;;
      *) die "Unknown argument: $1 (see --help)" ;;
    esac
  done
  [[ -z "$channel" || "$channel" == main || "$channel" == beta || "$channel" == prod ]] || die 'Channel must be main, beta or prod.'
  valid_port "$port" || die 'Port must be an integer from 1 to 65535.'
  [[ "$action" != status || "$port_given" == false ]] || die 'status discovers the actual port; use -c to filter.'
  [[ "$(uname -s)" == Darwin ]] || die 'Installed Desktop debug launcher requires macOS.'
  for item in ps lsof curl python3; do command -v "$item" >/dev/null || die "Missing command: $item"; done
  if [[ "$action" == status ]]; then
    for item in "${CHANNELS[@]}"; do
      [[ -z "$channel" || "$channel" == "$item" ]] || continue
      inspect_channel "$item" || rc=1
    done
    return "$rc"
  fi
  start_app "${channel:-main}" "$((10#$port))"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
