# Mission Control conventions

The human-in-the-loop layer of a feature. Everything else under `features/<slug>/` is agent-targeted; this layer is what the human opens to see what's going on without parsing logs.

Agent protocol: [`README.md`](./README.md). This file covers Mission Control only.

---

## Division of labor

| Writer                                            | Owns                                                                                            |
|---------------------------------------------------|-------------------------------------------------------------------------------------------------|
| Repo agents (listed in [`AGENTS.md`](../AGENTS.md)) | Raw events: `log/`, `repos/<self>/`, `contracts/`, `decisions/`, `digest/`.                     |
| Orchestrator (an identity, not a session — repo agents wear the hat for a single snapshot write) | Per-feature `orchestrator/<timestamp>-orchestrator.md` snapshots. May edit `MISSION.md` only for scope amendments. |
| Index builder (`bin/build-index.mjs`)              | `features/<slug>/_index.md` + `globals/<id>/_index.md`. Pure aggregation, no LLM. **Required** — every command that writes state runs it. |
| Render script (`bin/render-dashboard.mjs`)         | `dashboard.html` + doc pages. Pure aggregation, no LLM. **Optional** — `/dashboard`, on human request only. |
| Humans                                             | `MISSION.md` at feature creation; amendments on scope change.                                   |

---

## Two artifacts per feature

| Path                                                       | Audience | Mutability               | Writer                                          |
|------------------------------------------------------------|----------|--------------------------|-------------------------------------------------|
| `features/<slug>/MISSION.md`                               | Human    | Static (near-zero edits) | Bootstrap author + occasional human amendments  |
| `features/<slug>/orchestrator/<timestamp>-orchestrator.md` | Human    | Append-only              | Orchestrator agent                              |

- `MISSION.md` is the feature's **identity** (goal, scope, success criteria). What we agreed to do, not where we are.
- `orchestrator/<timestamp>-orchestrator.md` is a **snapshot** — self-contained, human-readable view of where the feature stands now. Latest file = current dashboard. All files together = changelog.

Template: [`templates/MISSION.md`](./templates/MISSION.md).

Both artifacts are conflict-free by construction: `MISSION.md` is near-static; `orchestrator/` is append-only with one writer; filenames sort chronologically; no shared index file.

---

## How the orchestrator runs

Three layers, see [`orchestrator/brief.md`](./orchestrator/brief.md) for the agent role.

**Layer 1 — the index (cheap, mandatory).** Every command that writes feature state ends with [`bin/build-index.mjs <slug>`](./bin/build-index.mjs), which rewrites `_index.md` from raw state. A `PostToolUse` hook on `Write|Edit` — [`bin/hook-render.sh`](./bin/hook-render.sh), registered globally by `setup-claude.sh` — does the same for writes made outside a command. No LLM, no HTML. The index is the agent read path, so it must never lag behind the files it indexes.

**Layer 2 — snapshots (warm by default, cold on demand).** A snapshot is synthesis, so it costs a model. `/handoff` and `/pivot` each write a **delta** snapshot as their last content write, from state the agent already holds — cheap, and it keeps the checkpoint level with the feature. `/close-project` writes a full one, since a closing snapshot is where a reader lands long after the fact. `/refresh <slug>` is the cold path: a full ~8k-token read and re-synthesis, for when a feature has outrun its checkpoint or when decisions need putting to the human (it's the only snapshot path that asks).

**Layer 3 — the dashboard (optional, human-triggered).** `/dashboard` runs [`bin/render-dashboard.mjs`](./bin/render-dashboard.mjs) and rebuilds `dashboard.html`. Nothing agent-side reads it; agents are told not to run it unattended.

**Opt-in headless mode.** Add [`bin/hook-orchestrate.sh`](./bin/hook-orchestrate.sh) as a second `PostToolUse` entry to auto-snapshot on every digest write via `claude -p`. Unattended — no `AskUserQuestion` available. Largely redundant now that `/handoff` writes its own snapshot; useful only where digests get written outside `/handoff`.

---

## Snapshot format

```markdown
---
type: orchestrator-snapshot
author: orchestrator
at: 2026-05-15T14:30:00Z
covers_since: 2026-05-13T09-00-00-orchestrator.md     # prior snapshot, or null
status: on-track | at-risk | blocked | blocked-on-human | done | paused
trigger: handoff | pivot | close | manual | digest-hook | bootstrap
        # handoff | pivot = delta written in-flight by that command (the common case)
        # close           = full snapshot; the terminal one a later reader lands on
        # manual          = a deliberate /refresh re-synthesis from cold
trigger_digest: digest/2026-05-15T14-23-00-backend.md # only when trigger == digest-hook
summary: One sentence (≤ 30 words) — headline of the snapshot. Required.
# Delta mode (omit on a full snapshot):
delta_of: 2026-05-15T14-12-00-orchestrator.md
unchanged_from_prev: [where-each-repo-stands, decisions-made, next-up]
---

## Headline
<One sentence, plain language. No jargon without a one-line gloss.>

## Where each repo stands
- **<repo>** — <1–2 sentences>

## What shipped since the last snapshot
- <bullet>

## Decisions made
- <decision> — <one-line rationale; reference `decisions/<file>.md` by bare filename>

## Open for the human
- <item> — first raised <YYYY-MM-DD>
- STALE: <item open >24h, escalation-flagged>
- <or: "Nothing — we're heads-down.">

## Next up
- <repo>: <what's next>
```

### Rules

- Write for a human who hasn't looked at the project in a week, **and** for a repo agent doing Quick resume next session. Human voice; agent-actionable content.
- **"Open for the human" pins to the top of `dashboard.html`.** Specific and action-shaped. Date items with `first raised <YYYY-MM-DD>`; lead with `STALE:` once an item is >24h old.
- **"Where each repo stands" + "Next up" are what repo agents read first.** Be concrete: branch name, what's done, what's blocked, what's next.
- **Reference, don't restate.** Bare filenames; the render script links them.
- **`summary:` required.** Feeds the dashboard and per-feature `_index.md`.
- **≤ 500 words of body.** Beyond that you're competing with the digest.
- **Mirror terminal MISSION status.** If `MISSION.md` is `status: done | paused`, set the snapshot the same.

### Delta mode

Use when the previous snapshot is < 1h old AND only acks/cursors/inbox chatter happened since.

- **Re-list `orchestrator/` immediately before writing, and set `delta_of:` to the newest file in it.** Not the one you read at session start — under concurrency a peer will have written one since, and a delta whose parent is not the latest forks the chain. On one feature five snapshots landed in 22 minutes with `delta_of:` pointing at three different parents, so "latest snapshot is your checkpoint" stopped having a single answer.
- **If that newest snapshot already covers your session's news, do not write one at all.** A snapshot that restates its predecessor is pure cost. Two of those five were near-duplicates written minutes apart by different repos, and one of them told the human to action something that had been resolved an hour earlier.
- Set `unchanged_from_prev:` to the slugs of sections that haven't changed. The render script inlines those verbatim from the prior snapshot, so **the slugs must match the prior snapshot's headings exactly** — invent a new heading and the inlining silently drops it.
- Include only sections that genuinely changed (usually `Headline`, `What shipped`, moved `Open for the human` items).
- Total body ≤ 150 words.
- Don't write deltas of deltas more than two hops deep — reset by writing a full snapshot.

**A snapshot must not paraphrase another repo's mechanism.** Reference the file and quote its own words, or say nothing. A single snapshot line describing `/internal/*` as "contained by a deny-by-default ALB path allow-list" — a mechanism that did not exist — was picked up by two repos as fact and took three rounds of cross-repo correction to unwind. Snapshots are trusted precisely because they are synthesis, which is what makes a confident wrong sentence expensive.

---

## Snapshot vs digest

| Aspect    | `digest/` (repo agents write)             | `orchestrator/` (orchestrator writes)              |
|-----------|-------------------------------------------|----------------------------------------------------|
| Audience  | The next agent                            | The human (and Quick-resume agents as a checkpoint)|
| Style     | Structured, dense, refs-heavy             | Prose, narrative, plain language                   |
| Cadence   | Session end or every ~10 log entries      | End of `/handoff`, `/pivot`, `/close-project`; `/refresh` for a cold rebuild |
| Coverage  | Everything an agent needs to resume work  | What the human needs to stay aligned               |

A snapshot may reference the latest digest by filename; otherwise stands alone.

---

## Scope amendments to `MISSION.md`

The only routine edit to `MISSION.md`.

1. Repo agent drops `kind: pivot` per the protocol.
2. Orchestrator (or human) edits `MISSION.md` to reflect the new scope.
3. Appends one line under `## Amendments`: `- 2026-05-15 — orchestrator: <one-liner; ref the pivot filename>`.

Pull before editing, push immediately after.

---

## Bootstrap a feature

Use `/bootstrap <slug>` from any agent session in a participating repo. The slash command (see [`commands/bootstrap.md`](./commands/bootstrap.md)) handles the whole flow:

1. Auto-wires shared-context Read/Write permissions into the bootstrapping repo's `.claude/settings.local.json` (one-time per repo).
2. Scaffolds `features/<slug>/` directory tree — lazily (v4): only `digest/`, `log/`, `cursors/`; `decisions/`, `tickets/`, `contracts/` appear on first write, `repos/` + `orchestrator/` at wrap-up. **Light mode** (`--light`, or auto for single-repo features) skips steps 4–6 entirely — no positional, no announcement, no snapshot; `/join` later upgrades to the full scaffold.
3. Copies `templates/MISSION.md` to `features/<slug>/MISSION.md` and walks you through Goal / Scope / Repos / Success criteria.
4. Writes the founding repo's first positional status under `repos/<self>/`.
5. Drops a `[fy]` announcement DSL log entry so other repos can discover the feature.
6. Writes a minimal first orchestrator snapshot inline (the founding agent temporarily wears the orchestrator hat for this single write).
7. Runs `node framework/bin/build-index.mjs <slug>` so `_index.md` exists before any other repo runs `/join`. The dashboard isn't rendered — that's `/dashboard`, when the human asks.

After bootstrap, other repos run `/join <slug>` once each to announce their presence, then everyone switches to `/resume <slug>` for ongoing work.

---

## Writing for agents (terseness rules)

Files under `log/`, `digest/`, `decisions/`, `contracts/`, `repos/<self>/`, `cursors/<self>/` become context tokens that subsequent agents pay for on resume. The orchestrator snapshot is the only human-facing layer.

1. **Lead with the answer.** First sentence = the WHAT or the DECISION. Backstory after, if at all.
2. **Bullets over prose** for working files. Prose only in `MISSION.md` and `orchestrator/`.
3. **`summary:` mandatory** (≤ 30 words). It's what shows up in `_index.md`.
4. **Link, don't restate.** Reference decisions/contracts by filename.
5. **No throat-clearing.** Drop "Hi, just wanted to update you on…", "Here's a quick summary…". Start with substance.
6. **Word budgets per body** (enforced by [`bin/hook-lint.sh`](./bin/hook-lint.sh)). Budgets apply to body content regardless of wrapper format — for compact formats (DSL log, positional repos, DSL contracts), the entire record's content after the structural fields counts as "body":

   | Artifact            | Budget         | Format (see [`README.md` §7](./README.md#7-artefact-formats)) |
   |---------------------|----------------|----------------------------------------------|
   | `log/` entries      | 50–200 words   | One `.dsl` file per event in `log/` (single DSL line) |
   | `decisions/` ADRs   | 100–300 words  | YAML + body (md+YAML)                       |
   | `contracts/<api>/`  | unlimited (schema is schema; no commentary outside the schema) | DSL line per version |
   | `repos/<self>/`     | 100–250 words  | Positional record line per file              |
   | `digest/`           | 400–800 words  | YAML + body (md+YAML)                       |
   | `cursors/<self>/`   | ≤ 80 words (frontmatter + one-line note) | YAML + one-line body            |
   | `orchestrator/`     | ≤ 500 words    | YAML + body (md+YAML)                       |

### Lint enforcement

`bin/hook-lint.sh` runs as `PreToolUse` on `Write|Edit|Bash`. Default mode: **block** (exit 2 — Claude Code surfaces the message as a system reminder so the agent re-plans). Set `SHARED_CONTEXT_LINT_MODE=warn` to downgrade to stderr warnings that let the write proceed.

What the lint checks:

- **Bash artifact-write guard (v5)** — shell commands that would write into `features/**` artifact paths (redirects, `tee`, `cp`/`mv`, `sed -i`, `touch`, `dd of=`) are blocked outright: artifact writes go through the Write tool so the checks below can run. Read-only Bash passes.
- **Body word budgets** (table above) for every supported artefact type.
- **Log `from:` identity** is listed in `AGENTS.md` (both DSL and legacy md log entries).
- **Positional repo-status schema** — every `.positional` file must have exactly 9 `|`-separated fields, and its first field (the `repo:`) must match the `<repo>` segment of its path. Catches "wrote into another repo's `repos/<them>/`" and missing-pipe parse errors before the dashboard silently drops the row.
- **Cursor frontmatter shape** — `cursors/<repo>/current.md` must declare all required keys (`type`, `repo`, `at`, `last_checkpoint_read`, `last_log_read`, `last_pivot_read`, `contracts_synced`, `last_decision_read`); null values are fine for the `last_*` keys, but `contracts_synced` must be a **map** — `{}` when empty, else `api: filename` lines (never a list). The `repo:` value must match the path segment.
- **Canonical filenames (v4)** — timestamped artefacts start with a Z-suffixed UTC stamp (`YYYY-MM-DDTHH-MM-SSZ-`); kind-coded log slugs use the kind code (`-ak-`, `-pv-`; `-ack-`/`-pivot-` rejected) and must match the inline `[kind]` tag.
- **No future timestamps** — a filename stamp more than 2 minutes ahead of wall-clock UTC is rejected as fabricated. Agents pattern-generate plausible stamps instead of calling `date -u`; because sorting and cursors both key on the stamp, a future-stamped file is invisible to any peer whose cursor has moved past it.
- **Single log grammar (v4)** — a log `.dsl` file is exactly one `from > to [kind] @at: …` line; multi-line `ev:/at:/fr:/to:` block forms are rejected.
- **Ack split (v5)** — a broadcast `> all [ak]` sweep must be body-less; only a targeted single-recipient `[ak]` may carry a body.
- **Digest frontmatter (v4)** — `author:` (or legacy `repo:`) and `summary:` required; `summary:` single-line only (no `>` block scalars).
- **Decisions are `.md` (v5)** — a `.dsl` file under `decisions/` is always rejected; `.dsl` is reserved for the compact one-line formats.
- **Contract versions (v5)** — `contracts/<api>/*.dsl` must be the one-line grammar (`name@version [status] … by <author>: …`) with a canonical `<iso>Z-<repo>-v<X.Y.Z>.dsl` filename; YAML-in-`.dsl` is rejected.
- **Obligation ledger** — each `owed.dsl` line parses as `<iso> <repo> owes: … | trigger: … | refs: …` and names a `trigger:`; labelled sections are the closed set `trigger:`/`refs:`/`unblocked:`/`done:` (v5). Whole-line `Edit`s to `owed.dsl` are checked too.

**When you are over budget, the fix is almost never a shorter sentence — it is a different artifact.** Budgets differ because audiences differ: a `log/` body is read by *every* participating repo on its next resume, while a `digest/` is read by the next agent in *your* repo and gets four times the room. So:

| You wrote                                        | Where it belongs                                                                 |
|--------------------------------------------------|----------------------------------------------------------------------------------|
| A long technical analysis others must act on      | `decisions/` ADR (300 words) + a `[ch]`/`[fy]` one-liner pointing at it            |
| A long account of your own session's work         | `digest/` (800 words) + a short `[ch]` if peers need to know it happened           |
| Machine-readable evidence (mutation ledgers, …)   | A labelled data section (`mutations:`) — exempt from the prose budget              |
| Reasoning only your repo will ever need           | Your repo — a code comment, a commit message. Not shared-context at all            |

On one feature, half of all log entries ran over the 200-word budget, several past 500, because analysis that belonged in an ADR was pasted into a `[ch]`. Every other repo paid to read it on every resume.

**Opt-out for genuinely oversize artifacts** (e.g. an RFC-shaped `ask`): make the first non-blank body line, immediately after the frontmatter:

```
# allow-oversize: <one-line reason — e.g. "v2.1 scope RFC; mirrors PR description">
```

Use sparingly. The next agent still pays the read cost — prefer splitting into a `decisions/` ADR + a short `log/` pointer.

### Retiring old entries

Drop a `<original-stem>.superseded.md` tombstone (frontmatter only, empty body). Agents skip the original by default; the dashboard badges it as superseded. This is how append-only is honoured while pruning. Frontmatter shape in [`README.md` §7](./README.md#7-artefact-formats).

### Signalling "I'm done with my part"

When a repo finishes its work on a feature but the feature isn't fully closed (other repos still have work to do, deploy still pending, etc.), don't go silent — leave a clear marker so the rest of the team isn't guessing whether you're stuck or waiting:

1. Write a fresh `repos/<self>/<iso>.positional` with:
   - `current_goal: idle — waiting on <repo|event>` (e.g. `idle — waiting on app-gateway` or `idle — waiting on prod deploy slot`).
   - `next: ` (empty).
   - `blocked_on: <one-phrase blocker>` if there's something specific others should action. The dashboard surfaces `blocked_on` automatically; this is how you make the wait visible without writing a log entry.
2. Optionally: a single `[fy]` log line if it's worth announcing ("test-repo-1 done; output is X; see Y").

No protocol change — just a documented pattern. `/close-project` is the right verb only when the *whole feature* is wrapping up.

### Signalling "waiting on the human"

When progress is gated on something only the human can do (deploy, approval, credentials, a decision):

1. In your positional, prefix the blocker with `human:` — e.g. `blocked_on: human: deploy subs-gw build 214 to prod`. The dashboard pins human-gated blockers to the top of "Needs your attention" and they don't age out.
2. If the *whole feature* is parked on the human, the snapshot (yours at bootstrap, or the orchestrator's at `/refresh`) sets `status: blocked-on-human`.

This is how a feature avoids the false `active`/"on-track" state while it sits parked for weeks behind a human action. The render layer also flags any `active` feature with no content write for 14+ days: "idle — close or pause?".

### New-contract shape gate

v1.0.0 of a new API is a design commitment consumers immediately code against. Before building it, the owner posts the proposed shape as a `[q]` to every consumer — endpoint(s), request/response sketch, error posture — and builds only after a shape `[a]`/`[ak]` lands. The review question is the consumer's **usage pattern**, not field names: a consumer iterating a cohort wants a batch call, not a per-item GET; a fire-and-forget producer doesn't need a read-back. One round-trip costs minutes; a retired version costs a build-verify cycle (the subs-refresh v1.0.0 → v1.1.0 → breaking v2.0.0 arc is the case this gate exists to prevent).

### Peer self-reports (pre-milestone cross-check)

Before a milestone synthesis — cross-repo audit, phase close, handing to human review — ask each participating repo for a **self-report** instead of inferring their state from the log: one `[q]` per repo ("post your own summary: what you built, verification state, committed or still local, open threads, risks — I want your self-report, not my inference"). The `[a]`s become the milestone's ground truth. In practice these surface exactly what synthesis misses: uncommitted work, deploy-ordering risks, not-yet-real claims. Cost: one log round-trip per repo.

---

## Human consumption

```bash
open dashboard.html                      # cross-feature view; "needs your attention" pinned to top
cat features/<slug>/MISSION.md           # what we agreed to do
open features/<slug>/orchestrator/$(ls features/<slug>/orchestrator/ | sort | tail -1)
                                         # latest snapshot in isolation
ls features/<slug>/orchestrator/         # changelog (newest at bottom)
```
