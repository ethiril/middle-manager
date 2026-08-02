#!/usr/bin/env python3
"""PreToolUse hook implementation for shared-context.

Lints Write tool calls under features/<slug>/ for:
1. Body word counts vs the targets in CONVENTIONS.md "Writing for agents".
2. Log-entry `from:` field membership in AGENTS.md.
3. Bash tool calls that would write artifact files (redirects, tee, cp/mv,
   sed -i, ...) into features/** — blocked outright: artifact writes must go
   through the Write tool so the format/naming checks above can run.
4. Edit tool calls against owed.dsl — new/edited lines must parse.

Modes (env var SHARED_CONTEXT_LINT_MODE):
  block  — print to stderr and exit 2 so Claude Code blocks the tool call
           and the message lands as a system reminder for the agent (default)
  warn   — emit a stderr warning, allow the write

Opt-out: include `# allow-oversize: <reason>` as the first non-blank body
line (after any frontmatter) of the file being written.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import sys
from pathlib import Path

BUDGETS = {
    "log":                     200,
    "log-dsl":                 200,  # one DSL event per file
    "decision":                300,
    "repo-status":             250,
    "repo-status-positional":  250,
    "digest":                  800,
    "cursor":                   80,
    "orchestrator":            500,
}


def classify(path: Path, features_root: Path) -> str | None:
    """Return the artifact type for paths we lint; None otherwise.

    Returned types map 1:1 to BUDGETS. Compact formats are distinguished from
    YAML by a suffix: `log-dsl` (one event per .dsl file), `repo-status-positional`
    (one .positional line per file). Contracts (.dsl) have unlimited budget so
    they're not classified.
    """
    try:
        rel = path.relative_to(features_root)
    except ValueError:
        return None
    parts = rel.parts
    # features/<slug>/owed.dsl (rolling ledger at the feature root)
    if len(parts) == 2 and parts[1] == "owed.dsl":
        return "owed"
    # features/<slug>/owed.done.dsl — generated; the index builder sweeps
    # resolved lines here and agents never write it.
    if len(parts) == 2 and parts[1] == "owed.done.dsl":
        return "owed-archive"
    # features/<slug>/<bucket>/...
    if len(parts) < 3:
        return None
    bucket = parts[1]
    if bucket == "log":
        if rel.suffix == ".dsl":
            return "log-dsl"
        if rel.suffix == ".md":
            return "log"
    if bucket == "decisions":
        if rel.suffix == ".md":
            return "decision"
        if rel.suffix == ".dsl":
            return "decision-dsl"  # always an error — decisions are YAML .md
    if bucket == "contracts" and len(parts) >= 4 and rel.suffix == ".dsl":
        if not path.name.endswith(".superseded.md") and not path.name.endswith(".skipped.md"):
            return "contract-dsl"
    if bucket == "repos" and len(parts) >= 4:
        if rel.suffix == ".positional":
            return "repo-status-positional"
        if rel.suffix == ".md":
            return "repo-status"
    if bucket == "digest" and rel.suffix == ".md":
        return "digest"
    if bucket == "cursors" and len(parts) >= 4 and rel.suffix == ".md":
        return "cursor"
    if bucket == "orchestrator" and rel.suffix == ".md":
        return "orchestrator"
    # contracts/*.md (legacy), overview/, MISSION.md, _index.md → unlimited or human-edited, skip
    return None


def strip_frontmatter(text: str) -> tuple[str, str]:
    """Return (frontmatter, body). Frontmatter is empty if not present."""
    if not text.startswith("---\n") and not text.startswith("---\r\n"):
        return "", text
    # find the closing ---
    rest = text.split("\n", 1)[1] if "\n" in text else ""
    close = re.search(r"^---\s*$", rest, flags=re.MULTILINE)
    if not close:
        return "", text
    fm_end = close.end()
    frontmatter = rest[: close.start()]
    body = rest[fm_end:].lstrip("\n")
    return frontmatter, body


def first_nonblank_line(s: str) -> str:
    for line in s.splitlines():
        if line.strip():
            return line
    return ""


def extract_from_field(frontmatter: str) -> str | None:
    for line in frontmatter.splitlines():
        m = re.match(r"^from:\s*(.+?)\s*$", line)
        if m:
            return m.group(1)
    return None


# DSL helpers — minimal parsing, just enough to extract the body for budget
# checks. The renderer's parsers.mjs is the authoritative format spec; this
# only needs to count words.

def dsl_log_line_from(line: str) -> str | None:
    """Extract the `from` field of a DSL log line, or None if unparseable."""
    m = re.match(r"^(?:\[[^\]]+\]\s*)?(\S+)\s*>", line.strip())
    return m.group(1) if m else None


def dsl_log_body_words(line: str) -> int:
    """Count words in the body portion of a DSL log line.

    Body is whatever follows the final `|` after the summary, refs, and any
    supersedes labelled segments. If no `|` separator is present at all, the
    summary itself counts as the body.
    """
    stripped = line.strip()
    if not stripped:
        return 0
    # Drop everything up to and including the first colon (header section).
    colon = stripped.find(":")
    after_colon = stripped[colon + 1:] if colon != -1 else stripped
    segments = [s.strip() for s in re.split(r"\s*\|\s*", after_colon)]
    if not segments:
        return 0
    # Drop labelled data segments; keep the first (summary) and any trailing
    # non-labelled segments as body candidates. `mutations:` is data, not prose
    # — a /tighten ledger is a machine-readable list of killed mutants, and
    # counting it as body made honest entries look three times over budget.
    # The word budget exists to cap prose a peer has to read.
    body_segments = []
    for idx, seg in enumerate(segments):
        if idx == 0:
            continue  # summary doesn't count toward body budget
        if re.match(r"^(refs|supersedes|mutations):", seg, re.IGNORECASE):
            continue
        body_segments.append(seg)
    if not body_segments:
        return 0
    return len(" ".join(body_segments).split())


def positional_repo_body_words(line: str) -> int:
    """Count words across the prose fields of a positional repo-status line.

    Schema: repo|at|summary|current_goal|done|next|blocked_on|contracts_in_play|open_questions
    Word-count target: summary + current_goal + done + next + blocked_on.
    contracts_in_play and open_questions are structured JSON, not prose; skip.
    """
    stripped = line.strip()
    if not stripped:
        return 0
    parts = stripped.split("|")
    # repo at the start, two JSON fields at the end; counted prose is parts 2..7.
    prose_parts = parts[2:7] if len(parts) >= 7 else parts[2:]
    return sum(len(p.replace("~", " ").split()) for p in prose_parts)


# Schema validation for positional repo-status lines. The format is rigid —
# 9 pipe-separated fields, no more, no fewer — and the first field must match
# the `<repo>` segment of the file path. A mismatch is the symptom of either
# a writer accidentally putting content in another repo's directory, or a
# typo on the first field. Both are silent-bug producers without this check.
POSITIONAL_FIELD_COUNT = 9


def validate_positional_consistency(line: str, repo_from_path: str | None) -> str | None:
    """Return an error message describing the problem, or None if the line is
    a valid 9-field positional whose first field matches `repo_from_path`."""
    stripped = line.strip()
    if not stripped:
        return "positional file is empty (expected one record line)."
    # Split honouring \| escapes — same logic as parsers.mjs's splitEscaped.
    fields: list[str] = []
    current = ""
    i = 0
    while i < len(stripped):
        if stripped[i] == "\\" and i + 1 < len(stripped) and stripped[i + 1] == "|":
            current += "|"
            i += 2
            continue
        if stripped[i] == "|":
            fields.append(current)
            current = ""
            i += 1
            continue
        current += stripped[i]
        i += 1
    fields.append(current)

    if len(fields) != POSITIONAL_FIELD_COUNT:
        return (
            f"positional record has {len(fields)} fields ({len(fields) - 1} pipes); schema is "
            f"{POSITIONAL_FIELD_COUNT} fields ({POSITIONAL_FIELD_COUNT - 1} pipes): "
            "repo|at|summary|current_goal|done|next|blocked_on|contracts_in_play|open_questions. "
            "Likely missing or extra '|' — check empty list fields are 'blank' not omitted."
        )

    repo_field = fields[0].strip()
    if repo_from_path and repo_field and repo_field != repo_from_path:
        return (
            f"positional first field is {repo_field!r} but the path is under "
            f"repos/{repo_from_path}/. A repo must never write into another repo's repos/<them>/ — "
            "either move the file under the correct repo directory, or correct the first field."
        )
    return None


# Required keys on a rolling cursor (cursors/<repo>/current.md). All eight
# appear in the README §7 spec example; the parser already tolerates missing
# values via `null`, so the lint goal here is to catch *missing keys* (which
# silently break downstream resume logic) rather than null values.
CURSOR_REQUIRED_FIELDS = {
    "type", "repo", "at",
    "last_checkpoint_read", "last_log_read", "last_pivot_read",
    "contracts_synced", "last_decision_read",
}


def validate_cursor_frontmatter(frontmatter: str, repo_from_path: str | None) -> str | None:
    """Return an error message, or None if the cursor frontmatter is shaped
    per spec: required keys present and `repo:` matching the path. Value-form
    checks (contracts_synced map shape) live in validate_cursor_contracts_synced."""
    if not frontmatter.strip():
        return "cursor file has no frontmatter (expected `---` block with type/repo/at/...)."
    present_keys: set[str] = set()
    repo_value: str | None = None
    for line in frontmatter.splitlines():
        match = re.match(r"^([a-zA-Z_][\w]*)\s*:", line)
        if not match:
            continue
        key = match.group(1)
        present_keys.add(key)
        if key == "repo":
            repo_match = re.match(r"^repo\s*:\s*(.+?)\s*$", line)
            if repo_match:
                repo_value = repo_match.group(1)

    missing = CURSOR_REQUIRED_FIELDS - present_keys
    if missing:
        ordered = sorted(missing)
        return (
            f"cursor frontmatter is missing required keys: {', '.join(ordered)}. "
            "Spec is README §7 → cursor; null values are fine but the keys must be present."
        )

    if repo_from_path and repo_value and repo_value != repo_from_path:
        return (
            f"cursor declares repo: {repo_value!r} but the path is cursors/{repo_from_path}/. "
            "A repo must only write to its own cursors/<self>/."
        )
    return None


# --- v4 canonicalisation checks -------------------------------------------

# Filename must open with a Z-suffixed UTC timestamp. Tombstones are exempt
# (their stems derive from possibly-legacy originals).
TIMESTAMPED_ARTIFACTS = {
    "log", "log-dsl", "decision", "repo-status", "repo-status-positional",
    "digest", "orchestrator",
}
Z_TIMESTAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z[.-]")


def validate_z_timestamp(filename: str) -> str | None:
    if filename.endswith(".superseded.md") or filename.endswith(".skipped.md"):
        return None
    if not Z_TIMESTAMP_RE.match(filename):
        return (
            "filename must start with a Z-suffixed UTC timestamp "
            "(YYYY-MM-DDTHH-MM-SSZ, v4 canonical naming — README §6). "
            'Generate with: date -u +"%Y-%m-%dT%H-%M-%SZ".'
        )
    return None


# A stamp this far ahead of the clock is a fabricated one, not clock skew.
FUTURE_STAMP_TOLERANCE_SECONDS = 120


def validate_stamp_not_future(filename: str) -> str | None:
    """Reject a filename stamp meaningfully ahead of wall-clock UTC.

    Agents pattern-generate plausible-looking timestamps instead of calling
    `date -u`. On move-plakoya-to-ecs the last six log files were stamped 26 to
    49 minutes ahead of when they were actually written. That is not cosmetic:
    the whole protocol sorts by filename and cursors advance by stamp, so a file
    written late but stamped early lands *behind* a cursor that has already
    moved past it and is never read. Three crossed-wires incidents in that one
    feature trace to a peer acting on a listing that did not include a file.
    """
    if filename.endswith(".superseded.md") or filename.endswith(".skipped.md"):
        return None
    match = re.match(r"^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z", filename)
    if not match:
        return None  # shape is validate_z_timestamp's job

    date_part, hh, mm, ss = match.groups()
    try:
        stamped = datetime.datetime.strptime(
            f"{date_part}T{hh}:{mm}:{ss}", "%Y-%m-%dT%H:%M:%S"
        ).replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        return "filename timestamp is not a real UTC instant."

    now = datetime.datetime.now(datetime.timezone.utc)
    drift = (stamped - now).total_seconds()
    if drift <= FUTURE_STAMP_TOLERANCE_SECONDS:
        return None

    return (
        f"filename timestamp is {int(drift // 60)} min ahead of the clock "
        f"(now {now.strftime('%Y-%m-%dT%H-%M-%SZ')}). Don't compose timestamps "
        'by hand — run: date -u +"%Y-%m-%dT%H-%M-%SZ". A future-stamped file '
        "sorts ahead of writes that really came after it, and a peer whose "
        "cursor has passed that stamp will never read it."
    )


# Kind-coded filename slugs use the kind code, and must match the inline tag.
CANONICAL_SLUG_REJECTS = {"ack": "ak", "pivot": "pv"}
KIND_FILENAME_TOKENS = {"ak", "pv"}


def dsl_log_kind(line: str) -> str | None:
    m = re.match(r"^(?:\[[^\]]+\]\s*)?\S+\s*>\s*[^\[]*\[([^\]]+)\]", line.strip())
    return m.group(1).strip() if m else None


def dsl_log_to(line: str) -> str | None:
    m = re.match(r"^(?:\[[^\]]+\]\s*)?\S+\s*>\s*([^\[]+)\[", line.strip())
    return m.group(1).strip() if m else None


def validate_log_dsl_grammar(content: str, filename: str) -> list[str]:
    errors: list[str] = []
    nonblank = [l for l in content.splitlines() if l.strip()]

    if len(nonblank) != 1:
        errors.append(
            f"log .dsl file has {len(nonblank)} non-blank lines; the v4 grammar is exactly ONE "
            "event line per file: `from > to [kind] @at: summary | refs: ... | body`. "
            "Multi-line block forms (ev:/at:/fr:/to:) are retired."
        )
    line = nonblank[0] if nonblank else ""
    kind = dsl_log_kind(line)
    if line and kind is None:
        errors.append(
            "log .dsl line doesn't parse; grammar is `from > to [kind] @at: summary | refs: ... | body` "
            "(README §7 → log entries)."
        )

    for bad, good in CANONICAL_SLUG_REJECTS.items():
        if re.search(rf"-{bad}([-.])", filename):
            errors.append(
                f"filename uses '-{bad}'; the canonical slug token is '-{good}' "
                "(v4 — filename token must match the inline [kind] tag)."
            )
    if kind in KIND_FILENAME_TOKENS and not re.search(rf"-{kind}([-.])", filename):
        errors.append(
            f"[{kind}] entry filename must carry the '-{kind}-' slug token "
            f"(v4 canonical naming, e.g. `<iso>Z-<repo>-{kind}-<slug>.dsl`)."
        )

    # v5 ack split: broadcast sweeps are body-less; only a single-recipient
    # [ak] may say something.
    if kind == "ak" and dsl_log_to(line) == "all" and dsl_log_body_words(line) > 0:
        errors.append(
            "broadcast `> all [ak]` is a batched, body-less inbox sweep (v5). "
            "A substantive acknowledgment goes in a TARGETED [ak] (single recipient), "
            "and anything answering a [q] is an [a]."
        )
    return errors


def validate_digest_frontmatter(frontmatter: str) -> list[str]:
    errors: list[str] = []
    keys = set()
    for line in frontmatter.splitlines():
        m = re.match(r"^([a-zA-Z_][\w]*)\s*:", line)
        if m:
            keys.add(m.group(1))
    if "author" not in keys and "repo" not in keys:
        errors.append("digest frontmatter must declare its writer: `author: <repo>` (legacy `repo:` accepted).")
    if "summary" not in keys:
        errors.append("digest frontmatter requires `summary:` (one sentence, ≤ 30 words).")
    elif re.search(r"^summary\s*:\s*[>|]", frontmatter, flags=re.MULTILINE):
        errors.append(
            "digest `summary:` must be a single line — block scalars (`summary: >`) are rejected "
            "(v4; they break single-line consumers of the index)."
        )
    return errors


def validate_cursor_contracts_synced(frontmatter: str) -> str | None:
    """`contracts_synced` must be a map: `{}` when empty, else indented
    `api: filename` lines. Lists/`[]`/bare-empty are the v3 drift this kills."""
    lines = frontmatter.splitlines()
    for i, line in enumerate(lines):
        m = re.match(r"^contracts_synced\s*:\s*(.*)$", line)
        if not m:
            continue
        value = m.group(1).strip()
        if value == "{}":
            return None
        if value.startswith("["):
            return "cursor `contracts_synced` must be a map (api → contract filename), not a list; use `{}` when empty."
        if value in ("null", "~"):
            return "cursor `contracts_synced` must be a map; use `{}` when empty, not null."
        if value:
            return "cursor `contracts_synced` must be a map: `{}` or indented `api: filename` lines."
        # Empty value → nested block follows; require map-shaped children.
        j = i + 1
        has_children = False
        while j < len(lines) and (lines[j].startswith(" ") or lines[j].startswith("\t")):
            child = lines[j].strip()
            if child.startswith("- "):
                return "cursor `contracts_synced` must be a map (`api: filename` lines), not a `- ` list."
            if child and not re.match(r"^[^:\s][^:]*:\s*\S", child):
                return "cursor `contracts_synced` entries must be `api: filename` map lines."
            has_children = has_children or bool(child)
            j += 1
        if not has_children:
            return "cursor `contracts_synced` is empty — write `{}` explicitly when nothing is synced."
        return None
    return None  # missing key reported by the required-keys check


# Contract versions are compact one-line DSL (README §7):
#   name@version [status] @at by <author>: summary | consumers: ... | ...
# with `@at` optional (the filename usually carries it).
CONTRACT_FILENAME_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-.+-v\d+\.\d+\.\d+\.dsl$"
)
CONTRACT_LINE_RE = re.compile(
    r"^\S+@\d+\.\d+\.\d+\s+\[[^\]]+\]\s+(?:@\S+\s+)?by\s+\S+\s*:"
)


def validate_contract_dsl(content: str, filename: str) -> list[str]:
    errors: list[str] = []
    if not CONTRACT_FILENAME_RE.match(filename):
        errors.append(
            "contract filename must be `<iso>Z-<repo>-v<X.Y.Z>.dsl` "
            "(Z-suffixed UTC timestamp, dashes not colons — README §6)."
        )
    nonblank = [l for l in content.splitlines() if l.strip()]
    if content.lstrip().startswith("---") or len(nonblank) > 1:
        errors.append(
            "contract .dsl must be the compact ONE-LINE grammar "
            "`name@version [status] @at by <author>: summary | ...` (README §7). "
            "YAML-frontmatter contracts are legacy read-only — do not write new ones, "
            "and never as .dsl."
        )
    elif nonblank and not CONTRACT_LINE_RE.match(nonblank[0]):
        errors.append(
            "contract .dsl line doesn't parse; grammar is "
            "`name@version [status] @at by <author>: summary | consumers: ... | "
            "breaking: true|false | payload: ...` (README §7 → contract versions)."
        )
    return errors


# --- Bash write guard -------------------------------------------------------
# Artifact writes must go through the Write tool so the checks in this file
# run. Best-effort detection of shell commands that create or modify files
# under a feature's artifact buckets; read-only Bash (cat/grep/ls) passes.

ARTIFACT_PATH_RE = re.compile(
    r"features/[^/\s'\"]+/"
    r"(?:(?:log|decisions|contracts|digest|repos|cursors|orchestrator|tickets)(?:/|\b)|owed\.dsl)"
)
REDIRECT_TARGET_RE = re.compile(r">{1,2}\s*([^\s;|&)]+)")
DEST_WRITE_CMDS = {"cp", "mv", "rsync", "install", "ln"}
ANY_ARG_WRITE_CMDS = {"touch", "truncate"}


def bash_write_guard(command: str) -> str | None:
    """Return an error message if `command` appears to write into a
    shared-context artifact path, else None."""
    if not ARTIFACT_PATH_RE.search(command):
        return None

    def blocked(target: str) -> str:
        return (
            f"Bash write into a shared-context artifact path ({target!r}) is blocked. "
            "Use the Write tool for features/** artifacts so lint can validate "
            "format and naming (README §6/§7). Read-only Bash (cat/grep/ls) is fine."
        )

    for m in REDIRECT_TARGET_RE.finditer(command):
        if ARTIFACT_PATH_RE.search(m.group(1)):
            return blocked(m.group(1))

    for sub in re.split(r"\|\||&&|;|\|", command):
        tokens = sub.strip().split()
        if not tokens:
            continue
        cmd = tokens[0].rsplit("/", 1)[-1]
        args = [t for t in tokens[1:] if not t.startswith("-")]
        if cmd in DEST_WRITE_CMDS and args and ARTIFACT_PATH_RE.search(args[-1]):
            return blocked(args[-1])
        if cmd in ANY_ARG_WRITE_CMDS:
            for t in args:
                if ARTIFACT_PATH_RE.search(t):
                    return blocked(t)
        if cmd == "tee":
            for t in args:
                if ARTIFACT_PATH_RE.search(t):
                    return blocked(t)
        if cmd == "sed" and any(t == "-i" or t.startswith("-i") for t in tokens[1:]):
            for t in args:
                if ARTIFACT_PATH_RE.search(t):
                    return blocked(t)
        if cmd == "dd":
            for t in tokens[1:]:
                if t.startswith("of=") and ARTIFACT_PATH_RE.search(t):
                    return blocked(t)
    return None


OWED_LINE_RE = re.compile(r"^\S+\s+\S+\s+owes:\s+\S")
OWED_ALLOWED_LABELS = {"trigger", "refs", "unblocked", "done"}


def validate_owed_ledger(content: str) -> list[str]:
    errors: list[str] = []
    for lineno, line in enumerate(content.splitlines(), start=1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if not OWED_LINE_RE.match(stripped):
            errors.append(
                f"owed.dsl line {lineno} doesn't parse; grammar is "
                "`<iso> <repo> owes: <what> | trigger: <event-or-date> | refs: <file>` "
                "(resolve by appending ` | done: <iso> refs: <file>`; cancel with "
                "` | done: <iso> refs: cancelled — <reason>`)."
            )
            continue
        if "trigger:" not in stripped:
            errors.append(
                f"owed.dsl line {lineno} has no `trigger:` — every obligation names the event or date "
                "that makes it due."
            )
        # v5: labelled sections are a closed set.
        for segment in re.split(r"(?<!\\)\|", stripped)[1:]:
            label_match = re.match(r"^\s*([A-Za-z_]+):", segment)
            if label_match and label_match.group(1).lower() not in OWED_ALLOWED_LABELS:
                errors.append(
                    f"owed.dsl line {lineno} has unknown labelled section "
                    f"`{label_match.group(1)}:` — allowed labels are trigger:, refs:, "
                    "unblocked:, done: (README §7 v5)."
                )
    return errors


# Pulls the `<repo>` segment from paths like
#   features/<slug>/repos/<repo>/<iso>.positional
#   features/<slug>/cursors/<repo>/current.md
# Returns None if the path doesn't have the expected shape.
def repo_segment_from_path(path: Path, features_root: Path, bucket: str) -> str | None:
    try:
        rel = path.relative_to(features_root)
    except ValueError:
        return None
    parts = rel.parts
    # features_root/<slug>/<bucket>/<repo>/<filename>  →  parts = (slug, bucket, repo, filename)
    if len(parts) < 4 or parts[1] != bucket:
        return None
    return parts[2]


def emit(msg: str, mode: str) -> int:
    label = "shared-context lint (block):" if mode == "block" else "shared-context lint (warn): "
    sys.stderr.write(f"{label} {msg}\n")
    return 2 if mode == "block" else 0


def main() -> int:
    mode = os.environ.get("SHARED_CONTEXT_LINT_MODE", "block").lower()
    if mode not in ("warn", "block"):
        mode = "block"

    try:
        payload = json.load(sys.stdin)
    except Exception:
        return 0

    tool_name = payload.get("tool_name")
    ti = payload.get("tool_input") or {}

    # Locate shared-context root from this script's location: <root>/framework/bin/hook-lint.py
    here = Path(__file__).resolve()
    shared_root = here.parent.parent.parent
    features_root = shared_root / "features"

    if tool_name == "Bash":
        error = bash_write_guard(ti.get("command") or "")
        return emit(error, mode) if error else 0

    if tool_name == "Edit":
        # Rolling-ledger edits: whole owed lines in new_string must parse.
        # Fragments (e.g. appending ` | done: ...` to a line) contain no
        # `owes:` and are skipped — we can't grammar-check half a line.
        file_path = ti.get("file_path") or ""
        new_string = ti.get("new_string") or ""
        if file_path.endswith("owed.dsl") and "owes:" in new_string:
            exit_codes = [
                emit(f"{Path(file_path).name}: {error}", mode)
                for error in validate_owed_ledger(new_string)
            ]
            return max(exit_codes) if exit_codes else 0
        return 0

    if tool_name != "Write":
        return 0

    file_path = ti.get("file_path") or ""
    content = ti.get("content") or ""

    if not file_path or not content:
        return 0

    path = Path(file_path)

    artifact = classify(path, features_root)
    if artifact is None:
        return 0

    exit_codes: list[int] = []
    relpath = path.relative_to(shared_root) if shared_root in path.parents else path

    # Rolling ledger — grammar check only, no budget/identity machinery.
    if artifact == "owed-archive":
        return emit(
            f"{rel_display}: owed.done.dsl is generated — the index builder sweeps "
            "resolved lines into it. Resolve your line in owed.dsl by appending "
            "`| done: <iso> refs: <file>`; the sweep moves it on the next build.",
            mode,
        )

    if artifact == "owed":
        for error in validate_owed_ledger(content):
            exit_codes.append(emit(f"{relpath}: {error}", mode))
        return max(exit_codes) if exit_codes else 0

    # Decisions are YAML .md, full stop — a .dsl decision is always an error.
    if artifact == "decision-dsl":
        return emit(
            f"{relpath}: decisions are YAML-frontmatter .md files "
            "(`decisions/<iso>Z-<title>.md` — README §7). `.dsl` is reserved for the "
            "compact one-line formats (log, contracts, owed, touched).",
            mode,
        )

    # Contract versions — one-line DSL grammar + canonical filename.
    if artifact == "contract-dsl":
        for error in validate_contract_dsl(content, path.name):
            exit_codes.append(emit(f"{relpath}: {error}", mode))
        return max(exit_codes) if exit_codes else 0

    budget = BUDGETS[artifact]

    # Per-format body extraction + opt-out + identity check.
    schema_errors: list[str] = []

    if artifact in TIMESTAMPED_ARTIFACTS:
        z_error = validate_z_timestamp(path.name)
        if z_error:
            schema_errors.append(z_error)
        future_error = validate_stamp_not_future(path.name)
        if future_error:
            schema_errors.append(future_error)

    if artifact == "log-dsl":
        # One event per file — use the single non-blank line.
        line = first_nonblank_line(content)
        opt_out = "# allow-oversize:" in line
        words = dsl_log_body_words(line)
        from_field = dsl_log_line_from(line)
        identity_text = from_field or ""
        check_identity_in_agents_md = bool(from_field)
        schema_errors.extend(validate_log_dsl_grammar(content, path.name))
    elif artifact == "repo-status-positional":
        line = content.strip().splitlines()[-1] if content.strip() else ""
        opt_out = "# allow-oversize:" in line
        words = positional_repo_body_words(line)
        identity_text = ""
        check_identity_in_agents_md = False
        repo_from_path = repo_segment_from_path(path, features_root, bucket="repos")
        positional_error = validate_positional_consistency(line, repo_from_path)
        if positional_error:
            schema_errors.append(positional_error)
    elif artifact == "cursor":
        frontmatter, body = strip_frontmatter(content)
        opt_out = first_nonblank_line(body).startswith("# allow-oversize:")
        words = len(body.split())
        identity_text = ""
        check_identity_in_agents_md = False
        repo_from_path = repo_segment_from_path(path, features_root, bucket="cursors")
        cursor_error = validate_cursor_frontmatter(frontmatter, repo_from_path)
        if cursor_error:
            schema_errors.append(cursor_error)
        contracts_error = validate_cursor_contracts_synced(frontmatter)
        if contracts_error:
            schema_errors.append(contracts_error)
    else:
        # YAML-frontmatter artefacts (legacy + denser-md + yaml-only).
        frontmatter, body = strip_frontmatter(content)
        opt_out = first_nonblank_line(body).startswith("# allow-oversize:")
        words = len(body.split())
        identity_text = extract_from_field(frontmatter) or ""
        check_identity_in_agents_md = artifact == "log"
        if artifact == "digest" and not path.name.endswith(".superseded.md"):
            schema_errors.extend(validate_digest_frontmatter(frontmatter))

    if not opt_out and words > budget:
        exit_codes.append(emit(
            f"{relpath} is {words} words; {artifact} budget per CONVENTIONS.md is {budget}. "
            "Trim the body, or add '# allow-oversize: <one-line reason>' to opt out (and explain why).",
            mode,
        ))

    for schema_error in schema_errors:
        exit_codes.append(emit(f"{relpath}: {schema_error}", mode))

    # Identity-roster check (log entries — md+YAML and DSL alike).
    if check_identity_in_agents_md and identity_text:
        agents_md = shared_root / "AGENTS.md"
        if agents_md.is_file():
            agents_text = agents_md.read_text()
            if f"`{identity_text}`" not in agents_text:
                relpath = path.relative_to(shared_root) if shared_root in path.parents else path
                exit_codes.append(emit(
                    f"{relpath} declares from = {identity_text!r} but that identity is not listed "
                    f"in AGENTS.md. Add the row first (path + role), or correct the from: field.",
                    mode,
                ))

    return max(exit_codes) if exit_codes else 0


if __name__ == "__main__":
    sys.exit(main())
