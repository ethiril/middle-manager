#!/usr/bin/env bash
# PreToolUse hook entrypoint: dispatches to the Python implementation,
# which lints shared-context writes for word-count budgets and the
# AGENTS.md identity roster.
#
# Reads the hook JSON payload from stdin; passes it through unchanged.
# Default mode is block (exit 2 stops the write and the message reaches the
# agent as a system reminder). Set SHARED_CONTEXT_LINT_MODE=warn to downgrade
# to stderr-only warnings.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$SCRIPT_DIR/hook-lint.py"
