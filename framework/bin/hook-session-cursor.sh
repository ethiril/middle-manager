#!/usr/bin/env bash
# SessionEnd auto-cursor — the /handoff safety net.
#
# Zero agent-token cost: fires after the session ends (no model left to bill)
# and writes a *shadow cursor* for any feature this session touched but didn't
# cursor-write. Derived entirely from the diagnostics trace, so it requires
# diagnostics mode (hook-diagnostics.sh) to be enabled — without a trace there
# is nothing safe to derive, and the hook exits silently.
#
# What it never does: overwrite a cursor the agent wrote this session, move
# any cursor field backwards, or invent state (unknown fields carry forward
# from the previous cursor, or stay null). Shadow cursors carry `auto: true`
# so /resume and humans can tell them from a real handoff.
#
# Enable by wiring into .claude/settings.local.json alongside diagnostics:
#   {
#     "hooks": {
#       "SessionEnd": [
#         { "hooks": [ { "type": "command",
#           "command": "<shared-context-root>/framework/bin/hook-session-cursor.sh" } ] } ]
#     }
#   }
#
# Never blocks anything — always exits 0.

set +e

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SHARED_CONTEXT_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
INPUT="$(cat)"

python3 - "$INPUT" "$SHARED_CONTEXT_ROOT" <<'PY' 2>/dev/null
import json, sys, os, re, time, glob

raw, root = sys.argv[1], sys.argv[2]
try:
    payload = json.loads(raw)
except Exception:
    sys.exit(0)

session = payload.get("session_id") or ""
cwd = (payload.get("cwd") or "").rstrip("/")
if not session:
    sys.exit(0)

# --- Identity: the AGENTS.md row whose CWD matches this session's. ---------
# Ambiguous (0 or 2+ rows, e.g. the shared-context root's orchestrator +
# framework dual identity) -> skip; a wrong attribution is worse than none.
def roster_identity():
    path = os.path.join(root, "AGENTS.md")
    try:
        text = open(path).read()
    except Exception:
        return None
    matches = []
    for row in re.findall(r"^\|\s*`([a-z0-9-]+)`\s*\|\s*`([^`]+)`\s*\|", text, re.M):
        if row[1].rstrip("/") == cwd:
            matches.append(row[0])
    return matches[0] if len(matches) == 1 else None

repo = roster_identity()
if not repo:
    sys.exit(0)

FNAME_TS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}[-:]\d{2}[-:]\d{2}")

def newest(filenames):
    return max(filenames) if filenames else None

def fm_value(text, key):
    m = re.search(rf"^{key}:\s*(.*)$", text, re.M)
    return m.group(1).strip() if m else None

def fm_block(text, key):
    """Verbatim lines of a nested block value (e.g. contracts_synced map)."""
    lines = text.splitlines()
    for i, line in enumerate(lines):
        m = re.match(rf"^{key}:\s*(.*)$", line)
        if not m:
            continue
        if m.group(1).strip():
            return None  # inline value, not a block
        block = []
        j = i + 1
        while j < len(lines) and (lines[j].startswith(" ") or lines[j].startswith("\t")):
            block.append(lines[j])
            j += 1
        return block or None
    return None

def ts_key(name):
    """Sortable prefix for filename-vs-filename comparisons; None-safe."""
    if not name or name == "null":
        return ""
    return str(name)

# --- One shadow cursor per feature this session left a trace in. ------------
for trace_path in glob.glob(os.path.join(root, "features", "*", ".diagnostics", f"{session}.trace")):
    feature_dir = os.path.dirname(os.path.dirname(trace_path))
    slug = os.path.basename(feature_dir)
    cursor_path = os.path.join(feature_dir, "cursors", repo, "current.md")

    try:
        events = [line.rstrip("\n").split("\t") for line in open(trace_path)]
    except Exception:
        continue
    events = [e for e in events if len(e) >= 4]

    # The agent wrote its own cursor this session -> nothing to do here.
    cursor_suffix = f"cursors/{repo}/current.md"
    if any(e[1] in ("Write", "Edit") and e[3].endswith(cursor_suffix) for e in events):
        continue

    # Files this session read or wrote, bucketed by feature folder.
    def touched(folder):
        out = []
        marker = f"features/{slug}/{folder}/"
        for e in events:
            if e[1] not in ("Read", "Write", "Edit"):
                continue
            idx = e[3].find(marker)
            if idx == -1:
                continue
            name = e[3][idx + len(marker):].split("/")[0]
            if FNAME_TS.match(name):
                out.append(name)
        return out

    log_files = touched("log")
    pivot_files = [f for f in log_files if re.search(r"-(pv|pivot)[-.]", f)]
    checkpoint_files = touched("orchestrator")
    decision_files = touched("decisions")

    prev = ""
    try:
        prev = open(cursor_path).read()
    except Exception:
        pass

    prev_log = fm_value(prev, "last_log_read")
    prev_pivot = fm_value(prev, "last_pivot_read")
    prev_checkpoint = fm_value(prev, "last_checkpoint_read")
    prev_decision = fm_value(prev, "last_decision_read")
    prev_contracts_block = fm_block(prev, "contracts_synced")
    prev_contracts_inline = fm_value(prev, "contracts_synced")

    def advance(prev_value, derived_value):
        candidates = [v for v in (prev_value, derived_value) if v and v != "null"]
        return max(candidates, key=ts_key) if candidates else "null"

    last_log = advance(prev_log, newest(log_files))
    if last_log == "null":
        continue  # nothing meaningful to bookmark; no cursor beats an empty one

    last_pivot = advance(prev_pivot, newest(pivot_files))
    last_checkpoint = advance(prev_checkpoint, newest(checkpoint_files))
    last_decision = advance(prev_decision, newest(decision_files))

    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    lines = [
        "---",
        "type: cursor",
        f"repo: {repo}",
        f"at: {now}",
        "auto: true",
        f"last_checkpoint_read: {last_checkpoint}",
        f"last_log_read: {last_log}",
        f"last_pivot_read: {last_pivot}",
    ]
    if prev_contracts_block:
        lines.append("contracts_synced:")
        lines.extend(prev_contracts_block)
    elif prev_contracts_inline and prev_contracts_inline not in ("", "[]", "null"):
        lines.append(f"contracts_synced: {prev_contracts_inline}")
    else:
        lines.append("contracts_synced: {}")
    # Keep the previous cursor's one-line body note — it's the "what to
    # remember" the last real handoff left; the auto marker rides after it.
    prev_note = ""
    prev_body = re.search(r"^---\n.*?\n---\n(.*)$", prev, re.S)
    if prev_body:
        prev_note = prev_body.group(1).strip().splitlines()[0].strip() if prev_body.group(1).strip() else ""
    if prev_note.startswith("auto-cursor:"):
        prev_note = ""
    note = "auto-cursor: session ended without /handoff; derived from diagnostics trace."
    if prev_note:
        note = f"{prev_note}\n{note}"
    lines += [
        f"last_decision_read: {last_decision}",
        "---",
        note,
        "",
    ]

    try:
        os.makedirs(os.path.dirname(cursor_path), exist_ok=True)
        with open(cursor_path, "w") as handle:
            handle.write("\n".join(lines))
    except Exception:
        continue
PY

exit 0
