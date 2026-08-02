#!/usr/bin/env python3
"""One-shot repo wiring for shared-context participation.

**Prefer `setup-claude.sh`.** It is the single setup entry point: it reconciles
the whole AGENTS.md roster and calls this script for every checkout that needs
wiring, alongside the command symlinks and the global settings. Run this
directly only to wire a repo that is not on the roster yet — the first time a
new repo or a fresh git worktree joins.

Wires a single repo so its agents can write into the shared-context features
tree without per-file approval prompts and so the orchestrator dashboard sees
the repo. Idempotent — re-running is safe and prints what it would (re)do.

Performs four edits, in order, against an already-checked-out repo:

  1. <repo>/.claude/settings.local.json
       permissions.allow + identity marker + framework version marker, plus
       any of the three hooks (PreToolUse → hook-lint.sh, PostToolUse →
       hook-render.sh, SessionEnd → hook-session-cursor.sh) that setup-claude.sh
       has not already registered globally. Normally it has, so no local hook
       entry is written — wiring one in both places runs it twice per write.
  2. <repo>/CLAUDE.md
       Appends a one-line pointer at "Cross-repo coordination lives at …"
       if not already present. Creates the file if it doesn't exist.
  3. <shared-context-root>/AGENTS.md
       Appends a roster row for the new identity if not already present.

Run from anywhere; the shared-context root is derived from this script's
location. Pass the repo CWD as an absolute path.

The CWD may be a git worktree rather than the primary checkout: that is how one
repo hosts several identities at once, one per worktree. Wire each separately —
the identity marker is per checkout, and a fresh worktree starts with no
.claude/ directory at all when the repo gitignores it.

Usage:
  wire-repo.py <repo-cwd> <identity> [<one-line role>]

Examples:
  wire-repo.py /Users/me/MSN/app-gateway app-gateway "Flutter-facing BFF"
  wire-repo.py "$(pwd)" my-service "Owns thing X"
  wire-repo.py /Users/me/MSN/monorepo-billing billing "Owns the billing module"

Exit codes:
  0  success (something was changed, or all four already in sync)
  1  argument or path error
  2  filesystem / parse error
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

# Resolved once. Layout assumption: framework/bin/wire-repo.py.
SCRIPT_PATH = Path(__file__).resolve()
SHARED_CONTEXT_ROOT = SCRIPT_PATH.parent.parent.parent
FRAMEWORK_VERSION = 6

# Hook payloads applied to a repo's settings.local.json. The matcher / command
# pairs are stable across repos; only SHARED_CONTEXT_ROOT varies.
LINT_HOOK_RELATIVE = "framework/bin/hook-lint.sh"
RENDER_HOOK_RELATIVE = "framework/bin/hook-render.sh"
SESSION_CURSOR_HOOK_RELATIVE = "framework/bin/hook-session-cursor.sh"


def info(msg: str) -> None:
    print(f"  {msg}")


def step(msg: str) -> None:
    print(f"\n→ {msg}")


def fail(msg: str, code: int = 2) -> None:
    sys.stderr.write(f"wire-repo: {msg}\n")
    sys.exit(code)


def load_json(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text() or "{}")
    except json.JSONDecodeError as exc:
        fail(f"could not parse {path}: {exc}")
    return {}  # unreachable


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n")


def has_broader_perm(allow_list: list[str], pattern: str) -> bool:
    """Treat a bare `*` (or the exact pattern) as already covering this need."""
    if pattern in allow_list:
        return True
    return "*" in allow_list


def hook_registered_globally(event: str, command: str) -> bool:
    """Is `command` already registered under `event` in the user's global settings?

    Matches on the command path alone, ignoring the matcher — a machine that
    wired it by hand with a different matcher still counts as enrolled.
    """
    global_settings = Path(
        os.environ.get("CLAUDE_SETTINGS_FILE", Path.home() / ".claude" / "settings.json")
    )
    if not global_settings.is_file():
        return False
    try:
        data = json.loads(global_settings.read_text() or "{}")
    except json.JSONDecodeError:
        return False
    entries = data.get("hooks", {}).get(event, [])
    if not isinstance(entries, list):
        return False
    return any(
        hook.get("command") == command
        for entry in entries
        if isinstance(entry, dict)
        for hook in entry.get("hooks", [])
        if isinstance(hook, dict)
    )


def patch_settings_local(repo_dir: Path, identity: str) -> bool:
    """Update permissions, hooks, identity, and version marker. Returns True if mutated."""
    settings_path = repo_dir / ".claude" / "settings.local.json"
    data = load_json(settings_path)
    mutated = False

    # ---- permissions ----
    permissions = data.setdefault("permissions", {})
    allow = permissions.setdefault("allow", [])
    permissions.setdefault("deny", [])

    # `Edit(path)` is the only file-permission form the harness matches; it
    # covers every file-editing tool (Write, Edit, NotebookEdit). A
    # `Write(path)` rule is silently ignored and warned about at startup.
    needed_perms = [
        f"Read({SHARED_CONTEXT_ROOT}/**)",
        f"Edit({SHARED_CONTEXT_ROOT}/features/**)",
    ]
    for pattern in needed_perms:
        if has_broader_perm(allow, pattern):
            info(f"permission already present: {pattern}")
        else:
            allow.append(pattern)
            info(f"added permission: {pattern}")
            mutated = True

    # ---- hooks ----
    #
    # `setup-claude.sh` registers all three globally in ~/.claude/settings.json,
    # which covers every repo including this one, so the normal outcome here is
    # three "covered globally" lines and no local entries. Wiring a hook locally
    # as well would just run it twice per write. We still write the ones the
    # global registration is missing — an older machine, or a setup that skipped
    # step 1 — so a repo is never left unenforced.
    hooks = data.setdefault("hooks", {})
    lint_cmd = f"{SHARED_CONTEXT_ROOT}/{LINT_HOOK_RELATIVE}"

    # v4.1: lint also guards Bash artifact writes and owed.dsl Edits. Migrate
    # any pre-existing Write-only lint entry to the broader matcher.
    if remove_hook(hooks, "PreToolUse", matcher="Write", command=lint_cmd):
        info("removed legacy PreToolUse(Write) → hook-lint.sh entry")
        mutated = True

    hook_specs = [
        ("PreToolUse", "Write|Edit|Bash", LINT_HOOK_RELATIVE, "hook-lint.sh"),
        ("PostToolUse", "Write|Edit", RENDER_HOOK_RELATIVE, "hook-render.sh"),
        ("SessionEnd", None, SESSION_CURSOR_HOOK_RELATIVE, "hook-session-cursor.sh"),
    ]
    for event, matcher, relative, label in hook_specs:
        command = f"{SHARED_CONTEXT_ROOT}/{relative}"
        if hook_registered_globally(event, command):
            info(f"{event} → {label} covered globally (~/.claude/settings.json); not duplicating")
            continue
        if matcher is None:
            added = upsert_matcherless_hook(hooks, event, command=command)
        else:
            added = upsert_hook(hooks, event, matcher=matcher, command=command)
        if added:
            info(f"added {event} → {label} locally (not registered globally)")
            mutated = True
        else:
            info(f"{event} → {label} already wired locally")

    # Drop the key entirely rather than leaving `"hooks": {}` behind, which
    # reads as "hooks were considered and there are none".
    if not hooks:
        data.pop("hooks", None)

    # ---- identity marker ----
    # Per checkout, so a repo hosting several identities — one per module, one
    # per worktree — resolves without matching a path it shares with the others.
    # Overwritten on re-run: the last identity this checkout was wired as wins.
    if data.get("shared_context_identity") == identity:
        info(f"identity marker already = {identity}")
    else:
        previous = data.get("shared_context_identity")
        data["shared_context_identity"] = identity
        info(
            f"set shared_context_identity = {identity}"
            + (f" (was {previous})" if previous else "")
        )
        mutated = True

    # ---- framework version marker ----
    if data.get("shared_context_framework_version") == FRAMEWORK_VERSION:
        info(f"framework version marker already = {FRAMEWORK_VERSION}")
    else:
        data["shared_context_framework_version"] = FRAMEWORK_VERSION
        info(f"set shared_context_framework_version = {FRAMEWORK_VERSION}")
        mutated = True

    if mutated:
        write_json(settings_path, data)
        info(f"wrote {settings_path}")
    else:
        info("no changes to settings.local.json")

    return mutated


def upsert_hook(hooks: dict, event: str, *, matcher: str, command: str) -> bool:
    """Ensure `hooks[event]` has an entry with the given matcher+command. Adds
    a new command to an existing matcher entry, or a fresh entry if no
    matcher matches. Returns True if mutated."""
    entries = hooks.setdefault(event, [])
    for entry in entries:
        if entry.get("matcher") != matcher:
            continue
        commands_list = entry.setdefault("hooks", [])
        if any(h.get("command") == command for h in commands_list):
            return False
        commands_list.append({"type": "command", "command": command})
        return True
    entries.append({
        "matcher": matcher,
        "hooks": [{"type": "command", "command": command}],
    })
    return True


def remove_hook(hooks: dict, event: str, *, matcher: str, command: str) -> bool:
    """Remove `command` from the entry with `matcher` (dropping the entry if it
    empties). Used to migrate hooks to a new matcher. Returns True if mutated."""
    entries = hooks.get(event) or []
    for entry in entries:
        if entry.get("matcher") != matcher:
            continue
        commands_list = entry.get("hooks") or []
        remaining = [h for h in commands_list if h.get("command") != command]
        if len(remaining) == len(commands_list):
            return False
        if remaining:
            entry["hooks"] = remaining
        else:
            entries.remove(entry)
        return True
    return False


def upsert_matcherless_hook(hooks: dict, event: str, *, command: str) -> bool:
    """Ensure `hooks[event]` runs `command`. For events with no matcher
    concept (SessionStart/SessionEnd). Returns True if mutated."""
    entries = hooks.setdefault(event, [])
    for entry in entries:
        commands_list = entry.setdefault("hooks", [])
        if any(h.get("command") == command for h in commands_list):
            return False
    if entries:
        entries[0].setdefault("hooks", []).append({"type": "command", "command": command})
    else:
        entries.append({"hooks": [{"type": "command", "command": command}]})
    return True


def patch_claude_md(repo_dir: Path) -> bool:
    """Add the cross-repo pointer line to <repo>/CLAUDE.md. Returns True if mutated."""
    claude_md = repo_dir / "CLAUDE.md"
    pointer = (
        f"Cross-repo coordination lives at `{SHARED_CONTEXT_ROOT}`. "
        f"For any multi-repo feature, read its `framework/README.md` and root `AGENTS.md` before starting."
    )

    if claude_md.is_file():
        text = claude_md.read_text()
        if f"Cross-repo coordination lives at `{SHARED_CONTEXT_ROOT}`" in text:
            info(f"CLAUDE.md already points at {SHARED_CONTEXT_ROOT}")
            return False
        if not text.endswith("\n"):
            text += "\n"
        text += "\n" + pointer + "\n"
        claude_md.write_text(text)
        info(f"appended pointer line to {claude_md}")
        return True

    claude_md.write_text(pointer + "\n")
    info(f"created {claude_md} with pointer line")
    return True


# AGENTS.md roster table rows are pipe-separated. We append a new row before
# the closing `---` that terminates the table section.
AGENTS_TABLE_ROW = "| `{identity}`{pad_identity} | `{cwd}`{pad_cwd} | {role} |"


def patch_agents_md(repo_dir: Path, identity: str, role: str) -> bool:
    agents_md = SHARED_CONTEXT_ROOT / "AGENTS.md"
    if not agents_md.is_file():
        fail(f"AGENTS.md not found at {agents_md}")

    text = agents_md.read_text()
    if re.search(rf"^\|\s*`{re.escape(identity)}`\s*\|", text, re.MULTILINE):
        info(f"AGENTS.md already lists `{identity}`")
        return False

    # Find the roster table by locating the header line, then walk down until
    # we hit a non-row line. The first non-`|` line after the header is where
    # the row should land (we insert right before it to keep grouping tidy).
    lines = text.splitlines(keepends=True)
    insert_index = None
    in_table = False
    for index, line in enumerate(lines):
        if line.lstrip().startswith("| Repo identity"):
            in_table = True
            continue
        if in_table:
            if not line.lstrip().startswith("|"):
                insert_index = index
                break
    if insert_index is None:
        fail("could not locate roster table in AGENTS.md (expected header line `| Repo identity …`)")

    cwd = str(repo_dir)
    new_row = f"| `{identity}` | `{cwd}` | {role} |\n"
    lines.insert(insert_index, new_row)  # type: ignore[arg-type]
    agents_md.write_text("".join(lines))
    info(f"appended roster row for `{identity}` → {cwd}")
    return True


def parse_args(argv: list[str]) -> tuple[Path, str, str]:
    if len(argv) < 3 or argv[1] in ("-h", "--help"):
        sys.stderr.write(__doc__ or "")
        sys.exit(0 if argv[1:] == ["-h"] or argv[1:] == ["--help"] else 1)

    repo_cwd = Path(argv[1]).expanduser()
    if not repo_cwd.is_absolute():
        repo_cwd = repo_cwd.resolve()
    if not repo_cwd.is_dir():
        fail(f"repo CWD does not exist or is not a directory: {repo_cwd}", code=1)

    identity = argv[2]
    if not re.fullmatch(r"[a-z0-9-]+", identity):
        fail(f"identity must match [a-z0-9-]+ (got {identity!r})", code=1)

    role = argv[3] if len(argv) >= 4 else f"Owns the {identity} repo."
    return repo_cwd, identity, role


def main(argv: list[str]) -> int:
    repo_cwd, identity, role = parse_args(argv)

    print(f"Wiring repo: {repo_cwd}")
    print(f"  identity:  {identity}")
    print(f"  role:      {role}")
    print(f"  root:      {SHARED_CONTEXT_ROOT}")

    step("1. .claude/settings.local.json (permissions + hooks + identity + version marker)")
    patch_settings_local(repo_cwd, identity)

    step("2. CLAUDE.md (cross-repo pointer)")
    patch_claude_md(repo_cwd)

    step(f"3. AGENTS.md roster row at {SHARED_CONTEXT_ROOT}/AGENTS.md")
    patch_agents_md(repo_cwd, identity, role)

    print("\nDone. Restart any open Claude Code sessions in this repo so hooks reload.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
