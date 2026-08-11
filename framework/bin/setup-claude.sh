#!/usr/bin/env bash
#
# Interactive helper for linking framework/commands/*.md into
# ~/.claude/commands/. Run with no arguments — you'll be dropped into a
# menu-driven session. Nothing on disk changes until you explicitly choose
# the `apply` or `force` action.
#
# The shared-context root is resolved from this script's own location, so
# the script works from any working directory. Set SHARED_CONTEXT_ROOT to
# override the root, or CLAUDE_COMMANDS_DIR to override the target
# directory (defaults to ~/.claude/commands).
#
# Color output is automatic when stdout is a terminal. Set NO_COLOR=1 (or
# pipe the output) to disable.

# Re-exec under non-POSIX bash if needed. macOS /bin/sh is bash-in-POSIX-mode:
# $BASH_VERSION is still set, but process substitution and other features this
# script uses are disabled, so the parser would fail on function bodies below.
case ":${SHELLOPTS:-}:" in
  *":posix:"*) exec bash "$0" "$@" ;;
esac
if [ -z "${BASH_VERSION:-}" ]; then
  exec bash "$0" "$@"
fi

set -eo pipefail

# ---- color palette ----
#
# Enabled only when stdout is a TTY and NO_COLOR is unset. When disabled
# every variable is empty so escape sequences never leak into output.
# Semantics:
#   green   in_sync / applied actions
#   yellow  needs action (drift, missing, copy_in_sync, copy_drift, defer)
#   red     conflict / blocked
#   cyan    structural accent (paths, command shortcuts, prompt arrow)
#   bold    headers, names, counts
#   dim     secondary text (descriptions, notes, untouched files)

if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  color_reset=$'\033[0m'
  color_bold=$'\033[1m'
  color_dim=$'\033[2m'
  color_red=$'\033[31m'
  color_green=$'\033[32m'
  color_yellow=$'\033[33m'
  color_cyan=$'\033[36m'
  diff_colors_enabled=1
else
  color_reset=""
  color_bold=""
  color_dim=""
  color_red=""
  color_green=""
  color_yellow=""
  color_cyan=""
  diff_colors_enabled=0
fi

# ---- paths (computed once at startup) ----

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
shared_context_root="${SHARED_CONTEXT_ROOT:-$(cd -- "$script_directory/../.." && pwd)}"
source_directory="$shared_context_root/framework/commands"
destination_directory="${CLAUDE_COMMANDS_DIR:-$HOME/.claude/commands}"
claude_settings_file="${CLAUDE_SETTINGS_FILE:-$HOME/.claude/settings.json}"
sync_state_file="${SHARED_CONTEXT_SYNC_STATE_FILE:-$(dirname -- "$claude_settings_file")/shared-context-sync-state.json}"

if [[ ! -d "$source_directory" ]]; then
  echo "source directory missing: $source_directory" >&2
  exit 1
fi
mkdir -p "$destination_directory"

# ---- shared state ----
#
# Populated by reclassify_destination_state at startup and refreshed after
# every mutating action so subsequent commands see accurate state.
# Indexes line up across source_files, classified_actions, classified_notes.
#
#   in_sync         symlink already points to source
#   drift           symlink exists but points elsewhere
#   missing         no entry at destination
#   copy_in_sync    regular file identical to source (safe to replace)
#   copy_drift      regular file differs from source (force required)
#   conflict        unsupported file type (e.g. directory) — manual only

source_files=()
classified_actions=()
classified_notes=()
untouched_basenames=()

reclassify_destination_state() {
  source_files=()
  classified_actions=()
  classified_notes=()
  untouched_basenames=()

  shopt -s nullglob
  source_files=("$source_directory"/*.md)
  shopt -u nullglob

  if (( ${#source_files[@]} == 0 )); then
    echo "no .md files in $source_directory" >&2
    exit 1
  fi

  local source_file destination_path existing_symlink_target action note diff_summary
  for source_file in "${source_files[@]}"; do
    destination_path="$destination_directory/$(basename "$source_file")"

    if [[ -L "$destination_path" ]]; then
      existing_symlink_target="$(readlink "$destination_path")"
      if [[ "$existing_symlink_target" == "$source_file" ]]; then
        action="in_sync"
        note="symlink already correct"
      else
        action="drift"
        note="symlink points elsewhere (was $existing_symlink_target)"
      fi
    elif [[ ! -e "$destination_path" ]]; then
      action="missing"
      note="no entry yet"
    elif [[ -f "$destination_path" ]]; then
      if cmp -s "$source_file" "$destination_path"; then
        action="copy_in_sync"
        note="identical copy; safe to replace with symlink"
      else
        # `diff` exits 1 when files differ; absorb so pipefail doesn't abort.
        diff_summary="$({ diff "$destination_path" "$source_file" || true; } \
          | awk '/^</{r++} /^>/{a++} END{printf "+%d/-%d lines", a+0, r+0}')"
        action="copy_drift"
        note="differs from source ($diff_summary)"
      fi
    else
      action="conflict"
      note="unsupported file type at destination"
    fi

    classified_actions+=("$action")
    classified_notes+=("$note")
  done

  shopt -s nullglob
  local existing_destination_files=("$destination_directory"/*.md)
  shopt -u nullglob

  local source_basename_list=" "
  for source_file in "${source_files[@]}"; do
    source_basename_list+="$(basename "$source_file") "
  done

  local destination_entry destination_basename
  for destination_entry in "${existing_destination_files[@]}"; do
    destination_basename="$(basename "$destination_entry")"
    if [[ "$source_basename_list" != *" $destination_basename "* ]]; then
      untouched_basenames+=("$destination_basename")
    fi
  done

  reclassify_update_state
}

# ---- sync record ----
#
# The destination states above answer "is the link wired?", never "did the thing
# on the other end of the link change?" — and because commands are symlinks, an
# edit to framework/commands/tighten.md is live in every session the moment it
# lands, with no apply run to announce it, which is how /tighten changed
# materially under everyone who had already run this script.
#
# Apply stamps a content hash per command (plus the framework HEAD commit) into
# $sync_state_file so the next run can name what changed since. Hashed rather
# than mtime-compared so a `git pull` that rewrites a file to identical bytes
# stays quiet, and rather than git-compared so a copied checkout still works.
#
# Indexes in source_hashes and update_states line up with source_files.
#
#   unchanged  hash matches the record
#   updated    hash differs — the user has been running a different version
#   added      command is not in the record at all (new since last sync)
#   unknown    nothing to compare against (no record, or no hasher)

source_hashes=()
update_states=()
dropped_command_names=()
sync_state_present=0
sync_state_synced_at=""
sync_state_commit=""
sync_state_root=""
update_tracking_available=0

# Truncated to 12 hex chars: this is a change detector, not a security boundary,
# and the record stays readable.
hash_command_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -- "$1" | cut -c1-12
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum -- "$1" | cut -c1-12
  fi
}

# Emits "<kind>\t<key>\t<value>" rows: one "meta" row per record field, then one
# "cmd" row per recorded command. Every row carries the value last and nothing
# after it, because tab is IFS whitespace and an empty middle field would
# collapse and shift each later field one slot left.
# No output at all when the record is absent or unreadable, which the caller
# reads as "never synced".
read_sync_state() {
  [[ -f "$sync_state_file" ]] || return 0
  command -v python3 >/dev/null 2>&1 || return 0

  python3 - "$sync_state_file" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError("not an object")
except Exception:
    sys.exit(0)

commands = data.get("commands")
if not isinstance(commands, dict):
    commands = {}

print("meta\troot\t%s" % data.get("shared_context_root", ""))
print("meta\tsynced_at\t%s" % data.get("synced_at", ""))
print("meta\tcommit\t%s" % data.get("framework_commit", ""))
for name in sorted(commands):
    print("cmd\t%s\t%s" % (name, commands[name]))
PY
}

reclassify_update_state() {
  source_hashes=()
  update_states=()
  dropped_command_names=()
  sync_state_present=0
  sync_state_synced_at=""
  sync_state_commit=""
  sync_state_root=""
  update_tracking_available=0

  if command -v python3 >/dev/null 2>&1 \
    && { command -v shasum >/dev/null 2>&1 || command -v sha256sum >/dev/null 2>&1; }; then
    update_tracking_available=1
  fi

  local recorded_names=() recorded_hashes=()
  local row_kind row_key row_value
  if (( update_tracking_available )); then
    while IFS=$'\t' read -r row_kind row_key row_value; do
      case "$row_kind" in
        meta)
          sync_state_present=1
          case "$row_key" in
            root)      sync_state_root="$row_value" ;;
            synced_at) sync_state_synced_at="$row_value" ;;
            commit)    sync_state_commit="$row_value" ;;
          esac
          ;;
        cmd)
          recorded_names+=("$row_key")
          recorded_hashes+=("$row_value")
          ;;
      esac
    done < <(read_sync_state)
  fi

  local index name recorded recorded_index
  for index in "${!source_files[@]}"; do
    name="$(basename "${source_files[$index]}")"

    if (( ! update_tracking_available )); then
      source_hashes+=("")
      update_states+=("unknown")
      continue
    fi

    source_hashes+=("$(hash_command_file "${source_files[$index]}")")

    if (( ! sync_state_present )); then
      update_states+=("unknown")
      continue
    fi

    recorded=""
    for recorded_index in "${!recorded_names[@]}"; do
      if [[ "${recorded_names[$recorded_index]}" == "$name" ]]; then
        recorded="${recorded_hashes[$recorded_index]}"
        break
      fi
    done

    if [[ -z "$recorded" ]]; then
      update_states+=("added")
    elif [[ "$recorded" == "${source_hashes[$index]}" ]]; then
      update_states+=("unchanged")
    else
      update_states+=("updated")
    fi
  done

  for recorded_index in "${!recorded_names[@]}"; do
    name="${recorded_names[$recorded_index]}"
    if [[ ! -f "$source_directory/$name" ]]; then
      dropped_command_names+=("$name")
    fi
  done
}

count_update_state() {
  local wanted="$1" total=0 state
  for state in "${update_states[@]}"; do
    [[ "$state" == "$wanted" ]] && total=$((total + 1))
  done
  printf '%s' "$total"
}

# Everything that moved under the user since the last sync, in one number.
count_changed_commands() {
  printf '%s' "$(( $(count_update_state updated) \
    + $(count_update_state added) \
    + ${#dropped_command_names[@]} ))"
}

# A symlink means the change is already reaching the user's sessions — which is
# exactly why it needs announcing.
describe_liveness() {
  case "$1" in
    in_sync)      printf 'live now — sessions already use the new version' ;;
    copy_in_sync) printf 'live now via an identical copy — apply to link it' ;;
    drift)        printf 'not live — link points elsewhere; apply' ;;
    missing)      printf 'not live — apply will link it' ;;
    copy_drift)   printf 'not live — local copy differs; force to take it' ;;
    conflict)     printf 'not live — conflict at destination; fix by hand' ;;
  esac
}

# Stamp the current source state as acknowledged — last in apply, so the record
# only ever moves forward once the user has seen the report.
write_sync_state() {
  if (( ! update_tracking_available )); then
    printf "  %-22s %s%s%s %s%s%s\n" \
      "sync record" \
      "$color_red" "blocked  " "$color_reset" \
      "$color_dim" "(needs python3 and shasum; command updates cannot be tracked)" "$color_reset"
    return
  fi

  local changed_count
  changed_count="$(count_changed_commands)"

  local timestamp framework_commit pairs=() index name
  timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  framework_commit="$(git -C "$shared_context_root" rev-parse HEAD 2>/dev/null || true)"
  # Re-hash rather than reusing the startup hashes: write_command_blocks runs
  # earlier in the same apply and may have rewritten a command file, and a
  # pre-stamp hash would report that command as "updated" on every later run.
  for index in "${!source_files[@]}"; do
    name="$(basename "${source_files[$index]}")"
    pairs+=("$name=$(hash_command_file "${source_files[$index]}")")
  done

  python3 - "$sync_state_file" "$shared_context_root" "$timestamp" "$framework_commit" "${pairs[@]}" <<'PY'
import json, os, sys
path, root, synced_at, commit = sys.argv[1:5]
commands = {}
for pair in sys.argv[5:]:
    # Split from the right: the digest is hex and never contains the separator,
    # so this holds even for a command name that does.
    name, _, digest = pair.rpartition("=")
    commands[name] = digest
data = {"shared_context_root": root, "synced_at": synced_at, "commands": commands}
if commit:
    data["framework_commit"] = commit
os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
with open(path, "w") as f:
    json.dump(data, f, indent=2, sort_keys=True)
    f.write("\n")
PY

  local detail="(nothing had changed since the last one)"
  if (( ! sync_state_present )); then
    detail="(first record — future runs will report what changed)"
  elif (( changed_count > 0 )); then
    detail="($changed_count command update(s) acknowledged)"
  fi
  printf "  %-22s %s%s%s %s%s%s\n" \
    "sync record" \
    "$color_green" "stamp    " "$color_reset" \
    "$color_dim" "$detail" "$color_reset"
}

# ---- color dispatchers ----
#
# state_color maps a classification state to its display color, used by the
# status and plan printers. outcome_color does the same for an apply verb,
# used by the apply printer. Centralising the palette here keeps theme
# changes one-place edits.

state_color() {
  case "$1" in
    in_sync)  printf '%s' "$color_green" ;;
    conflict) printf '%s' "$color_red" ;;
    *)        printf '%s' "$color_yellow" ;;
  esac
}

outcome_color() {
  case "$1" in
    skip)    printf '%s' "$color_dim" ;;
    defer)   printf '%s' "$color_yellow" ;;
    blocked) printf '%s' "$color_red" ;;
    *)       printf '%s' "$color_green" ;;
  esac
}

# ---- global settings helpers ----
#
# Maintain a top-level "shared_context_root" key in
# $claude_settings_file so /bootstrap and /join can locate the
# shared-context root without grepping CLAUDE.md. Idempotent — only
# rewrites the file when the value is missing or differs.
# Reads via jq if available, python3 as fallback.

read_global_shared_context_root() {
  if [[ ! -f "$claude_settings_file" ]]; then
    return
  fi
  if command -v jq >/dev/null 2>&1; then
    jq -r '.shared_context_root // ""' "$claude_settings_file" 2>/dev/null
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$claude_settings_file" <<'PY'
import json, sys
try:
    print(json.load(open(sys.argv[1])).get("shared_context_root", ""))
except Exception:
    print("")
PY
  fi
}

write_global_shared_context_root() {
  local current_value
  current_value="$(read_global_shared_context_root)"
  if [[ "$current_value" == "$shared_context_root" ]]; then
    printf "  %-22s %s%s%s %s%s%s\n" \
      "shared_context_root" \
      "$color_dim" "skip     " "$color_reset" \
      "$color_dim" "(already set in $claude_settings_file)" "$color_reset"
    return
  fi

  mkdir -p -- "$(dirname -- "$claude_settings_file")"

  if command -v jq >/dev/null 2>&1; then
    local tmp_file
    tmp_file="$(mktemp)"
    if [[ -f "$claude_settings_file" ]]; then
      jq --arg root "$shared_context_root" '. + {shared_context_root: $root}' "$claude_settings_file" > "$tmp_file"
    else
      jq -n --arg root "$shared_context_root" '{shared_context_root: $root}' > "$tmp_file"
    fi
    mv "$tmp_file" "$claude_settings_file"
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$claude_settings_file" "$shared_context_root" <<'PY'
import json, sys
path, root = sys.argv[1], sys.argv[2]
try:
    with open(path) as f:
        data = json.load(f)
    if not isinstance(data, dict):
        data = {}
except Exception:
    data = {}
data["shared_context_root"] = root
with open(path, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
  else
    printf "  %-22s %s%s%s %s%s%s\n" \
      "shared_context_root" \
      "$color_red" "blocked  " "$color_reset" \
      "$color_dim" "(neither jq nor python3 available; set the key by hand)" "$color_reset"
    return
  fi

  local verb_label="create"
  local detail="(wrote to $claude_settings_file)"
  if [[ -n "$current_value" ]]; then
    verb_label="repoint"
    detail="(was $current_value)"
  fi
  printf "  %-22s %s%s%s %s%s%s\n" \
    "shared_context_root" \
    "$color_green" "$(printf '%-9s' "$verb_label")" "$color_reset" \
    "$color_dim" "$detail" "$color_reset"
}

# Bundle of permission patterns Claude Code agents in any repo need to
# operate against shared-context without per-call prompts. Substitutes
# $shared_context_root into each path-bearing entry.
build_shared_context_permission_patterns() {
  printf '%s\n' \
    "Read($shared_context_root/**)" \
    "Edit($shared_context_root/features/**)" \
    "Edit($shared_context_root/globals/**)" \
    "Bash(node $shared_context_root/framework/bin/build-index.mjs*)" \
    "Bash(node $shared_context_root/framework/bin/render-dashboard.mjs)" \
    "Bash(date -u *)" \
    "Bash(shasum *)"
}

# The hooks every participating repo needs. All three are registered globally
# rather than per-repo: each one keys off the artifact path, so it is inert
# outside `features/**` and costs nothing in an unrelated repo. Registering
# globally is also the only shape that survives a checkout nobody remembered to
# wire — a fresh git worktree, or a repo onboarded through /bootstrap and /join
# alone. That gap is what let a whole feature run with no lint at all.
#
# Format per entry: "<event>|<matcher>|<script>". An empty matcher means the
# event takes none (SessionEnd).
#
#   hook-render.sh   rebuilds `_index.md` after writes made outside a command
#   hook-lint.sh     blocks malformed artifact writes before they land
#   hook-session-cursor.sh  writes a shadow cursor when a session skips /handoff
build_shared_context_hook_specs() {
  printf '%s\n' \
    "PostToolUse|Write|Edit|$shared_context_root/framework/bin/hook-render.sh" \
    "PreToolUse|Write|Edit|Bash|$shared_context_root/framework/bin/hook-lint.sh" \
    "SessionEnd||$shared_context_root/framework/bin/hook-session-cursor.sh"
}

# Split "<event>|<matcher>|<script>" without tripping over the `|` inside a
# matcher like `Write|Edit|Bash`: the event is up to the first delimiter, the
# script is everything after the last, and the matcher is what remains.
parse_hook_spec() {
  local spec="$1"
  hook_event="${spec%%|*}"
  hook_command="${spec##*|}"
  hook_matcher="${spec#*|}"
  hook_matcher="${hook_matcher%|*}"
}

# Add any missing pattern from the bundle into permissions.allow in
# $claude_settings_file. Idempotent — never duplicates, never removes
# unrelated entries. Prints a per-pattern add/skip line.
write_global_shared_context_permissions() {
  local patterns=()
  while IFS= read -r line; do patterns+=("$line"); done < <(build_shared_context_permission_patterns)

  mkdir -p -- "$(dirname -- "$claude_settings_file")"

  if command -v jq >/dev/null 2>&1; then
    local current_array_json
    if [[ -f "$claude_settings_file" ]]; then
      current_array_json="$(jq -c '.permissions.allow // []' "$claude_settings_file" 2>/dev/null || echo '[]')"
    else
      current_array_json="[]"
    fi

    local missing_patterns=()
    local p
    for p in "${patterns[@]}"; do
      if echo "$current_array_json" | jq -e --arg p "$p" 'any(.[]; . == $p)' >/dev/null 2>&1; then
        printf "  %s%-7s%s %s%s%s\n" \
          "$color_dim" "skip" "$color_reset" \
          "$color_dim" "$p" "$color_reset"
      else
        printf "  %s%-7s%s %s%s%s\n" \
          "$color_green" "add" "$color_reset" \
          "$color_cyan" "$p" "$color_reset"
        missing_patterns+=("$p")
      fi
    done

    if (( ${#missing_patterns[@]} == 0 )); then
      return
    fi

    local pat_json
    pat_json="$(printf '%s\n' "${missing_patterns[@]}" | jq -R . | jq -s .)"

    local tmp_file
    tmp_file="$(mktemp)"
    if [[ -f "$claude_settings_file" ]]; then
      jq --argjson pats "$pat_json" '
        .permissions //= {}
        | .permissions.allow //= []
        | .permissions.allow = (.permissions.allow + $pats)
      ' "$claude_settings_file" > "$tmp_file"
    else
      jq -n --argjson pats "$pat_json" '{permissions: {allow: $pats}}' > "$tmp_file"
    fi
    mv "$tmp_file" "$claude_settings_file"
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$claude_settings_file" "${patterns[@]}" <<'PY'
import json, sys
path = sys.argv[1]
patterns = sys.argv[2:]
try:
    with open(path) as f:
        data = json.load(f)
    if not isinstance(data, dict):
        data = {}
except Exception:
    data = {}
perms = data.setdefault("permissions", {})
if not isinstance(perms, dict):
    perms = {}
    data["permissions"] = perms
allow = perms.setdefault("allow", [])
if not isinstance(allow, list):
    allow = []
    perms["allow"] = allow
existing = set(allow)
added = []
for p in patterns:
    if p in existing:
        print(f"  skip    {p}")
    else:
        allow.append(p)
        existing.add(p)
        added.append(p)
        print(f"  add     {p}")
if added:
    with open(path, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
PY
  else
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_red" "blocked" "$color_reset" \
      "$color_dim" "(neither jq nor python3 available; set permissions.allow by hand)" "$color_reset"
  fi
}

# How many of the bundle's patterns are already present in
# permissions.allow. Used for the status summary; emits "<n>/<total>".
count_shared_context_permissions_set() {
  local patterns=()
  while IFS= read -r line; do patterns+=("$line"); done < <(build_shared_context_permission_patterns)
  local total=${#patterns[@]}
  local set_count=0

  if [[ ! -f "$claude_settings_file" ]]; then
    printf '%s/%s' "$set_count" "$total"
    return
  fi

  if command -v jq >/dev/null 2>&1; then
    local current_array_json
    current_array_json="$(jq -c '.permissions.allow // []' "$claude_settings_file" 2>/dev/null || echo '[]')"
    local p
    for p in "${patterns[@]}"; do
      if echo "$current_array_json" | jq -e --arg p "$p" 'any(.[]; . == $p)' >/dev/null 2>&1; then
        set_count=$((set_count + 1))
      fi
    done
  elif command -v python3 >/dev/null 2>&1; then
    set_count="$(python3 - "$claude_settings_file" "${patterns[@]}" <<'PY'
import json, sys
path = sys.argv[1]
patterns = sys.argv[2:]
try:
    with open(path) as f:
        data = json.load(f)
    allow = set(data.get("permissions", {}).get("allow", []))
except Exception:
    allow = set()
print(sum(1 for p in patterns if p in allow))
PY
)"
  fi

  printf '%s/%s' "$set_count" "$total"
}

# How many of the hook bundle are registered, as "<set>/<total>". Matches on
# the command path alone, ignoring the matcher — a machine that wired one by
# hand with a different matcher still counts as enrolled. Hook read/write is
# python3-only: the framework already hard-depends on it (hook-lint.sh execs
# python3), and three events with differing matcher shapes are far clearer in
# python than in jq.
count_shared_context_hooks_set() {
  local specs=()
  while IFS= read -r line; do specs+=("$line"); done < <(build_shared_context_hook_specs)
  local total="${#specs[@]}"

  if ! command -v python3 >/dev/null 2>&1; then
    printf 'unknown/%s' "$total"
    return
  fi

  local set_count
  set_count="$(python3 - "$claude_settings_file" "${specs[@]}" <<'PY'
import json, sys
path, specs = sys.argv[1], sys.argv[2:]
try:
    with open(path) as f:
        data = json.load(f)
    hooks = data.get("hooks", {}) or {}
except Exception:
    hooks = {}

def registered(event, command):
    entries = hooks.get(event) or []
    if not isinstance(entries, list):
        return False
    return any(
        isinstance(h, dict) and h.get("command") == command
        for e in entries if isinstance(e, dict)
        for h in (e.get("hooks") or [])
    )

count = 0
for spec in specs:
    event, _, rest = spec.partition("|")
    command = rest.rsplit("|", 1)[-1]
    if registered(event, command):
        count += 1
print(count)
PY
)"
  printf '%s/%s' "$set_count" "$total"
}

# Register any missing hook from the bundle in the global settings file.
# Idempotent — never removes or rewrites an existing entry.
write_global_shared_context_hooks() {
  local specs=()
  while IFS= read -r line; do specs+=("$line"); done < <(build_shared_context_hook_specs)

  if ! command -v python3 >/dev/null 2>&1; then
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_red" "blocked" "$color_reset" \
      "$color_dim" "(python3 not available; add the hooks by hand)" "$color_reset"
    return
  fi

  mkdir -p -- "$(dirname -- "$claude_settings_file")"

  # Emits one "<verb> <event> <matcher> -> <command>" line per spec on stdout
  # so the shell can colour it; the file is rewritten once, at the end.
  #
  # NOTE: macOS ships bash 3.2, whose $( ) parser scans a heredoc body for
  # quotes instead of skipping it. A lone apostrophe anywhere below — in a
  # comment, in prose, in "bash's" — swallows the rest of the file and every
  # later function silently fails to define. Keep this body apostrophe-free.
  local report
  report="$(python3 - "$claude_settings_file" "${specs[@]}" <<'PY'
import json, sys
path, specs = sys.argv[1], sys.argv[2:]
try:
    with open(path) as f:
        data = json.load(f)
    if not isinstance(data, dict):
        data = {}
except Exception:
    data = {}

hooks = data.setdefault("hooks", {})
if not isinstance(hooks, dict):
    hooks = {}
    data["hooks"] = hooks

mutated = False
for spec in specs:
    event, _, rest = spec.partition("|")
    matcher, _, command = rest.rpartition("|")

    entries = hooks.setdefault(event, [])
    if not isinstance(entries, list):
        entries = []
        hooks[event] = entries

    already = any(
        isinstance(h, dict) and h.get("command") == command
        for e in entries if isinstance(e, dict)
        for h in (e.get("hooks") or [])
    )
    # `-` stands in for "this event takes no matcher": tab is an IFS
    # whitespace character, so the reading loop would collapse an empty
    # field and shift the command into the matcher slot.
    shown = matcher or "-"
    if already:
        print(f"skip\t{event}\t{shown}\t{command}")
        continue

    entry = {"hooks": [{"type": "command", "command": command}]}
    if matcher:
        entry = {"matcher": matcher, **entry}
    entries.append(entry)
    mutated = True
    print(f"add\t{event}\t{shown}\t{command}")

if mutated:
    with open(path, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
PY
)"

  local verb event matcher command label
  while IFS=$'\t' read -r verb event matcher command; do
    [[ -z "$verb" ]] && continue
    [[ "$matcher" == "-" ]] && matcher=""
    label="$event${matcher:+ $matcher} -> $command"
    if [[ "$verb" == "skip" ]]; then
      printf "  %s%-7s%s %s%s%s\n" \
        "$color_dim" "skip" "$color_reset" \
        "$color_dim" "$label" "$color_reset"
    else
      printf "  %s%-7s%s %s%s%s\n" \
        "$color_green" "add" "$color_reset" \
        "$color_cyan" "$label" "$color_reset"
    fi
  done <<<"$report"
}

# ---- repo roster ----
#
# AGENTS.md is already the list of participating repos and their absolute
# CWDs, so it doubles as the work list for step 2 of setup. Reconciling against
# it here is what makes this script the single entry point: run it and the
# machine, the command symlinks and every rostered checkout converge together.
# Previously `wire-repo.sh` was a separate manual step, and a repo onboarded
# through /bootstrap + /join alone ended up with a version marker but no hooks —
# wired-looking and unenforced.
#
# Emits one TSV row per roster entry: "<state>\t<identity>\t<cwd>\t<role>".
#   wired    identity + version markers both current
#   unwired  checkout exists but a marker is missing or stale
#   absent   the CWD in AGENTS.md does not exist on this machine
#   shared   several identities list this CWD; identity is ambiguous, so
#            bulk wiring skips it (wire it by hand naming the identity)
read_agents_roster() {
  local agents_md="$shared_context_root/AGENTS.md"
  local wire_repo="$shared_context_root/framework/bin/wire-repo.py"
  [[ -f "$agents_md" ]] || return 0
  command -v python3 >/dev/null 2>&1 || return 0

  python3 - "$agents_md" "$wire_repo" <<'PY'
import json, os, re, sys

agents_md, wire_repo = sys.argv[1], sys.argv[2]

# Single source of truth for the current version lives in wire-repo.py.
framework_version = None
try:
    with open(wire_repo) as f:
        match = re.search(r"^FRAMEWORK_VERSION\s*=\s*(\d+)", f.read(), re.M)
        if match:
            framework_version = int(match.group(1))
except OSError:
    pass

row_re = re.compile(r"^\|\s*`([a-z0-9-]+)`\s*\|\s*`([^`]+)`\s*\|\s*(.*?)\s*\|\s*$")
rows = []
with open(agents_md) as f:
    for line in f:
        match = row_re.match(line.rstrip("\n"))
        if match:
            rows.append((match.group(1), match.group(2), match.group(3)))

cwd_counts = {}
for _, cwd, _role in rows:
    cwd_counts[cwd] = cwd_counts.get(cwd, 0) + 1

for identity, cwd, role in rows:
    if cwd_counts[cwd] > 1:
        state = "shared"
    elif not os.path.isdir(cwd):
        state = "absent"
    else:
        try:
            with open(os.path.join(cwd, ".claude", "settings.local.json")) as f:
                settings = json.load(f)
        except Exception:
            settings = {}
        identity_ok = settings.get("shared_context_identity") == identity
        version_ok = (
            framework_version is None
            or settings.get("shared_context_framework_version") == framework_version
        )
        state = "wired" if identity_ok and version_ok else "unwired"
    print(f"{state}\t{identity}\t{cwd}\t{role}")
PY
}

# "<wired>/<total> (<absent> absent, <shared> shared)" for the status summary.
count_repos_wired() {
  local wired=0 total=0 absent=0 shared=0 state rest
  while IFS=$'\t' read -r state rest; do
    [[ -z "$state" ]] && continue
    total=$((total + 1))
    case "$state" in
      wired)  wired=$((wired + 1)) ;;
      absent) absent=$((absent + 1)) ;;
      shared) shared=$((shared + 1)) ;;
    esac
  done < <(read_agents_roster)
  printf '%s/%s/%s/%s' "$wired" "$total" "$absent" "$shared"
}

# Write just `shared_context_framework_version` into a checkout, leaving every
# other key alone. For CWDs hosting several identities, where full wiring would
# have to guess which identity owns the checkout. Returns 0 if it changed
# something, 1 if already current.
sync_version_marker() {
  local cwd="$1"
  local version
  version="$(sed -n 's/^FRAMEWORK_VERSION[[:space:]]*=[[:space:]]*\([0-9][0-9]*\).*/\1/p' \
    "$shared_context_root/framework/bin/wire-repo.py" | head -1)"
  [[ -n "$version" ]] || return 1
  command -v python3 >/dev/null 2>&1 || return 1

  python3 - "$cwd/.claude/settings.local.json" "$version" <<'PY'
import json, os, sys
path, version = sys.argv[1], int(sys.argv[2])
try:
    with open(path) as f:
        data = json.load(f)
    if not isinstance(data, dict):
        data = {}
except Exception:
    data = {}
if data.get("shared_context_framework_version") == version:
    sys.exit(1)
data["shared_context_framework_version"] = version
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
}

# Wire every rostered checkout that needs it, by shelling out to wire-repo.py.
# One implementation of the wiring logic, still runnable standalone for a repo
# that is not on the roster yet.
write_repo_wiring() {
  local wire_repo="$shared_context_root/framework/bin/wire-repo.py"
  if [[ ! -f "$wire_repo" ]] || ! command -v python3 >/dev/null 2>&1; then
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_red" "blocked" "$color_reset" \
      "$color_dim" "(wire-repo.py or python3 unavailable; wire repos by hand)" "$color_reset"
    return
  fi

  local state identity cwd role any=0
  while IFS=$'\t' read -r state identity cwd role; do
    [[ -z "$state" ]] && continue
    any=1
    case "$state" in
      wired)
        printf "  %s%-7s%s %s%s%s\n" \
          "$color_dim" "skip" "$color_reset" \
          "$color_dim" "$identity (already wired)" "$color_reset"
        ;;
      absent)
        printf "  %s%-7s%s %s%s%s\n" \
          "$color_dim" "skip" "$color_reset" \
          "$color_dim" "$identity (CWD not on this machine: $cwd)" "$color_reset"
        ;;
      shared)
        # The identity marker is genuinely ambiguous here — several identities
        # share this checkout and the last writer would win. The *version*
        # marker is not: both identities read the same artefact grammar, and
        # leaving it stale makes the skip rule re-read README §7 (~4.7k tokens)
        # on every session in this repo. Sync that much, skip the rest.
        if sync_version_marker "$cwd"; then
          printf "  %s%-7s%s %s%s%s\n" \
            "$color_green" "version" "$color_reset" \
            "$color_cyan" "$identity — version marker synced (identity left unset: shared CWD)" "$color_reset"
        else
          printf "  %s%-7s%s %s%s%s\n" \
            "$color_dim" "skip" "$color_reset" \
            "$color_dim" "$identity (version marker already current; identity is per-session via --as)" "$color_reset"
        fi
        ;;
      unwired)
        if python3 "$wire_repo" "$cwd" "$identity" "$role" >/dev/null 2>&1; then
          printf "  %s%-7s%s %s%s%s\n" \
            "$color_green" "wire" "$color_reset" \
            "$color_cyan" "$identity -> $cwd" "$color_reset"
        else
          printf "  %s%-7s%s %s%s%s\n" \
            "$color_red" "failed" "$color_reset" \
            "$color_dim" "$identity — rerun: wire-repo.sh '$cwd' $identity" "$color_reset"
        fi
        ;;
    esac
  done < <(read_agents_roster)

  if (( ! any )); then
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_dim" "skip" "$color_reset" \
      "$color_dim" "(no repos listed in AGENTS.md yet)" "$color_reset"
  fi
}

# Re-stamp the canonical shared blocks into the command files. Runs before the
# rest of apply so the symlinked commands pick up the current wording.
write_command_blocks() {
  local script="$shared_context_root/framework/bin/sync-command-blocks.mjs"
  if [[ ! -f "$script" ]] || ! command -v node >/dev/null 2>&1; then
    return
  fi

  local output status
  output="$(node "$script" 2>&1)"
  status=$?
  if (( status != 0 )); then
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_red" "blocked" "$color_reset" \
      "$color_dim" "shared blocks: $output" "$color_reset"
    return
  fi
  if [[ "$output" == Already* ]]; then
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_dim" "skip" "$color_reset" \
      "$color_dim" "$output" "$color_reset"
  else
    printf "  %s%-7s%s %s%s%s\n" \
      "$color_green" "stamp" "$color_reset" \
      "$color_cyan" "$output" "$color_reset"
  fi
}

print_horizontal_rule() {
  printf '%s──────────────────────────────────────────────────────────%s\n' \
    "$color_dim" "$color_reset"
}

# ---- printers ----

# Deliberately loud when there are updates: these are changes the user is
# already running, not changes they can choose.
print_update_summary_line() {
  if (( ! update_tracking_available )); then
    echo "  ${color_yellow}command updates${color_reset} ${color_dim}not tracked (needs python3 and shasum)${color_reset}"
    return
  fi

  if (( ! sync_state_present )); then
    echo "  ${color_yellow}command updates${color_reset} ${color_dim}no sync record yet — apply starts tracking ('u' for why this matters)${color_reset}"
    return
  fi

  local updated_count added_count dropped_count changed_total
  updated_count="$(count_update_state updated)"
  added_count="$(count_update_state added)"
  dropped_count="${#dropped_command_names[@]}"
  changed_total=$((updated_count + added_count + dropped_count))

  if (( changed_total == 0 )); then
    echo "  ${color_green}command updates${color_reset} ${color_dim}none since your last sync (${sync_state_synced_at:-unknown})${color_reset}"
  else
    echo "  ${color_yellow}command updates${color_reset} ${color_dim}${updated_count} changed, ${added_count} new, ${dropped_count} removed since ${sync_state_synced_at:-your last sync} — 'u' for detail${color_reset}"
  fi
}

# The notification the script previously never gave: which commands changed
# under the user, whether those changes are already live, and which ones still
# need an apply to reach their sessions.
print_updates_detail() {
  echo "${color_bold}Command updates${color_reset} ${color_dim}(framework/commands vs. your last sync):${color_reset}"

  if (( ! update_tracking_available )); then
    echo "  ${color_yellow}Not tracked on this machine.${color_reset} ${color_dim}Needs python3 and shasum (or sha256sum).${color_reset}"
    return 0
  fi

  if (( ! sync_state_present )); then
    echo
    echo "  ${color_yellow}No sync record on this machine yet.${color_reset}"
    echo "  ${color_dim}Commands are symlinks, so a framework edit reaches your sessions the"
    echo "  moment it lands — no apply needed, and until now no notice either."
    echo "  Run 'apply' to stamp a record; after that this screen names every"
    echo "  command that changed since.${color_reset}"
    print_out_of_sync_detail
    return 0
  fi

  echo "  ${color_dim}last sync ${sync_state_synced_at:-unknown}${sync_state_commit:+ at commit ${sync_state_commit:0:7}}${color_reset}"
  if [[ -n "$sync_state_root" && "$sync_state_root" != "$shared_context_root" ]]; then
    echo "  ${color_dim}(that record was written against ${sync_state_root})${color_reset}"
  fi

  local index name state action listed=0
  for index in "${!source_files[@]}"; do
    state="${update_states[$index]}"
    [[ "$state" == "updated" || "$state" == "added" ]] || continue
    if (( ! listed )); then
      echo
      listed=1
    fi
    name="$(basename "${source_files[$index]}")"
    action="${classified_actions[$index]}"
    printf "  %-22s %s%-9s%s %s%s%s\n" \
      "$name" \
      "$color_yellow" "$state" "$color_reset" \
      "$color_dim" "$(describe_liveness "$action")" "$color_reset"
  done

  local dropped_name
  for dropped_name in "${dropped_command_names[@]}"; do
    if (( ! listed )); then
      echo
      listed=1
    fi
    printf "  %-22s %s%-9s%s %s%s%s\n" \
      "$dropped_name" \
      "$color_yellow" "removed" "$color_reset" \
      "$color_dim" "gone from the framework — delete the stale entry in $destination_directory" "$color_reset"
  done

  if (( ! listed )); then
    echo
    echo "  ${color_green}Nothing changed since your last sync.${color_reset}"
  fi

  print_update_commit_log
  print_out_of_sync_detail
}

# Commit subjects are the closest thing to a changelog the framework has, and
# read far better than a hash pair.
# Every guard returns an explicit 0 because under `set -e` a bare `return` would
# carry the failed test's status out and kill the script mid-report.
print_update_commit_log() {
  [[ -n "$sync_state_commit" ]] || return 0
  command -v git >/dev/null 2>&1 || return 0
  git -C "$shared_context_root" rev-parse --verify --quiet "${sync_state_commit}^{commit}" >/dev/null 2>&1 || return 0

  local commit_log
  commit_log="$(git -C "$shared_context_root" log --oneline "${sync_state_commit}..HEAD" -- \
    "$source_directory" "$shared_context_root/framework/command-blocks.md" 2>/dev/null || true)"
  [[ -n "$commit_log" ]] || return 0

  echo
  echo "  ${color_bold}Commits touching commands since then:${color_reset}"
  local log_line
  while IFS= read -r log_line; do
    [[ -z "$log_line" ]] && continue
    echo "    ${color_dim}${log_line}${color_reset}"
  done <<<"$commit_log"
}

# Which commands are not yet reaching the user's sessions, named rather than
# counted — the counts in the summary do not say which files to look at.
print_out_of_sync_detail() {
  local index action name note printed=0
  for index in "${!source_files[@]}"; do
    action="${classified_actions[$index]}"
    [[ "$action" == "in_sync" ]] && continue
    if (( ! printed )); then
      echo
      echo "${color_bold}Out of sync${color_reset} ${color_dim}(not what your sessions load):${color_reset}"
      printed=1
    fi
    name="$(basename "${source_files[$index]}")"
    note="${classified_notes[$index]}"
    printf "  %-22s %s%-13s%s %s%s%s\n" \
      "$name" \
      "$(state_color "$action")" "$action" "$color_reset" \
      "$color_dim" "$note" "$color_reset"
  done

  if (( printed )); then
    echo
    echo "  ${color_dim}Run 'apply' to sync these ('force' for copy_drift).${color_reset}"
  fi
}

print_status_summary() {
  local in_sync_count=0 drift_count=0 missing_count=0
  local copy_in_sync_count=0 copy_drift_count=0 conflict_count=0
  local action
  for action in "${classified_actions[@]}"; do
    case "$action" in
      in_sync)      in_sync_count=$((in_sync_count + 1)) ;;
      drift)        drift_count=$((drift_count + 1)) ;;
      missing)      missing_count=$((missing_count + 1)) ;;
      copy_in_sync) copy_in_sync_count=$((copy_in_sync_count + 1)) ;;
      copy_drift)   copy_drift_count=$((copy_drift_count + 1)) ;;
      conflict)     conflict_count=$((conflict_count + 1)) ;;
    esac
  done

  local needs_apply_count=$((drift_count + missing_count + copy_in_sync_count + copy_drift_count))

  echo "${color_bold}Target:${color_reset} ${color_cyan}${destination_directory}${color_reset}"
  echo "  ${color_green}${in_sync_count}${color_reset} in sync, ${color_yellow}${needs_apply_count}${color_reset} need apply, ${color_red}${conflict_count}${color_reset} conflict(s), ${color_dim}${#untouched_basenames[@]} untouched${color_reset}."
  if (( copy_drift_count > 0 )); then
    echo "  ${color_dim}(${copy_drift_count} of those need 'force' — they differ from source.)${color_reset}"
  fi

  local current_global_root
  current_global_root="$(read_global_shared_context_root)"
  if [[ "$current_global_root" == "$shared_context_root" ]]; then
    echo "  ${color_green}shared_context_root${color_reset} ${color_dim}set in ${claude_settings_file}${color_reset}"
  elif [[ -z "$current_global_root" ]]; then
    echo "  ${color_yellow}shared_context_root${color_reset} ${color_dim}not set (apply will write it to ${claude_settings_file})${color_reset}"
  else
    echo "  ${color_yellow}shared_context_root${color_reset} ${color_dim}points elsewhere — ${current_global_root} (apply will update it)${color_reset}"
  fi

  local perm_state
  perm_state="$(count_shared_context_permissions_set)"
  local perm_set="${perm_state%/*}"
  local perm_total="${perm_state#*/}"
  if [[ "$perm_set" == "$perm_total" ]]; then
    echo "  ${color_green}shared-context perms${color_reset} ${color_dim}${perm_state} enrolled in ${claude_settings_file}${color_reset}"
  else
    echo "  ${color_yellow}shared-context perms${color_reset} ${color_dim}${perm_state} enrolled (apply will add the missing ones)${color_reset}"
  fi

  local hook_state hook_set hook_total
  hook_state="$(count_shared_context_hooks_set)"
  hook_set="${hook_state%/*}"
  hook_total="${hook_state#*/}"
  if [[ "$hook_set" == "unknown" ]]; then
    echo "  ${color_yellow}hooks${color_reset} ${color_dim}unknown (python3 not available)${color_reset}"
  elif [[ "$hook_set" == "$hook_total" ]]; then
    echo "  ${color_green}hooks${color_reset} ${color_dim}${hook_state} registered (index, lint, session-cursor)${color_reset}"
  else
    echo "  ${color_yellow}hooks${color_reset} ${color_dim}${hook_state} registered (apply will add the missing ones)${color_reset}"
  fi

  # Shared command blocks — a drifted copy is invisible from the command file
  # itself, and the version skip-rule makes the stale copy authoritative.
  if command -v node >/dev/null 2>&1 && [[ -f "$shared_context_root/framework/bin/sync-command-blocks.mjs" ]]; then
    if node "$shared_context_root/framework/bin/sync-command-blocks.mjs" --check -q >/dev/null 2>&1; then
      echo "  ${color_green}command blocks${color_reset} ${color_dim}shared blocks in sync${color_reset}"
    else
      echo "  ${color_yellow}command blocks${color_reset} ${color_dim}drifted — apply will re-stamp them${color_reset}"
    fi
  fi

  print_update_summary_line

  local repo_state repo_wired repo_total repo_absent repo_shared repo_note
  repo_state="$(count_repos_wired)"
  IFS='/' read -r repo_wired repo_total repo_absent repo_shared <<<"$repo_state"
  repo_note=""
  (( repo_absent > 0 )) && repo_note+=", ${repo_absent} not on this machine"
  (( repo_shared > 0 )) && repo_note+=", ${repo_shared} multi-identity (version only; identity per session)"
  if (( repo_total == 0 )); then
    echo "  ${color_dim}repos${color_reset} ${color_dim}none listed in AGENTS.md yet${color_reset}"
  elif (( repo_wired + repo_absent + repo_shared == repo_total )); then
    echo "  ${color_green}repos${color_reset} ${color_dim}${repo_wired}/${repo_total} wired${repo_note}${color_reset}"
  else
    echo "  ${color_yellow}repos${color_reset} ${color_dim}${repo_wired}/${repo_total} wired${repo_note} (apply will wire the rest)${color_reset}"
  fi
}

# Menu data, shared by print_menu (full, with descriptions) and
# print_menu_compact (one-line bracketed shortcuts). Format per entry:
#   "<shortcut>|<command name>|<description>"
menu_entries=(
  "s|status|per-file states (compact)"
  "p|plan|plan with target paths and notes"
  "d|diff|unified diff for drifting files (optional: d <name>)"
  "u|updates|commands that changed since your last sync"
  "a|apply|create symlinks for in_sync, missing, drift, copy_in_sync"
  "f|force|apply, plus replace copy_drift files (.bak backups first)"
  "r|refresh|re-scan the destination directory"
  "h|help|state glossary and environment overrides"
  "q|quit|leave the script"
)

print_menu() {
  echo "${color_bold}Commands:${color_reset}"
  local entry shortcut name description
  for entry in "${menu_entries[@]}"; do
    IFS='|' read -r shortcut name description <<<"$entry"
    printf "  %s%s%s  %s%-7s%s  %s%s%s\n" \
      "$color_bold$color_cyan" "$shortcut" "$color_reset" \
      "$color_bold" "$name" "$color_reset" \
      "$color_dim" "$description" "$color_reset"
  done
}

# Single-line reminder of the same menu, designed to sit just above the
# prompt so the user never needs to scroll up to remember the shortcuts.
# Each entry renders as "[X]rest" — the bracketed letter is the key to
# press; the rest of the word is dimmed.
print_menu_compact() {
  local entry shortcut name description first_letter remaining_letters
  local rendered_line=""
  for entry in "${menu_entries[@]}"; do
    IFS='|' read -r shortcut name description <<<"$entry"
    first_letter="${name:0:1}"
    remaining_letters="${name:1}"
    if [[ -n "$rendered_line" ]]; then
      rendered_line+="  "
    fi
    rendered_line+="${color_dim}[${color_reset}${color_bold}${color_cyan}${first_letter}${color_reset}${color_dim}]${remaining_letters}${color_reset}"
  done
  echo "$rendered_line"
}

print_status_detail() {
  echo "${color_bold}Target:${color_reset} ${color_cyan}${destination_directory}${color_reset}"
  echo
  local index action action_color name
  for index in "${!source_files[@]}"; do
    action="${classified_actions[$index]}"
    action_color="$(state_color "$action")"
    name="$(basename "${source_files[$index]}")"
    printf "  %-22s %s%s%s\n" "$name" "$action_color" "$action" "$color_reset"
  done

  if (( ${#untouched_basenames[@]} > 0 )); then
    echo
    echo "${color_bold}Untouched in target${color_reset} ${color_dim}(no source counterpart):${color_reset}"
    local untouched_entry
    for untouched_entry in "${untouched_basenames[@]}"; do
      echo "  ${color_dim}${untouched_entry}${color_reset}"
    done
  fi

  print_repo_roster_detail
}

# Per-repo wiring state, listed under the file states in `status`.
print_repo_roster_detail() {
  local rows=()
  while IFS= read -r line; do rows+=("$line"); done < <(read_agents_roster)
  (( ${#rows[@]} == 0 )) && return

  echo
  echo "${color_bold}Repos in AGENTS.md${color_reset} ${color_dim}(apply wires the unwired ones):${color_reset}"
  local row state identity cwd role state_color note
  for row in "${rows[@]}"; do
    IFS=$'\t' read -r state identity cwd role <<<"$row"
    note=""
    case "$state" in
      wired)   state_color="$color_green" ;;
      unwired) state_color="$color_yellow" ;;
      shared)  state_color="$color_yellow"; note="$cwd" ;;
      absent)  state_color="$color_dim";    note="$cwd" ;;
      *)       state_color="$color_dim" ;;
    esac
    printf "  %-24s %s%-8s%s %s%s%s\n" \
      "$identity" \
      "$state_color" "$state" "$color_reset" \
      "$color_dim" "$note" "$color_reset"
  done
}

print_plan_detail() {
  echo "${color_bold}Source:${color_reset} ${color_cyan}${source_directory}${color_reset}"
  echo "${color_bold}Target:${color_reset} ${color_cyan}${destination_directory}${color_reset}"
  echo

  local index source_file action note name action_color padded_action
  for index in "${!source_files[@]}"; do
    source_file="${source_files[$index]}"
    action="${classified_actions[$index]}"
    note="${classified_notes[$index]}"
    name="$(basename "$source_file")"
    action_color="$(state_color "$action")"
    printf -v padded_action "%-15s" "$action"

    printf "  %-22s %s%s%s %s%s%s\n" \
      "$name" \
      "$action_color" "$padded_action" "$color_reset" \
      "$color_dim" "$note" "$color_reset"
    if [[ "$action" != "conflict" ]]; then
      printf "    %s-> %s%s\n" "$color_dim" "$source_file" "$color_reset"
    fi
  done

  if (( ${#untouched_basenames[@]} > 0 )); then
    echo
    echo "${color_bold}Untouched in target${color_reset} ${color_dim}(no source counterpart):${color_reset}"
    local untouched_entry
    for untouched_entry in "${untouched_basenames[@]}"; do
      echo "  ${color_dim}${untouched_entry}${color_reset}"
    done
  fi
}

print_diff_for_drifting() {
  local requested_name="${1:-}"
  if [[ -n "$requested_name" && "$requested_name" != *.md ]]; then
    requested_name="$requested_name.md"
  fi

  local printed_any=0 index source_file action name destination_path
  for index in "${!source_files[@]}"; do
    source_file="${source_files[$index]}"
    action="${classified_actions[$index]}"
    name="$(basename "$source_file")"

    if [[ "$action" != "copy_drift" ]]; then
      continue
    fi
    if [[ -n "$requested_name" && "$requested_name" != "$name" ]]; then
      continue
    fi

    destination_path="$destination_directory/$name"
    echo "${color_bold}${color_cyan}=== ${name} ===${color_reset}"

    if (( diff_colors_enabled )); then
      { diff -u "$destination_path" "$source_file" || true; } | awk \
        -v bold="$color_bold" \
        -v red="$color_red" \
        -v green="$color_green" \
        -v cyan="$color_cyan" \
        -v reset="$color_reset" '
          /^---|^\+\+\+/ { print bold $0 reset; next }
          /^@@/          { print cyan $0 reset; next }
          /^\+/          { print green $0 reset; next }
          /^-/           { print red $0 reset; next }
                         { print }
        '
    else
      diff -u "$destination_path" "$source_file" || true
    fi

    echo
    printed_any=1
  done

  if (( ! printed_any )); then
    if [[ -n "$requested_name" ]]; then
      echo "${color_yellow}no drifting file named '${requested_name}'${color_reset} (try 'status' to list)."
    else
      echo "${color_green}no drifting files; nothing to diff.${color_reset}"
    fi
  fi
}

apply_changes_to_destination() {
  local replace_drift="${1:-0}"

  local applied_count=0 deferred_count=0 blocked_count=0
  local backup_paths=()
  local index source_file action name destination_path verb note verb_color padded_verb

  for index in "${!source_files[@]}"; do
    source_file="${source_files[$index]}"
    action="${classified_actions[$index]}"
    name="$(basename "$source_file")"
    destination_path="$destination_directory/$name"

    case "$action" in
      in_sync)
        verb="skip"
        note="(already linked)"
        ;;
      drift)
        ln -sfn "$source_file" "$destination_path"
        verb="repoint"
        note="(symlink updated)"
        applied_count=$((applied_count + 1))
        ;;
      missing)
        ln -s "$source_file" "$destination_path"
        verb="create"
        note="(symlink created)"
        applied_count=$((applied_count + 1))
        ;;
      copy_in_sync)
        rm -f -- "$destination_path"
        ln -s "$source_file" "$destination_path"
        verb="replace"
        note="(identical copy -> symlink)"
        applied_count=$((applied_count + 1))
        ;;
      copy_drift)
        if (( replace_drift )); then
          cp -- "$destination_path" "$destination_path.bak"
          rm -f -- "$destination_path"
          ln -s "$source_file" "$destination_path"
          backup_paths+=("$destination_path.bak")
          verb="replace"
          note="(backup written, then -> symlink)"
          applied_count=$((applied_count + 1))
        else
          verb="defer"
          note="(differs from source; use 'force' to overwrite)"
          deferred_count=$((deferred_count + 1))
        fi
        ;;
      conflict)
        verb="blocked"
        note="(unsupported file type; manual fix needed)"
        blocked_count=$((blocked_count + 1))
        ;;
    esac

    verb_color="$(outcome_color "$verb")"
    printf -v padded_verb "%-9s" "$verb"
    printf "  %-22s %s%s%s %s%s%s\n" \
      "$name" \
      "$verb_color" "$padded_verb" "$color_reset" \
      "$color_dim" "$note" "$color_reset"
  done

  write_command_blocks
  write_global_shared_context_root
  write_global_shared_context_permissions
  write_global_shared_context_hooks
  write_repo_wiring
  write_sync_state

  echo
  echo "${color_bold}Applied ${color_green}${applied_count}${color_reset}${color_bold} change(s).${color_reset}"
  if (( deferred_count > 0 )); then
    echo "${color_yellow}${deferred_count} file(s) deferred${color_reset} — run 'force' to replace them (with .bak backups)."
  fi
  if (( blocked_count > 0 )); then
    echo "${color_red}${blocked_count} file(s) blocked${color_reset} — see 'blocked' lines above for the reason."
  fi

  if (( ${#backup_paths[@]} > 0 )); then
    echo
    echo "${color_bold}Backups written${color_reset} ${color_dim}(restore one with: mv FILE.bak FILE):${color_reset}"
    local backup_path
    for backup_path in "${backup_paths[@]}"; do
      echo "  ${color_dim}${backup_path}${color_reset}"
    done
  fi
}

print_help_screen() {
  echo "${color_bold}State glossary${color_reset} ${color_dim}(shown in 'status' and 'plan'):${color_reset}"
  echo
  echo "  ${color_green}in_sync${color_reset}         symlink already points to the framework source"
  echo "  ${color_yellow}drift${color_reset}           symlink exists but points somewhere else;"
  echo "                  apply will repoint it"
  echo "  ${color_yellow}missing${color_reset}         no entry at destination yet;"
  echo "                  apply will create the symlink"
  echo "  ${color_yellow}copy_in_sync${color_reset}    regular file whose content matches source;"
  echo "                  apply replaces it with a symlink (safe — same bytes)"
  echo "  ${color_yellow}copy_drift${color_reset}      regular file whose content differs from source;"
  echo "                  force replaces it with a symlink (writes .bak first)"
  echo "  ${color_red}conflict${color_reset}        something else at the destination (e.g. a directory);"
  echo "                  needs manual fix — this script never touches these"
  echo
  echo "${color_dim}Files in the target directory that have no counterpart in${color_reset}"
  echo "${color_dim}framework/commands/ are never touched. Run 'status' to see them listed.${color_reset}"
  echo
  echo "${color_bold}Command updates${color_reset} ${color_dim}(shown in 'updates'):${color_reset}"
  echo
  echo "  ${color_dim}Linked commands are symlinks, so a framework edit is live in your${color_reset}"
  echo "  ${color_dim}sessions with no apply and no prompt. 'apply' records a content hash${color_reset}"
  echo "  ${color_dim}per command in ${sync_state_file};${color_reset}"
  echo "  ${color_dim}later runs compare against it and name what changed underneath you.${color_reset}"
  echo "  ${color_yellow}updated${color_reset}         content changed since your last sync"
  echo "  ${color_yellow}added${color_reset}           command did not exist at your last sync"
  echo "  ${color_yellow}removed${color_reset}         recorded command is gone from the framework"
  echo
  echo "${color_bold}Environment overrides:${color_reset}"
  echo "  ${color_cyan}SHARED_CONTEXT_ROOT${color_reset}   override the shared-context root"
  echo "                        ${color_dim}(default: this script's grandparent directory)${color_reset}"
  echo "  ${color_cyan}CLAUDE_COMMANDS_DIR${color_reset}   override the target directory"
  echo "                        ${color_dim}(default: ~/.claude/commands)${color_reset}"
  echo "  ${color_cyan}CLAUDE_SETTINGS_FILE${color_reset}  override the global Claude settings file"
  echo "                        ${color_dim}(default: ~/.claude/settings.json — apply writes shared_context_root${color_reset}"
  echo "                        ${color_dim} and the shared-context permission bundle here)${color_reset}"
  echo "  ${color_cyan}SHARED_CONTEXT_SYNC_STATE_FILE${color_reset}"
  echo "                        override where the sync record is kept"
  echo "                        ${color_dim}(default: alongside the settings file)${color_reset}"
  echo "  ${color_cyan}NO_COLOR${color_reset}              set to disable color output"
}

# ---- main loop ----

echo "${color_bold}setup-claude.sh${color_reset} ${color_dim}— link framework commands into ~/.claude/commands/${color_reset}"
echo
reclassify_destination_state
print_status_summary

# Unprompted, because a summary line the user has to decode into a keystroke is
# not a notification and these are changes they are already running.
if (( ! sync_state_present )) || (( $(count_changed_commands) > 0 )); then
  echo
  print_horizontal_rule
  print_updates_detail
fi

echo
print_menu

while true; do
  echo
  prompt_string="${color_dim}[h for help]${color_reset} ${color_bold}${color_cyan}>${color_reset} "
  if ! read -r -p "$prompt_string" user_input_line; then
    echo
    break
  fi

  if [[ -z "$user_input_line" ]]; then
    continue
  fi

  read -r user_command remaining_input <<<"$user_input_line"

  case "$user_command" in
    s|status)
      print_status_detail
      ;;
    p|plan)
      print_plan_detail
      ;;
    d|diff)
      print_diff_for_drifting "$remaining_input"
      ;;
    u|updates)
      print_updates_detail
      ;;
    a|apply)
      apply_changes_to_destination 0
      reclassify_destination_state
      ;;
    f|force)
      confirm_prompt="${color_yellow}About to replace drifting files${color_reset} (a .bak backup is written for each). ${color_bold}Confirm? [y/N]:${color_reset} "
      read -r -p "$confirm_prompt" confirmation_response
      if [[ "$confirmation_response" == "y" || "$confirmation_response" == "Y" ]]; then
        apply_changes_to_destination 1
        reclassify_destination_state
      else
        echo "${color_dim}(force cancelled)${color_reset}"
      fi
      ;;
    r|refresh)
      reclassify_destination_state
      echo "${color_dim}Re-scanned destination.${color_reset}"
      ;;
    h|help)
      print_help_screen
      ;;
    q|quit|exit)
      echo "${color_dim}bye.${color_reset}"
      break
      ;;
    *)
      echo "${color_red}unknown command:${color_reset} '${user_command}' ${color_dim}(type 'h' for the menu).${color_reset}"
      ;;
  esac

  echo
  print_horizontal_rule
  print_status_summary
  echo
  print_menu_compact
done
