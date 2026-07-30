#!/usr/bin/env bash
# PostToolUse hook entrypoint: rebuild the agent-facing `_index.md` files
# whenever a write happens under shared-context/features/. Cheap, no LLM.
#
# Safety net only — every skill that writes feature state already ends with
# `build-index.mjs`. This catches the writes that happen outside a skill.
# It deliberately does NOT render the dashboard: that's optional sugar, run
# on demand via /dashboard. (Filename kept for hooks already wired in repos.)
#
# Reads the hook JSON payload from stdin and exits 0 silently if the
# write doesn't touch our features tree.

set -euo pipefail

# Derive the shared-context repo root from this script's location.
# Layout: <repo-root>/framework/bin/hook-render.sh
SHARED_CONTEXT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FEATURES_PREFIX="${SHARED_CONTEXT_ROOT}/features/"

# Read the hook payload. Claude Code passes tool input as JSON on stdin.
PAYLOAD="$(cat || true)"

# Extract file_path with grep + sed (no jq dependency). Both Write and Edit
# tools use the `file_path` parameter. We look at tool_input.file_path.
FILE_PATH="$(printf '%s' "$PAYLOAD" \
  | grep -o '"file_path"[[:space:]]*:[[:space:]]*"[^"]*"' \
  | head -1 \
  | sed -E 's/.*"file_path"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/' || true)"

# If we can't parse, bail silently — never block the user's work.
[ -z "${FILE_PATH:-}" ] && exit 0

# Only fire for writes inside shared-context/features/.
case "$FILE_PATH" in
  "$FEATURES_PREFIX"*) : ;;
  *) exit 0 ;;
esac

# Don't react to writes the generators themselves produce (would loop):
# per-feature _index.md, the root dashboard, the standalone feature pages,
# and the lazy-loaded fragment files.
case "$FILE_PATH" in
  "$SHARED_CONTEXT_ROOT/dashboard.html") exit 0 ;;
  "$FEATURES_PREFIX"*/_index.md) exit 0 ;;
  "$FEATURES_PREFIX"*/dashboard.html) exit 0 ;;
  "$FEATURES_PREFIX"*/dashboard-fragment.html) exit 0 ;;
  "$FEATURES_PREFIX"*/browse-fragment.html) exit 0 ;;
esac

# Scope the rebuild to the feature that was written, when we can name it.
SLUG="$(printf '%s' "$FILE_PATH" | sed -nE "s|^$FEATURES_PREFIX([^/]+)/.*|\1|p")"

# Build. Errors go to stderr but never fail the hook.
if ! node "$SHARED_CONTEXT_ROOT/framework/bin/build-index.mjs" ${SLUG:+"$SLUG"} --quiet >/dev/null 2>&1; then
  echo "build-index failed (non-blocking)" >&2
fi

exit 0
