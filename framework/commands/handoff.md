---
description: Write a digest + cursor before /clear so the next session resumes cheaply
argument-hint: <feature-slug>
---

Handoff on feature **$ARGUMENTS** before `/clear` or session end. Protocol: `framework/README.md` §2 → Session end.

**Safety nets exist; this command is still the quality path.** If a session ends without /handoff, the SessionEnd hook writes a trace-derived `auto: true` cursor (bookmark only), and the renderer flags written-but-unswept promises. What no net can recover is the digest — session synthesis lives in your context and dies with it — and promises that were never written down. That's what these steps are for.

**Format note (see README §7):** Digest and cursor stay YAML+body — no DSL writes in this command. But the **count** in step 1 spans both DSL entries (`log/*.dsl`) and legacy `log/*.md`.

**Steps, in order: digest → obligation sweep → cursor → idle positional → checkpoint → index.**

### 1. Digest (conditional)

Count log entries newer than the latest `digest/<file>.md` (or all logs if no digest). Sum across formats:
- `.dsl` files in `features/$ARGUMENTS/log/` whose filename timestamp (or `@at:`) is after the digest's `at:`.
- Files matching `features/$ARGUMENTS/log/*.md` whose frontmatter `at:` (or filename timestamp) is after the digest's `at:`.

| logs since last digest | action |
|---|---|
| 0 | skip silently |
| 1–4 | usually skip — tell user "n logs since last digest; not writing." |
| 5–9 | `AskUserQuestion`: write digest? Recommended yes if substantial progress this session, no if mostly acks. |
| ≥10 | write without asking |
| no digest exists yet **and** > 0 substantive events (`[q]`/`[a]`/`[ch]`/`[cc]`/`[bl]`/`[pv]`/`[tk]`) | write without asking |
| no digest exists yet **and** only handshake events (`[fy]`/`[ak]`) | skip — tell user "first digest deferred; nothing substantive landed yet." |
| substantial code progress this session | write without asking |

If writing: `features/$ARGUMENTS/digest/<UTC-ISO-timestamp>Z-<your-repo>.md`. Cover per repo: current goal, done, next, blocked, contracts in play (with version), open cross-repo questions. Reference (don't restate) contracts and decisions in `refs:`. Frontmatter `summary:` is required (one sentence ≤ 30 words, **single line** — no `>` block scalars) and `author: <your-repo>`. Body 400–800 words (lint cap 800).

**Tombstone your previous digest.** A digest is a point-in-time handoff, not history — once your new one exists, your old one is dead weight every future reader pays for (the retro measured ~36% of one feature's corpus as superseded digests). After writing the new digest, drop a sibling tombstone for **your own** most recent prior digest (skip if it's already tombstoned or this is your first):

```yaml
# digest/<old-stem>.superseded.md
---
type: tombstone
variant: superseded
original: <old-digest-filename>
superseded_by: <new-digest-filename>
at: <ISO with colons>
---
```

Default reads skip tombstoned digests; `/audit` still sees everything. Never tombstone another repo's digest, and never tombstone a `kind: closing` digest.

If you wrote a digest, step 5 turns it into a checkpoint. If you skipped it, skip step 5 too.

### 2. Obligation sweep (always, before the cursor write)

Scan what **this session** wrote — the digest from step 1 (or the one you skipped writing: scan your session's log entries instead) — for promised future writes. Trigger phrases: "owed", "will `[fy]` after…", "pending deploy", "bump to vX pending", "once <event> lands", "notify <repo> when…".

For **each** promise found, require a matching open line in `features/$ARGUMENTS/owed.dsl` (format: README §7 → obligation ledger). Missing → append it now:

```
<iso-with-colons> <your-repo> owes: <what, ≤ 20 words> | trigger: <event-or-date> | refs: <the log/digest file that made the promise>
```

Also check your existing open lines in `owed.dsl` (edit in place, own lines only):

- Fulfilled this session → append ` | done: <iso> refs: <fulfilling-file>`.
- Trigger fired but the write is still pending (deploy landed, you ran out of session) → append ` | unblocked: <iso> refs: <evidence-file>` so the line surfaces as actionable-now (v5).
- Trigger died this session (the ask it depended on was declined, direction changed) → cancel: ` | done: <iso> refs: cancelled — <reason>`. Same move when the index flags one of your lines as "owed-line trigger answered".

A promise that lives only in prose is a dropped write next session — the ledger is what `/resume` re-surfaces and `/close-project` blocks on.

### 3. Cursor (always)

**Overwrite** `features/$ARGUMENTS/cursors/<your-repo>/current.md` (rolling — one per repo per feature, edited in place):

- `at:` — now, ISO with colons (`date -u +"%Y-%m-%dT%H:%M:%SZ"`).
- `last_checkpoint_read` — orchestrator snapshot filename used (or the digest you just wrote if no snapshot yet).
- `last_log_read` — filename of the latest log entry processed (or its `@at:` ISO — both compare correctly against filename timestamps). Works for both `.dsl` and legacy `.md` entries.
- `last_pivot_read` — latest `[pv]` entry filename (or `@at:` ISO) acknowledged (or `null`).
- `contracts_synced` — per-API version file you're synced against (`.dsl` or legacy `.md`).
- `last_decision_read` — latest decision filename read (YAML).

Body: one short line — what next-session-you should remember in ≤ 5 words. Frontmatter does the work.

Legacy timestamped cursor files: leave them. `current.md` is the source of truth.

### 4. Idle positional (when your part is done but the feature isn't)

If you've finished your work on this feature but the whole feature isn't closing (other repos still owe work, deploy pending, etc.), write a fresh `repos/<self>/<UTC-ISO-timestamp>Z.positional` with `current_goal: idle — waiting on <repo|event>`, empty `next`, and `blocked_on: <one-phrase blocker>` (prefix `human: ` when only the human can clear it — those pin to the dashboard top and never age out). The dashboard surfaces `blocked_on` automatically. See `framework/CONVENTIONS.md` → "Signalling I'm done with my part."

Skip this step if you're mid-work and just clearing context — your existing positional already reflects in-progress state.

### 5. Checkpoint — delta snapshot (only if step 1 wrote a digest)

One extra write now, from state you already hold, instead of the next session paying a cold `/refresh` (~8k) to recover it. Write **as `orchestrator`** — this file only. Path: `features/$ARGUMENTS/orchestrator/<UTC-ISO-timestamp>Z-orchestrator.md`.

- Frontmatter: `type: orchestrator-snapshot`, `author: orchestrator`, `at:` (ISO w/ colons), `status:`, `trigger: handoff`, `summary:` (≤ 30 words), `delta_of: <prev snapshot filename>`, `unchanged_from_prev: [<sections omitted>]`.
- Body: **only what moved** — Headline, What shipped, your repo's row, Open for the human. ≤ 250 words (CONVENTIONS).
- Write **full** instead (≤ 500 words) when there's no prior snapshot, or when the last two both carry `delta_of:` — never a third delta in a row.
- **Ask the human nothing.** Park decisions under "Open for the human"; `/refresh` surfaces them.
- You're one repo: don't synthesise others beyond their latest digests and positionals.

### 6. Rebuild the index (always, last)

```bash
node framework/bin/build-index.mjs $ARGUMENTS
```

`_index.md` is the first thing the next session reads; it must include what you just wrote. Zero tokens. Not the dashboard.

**Confirm** what you wrote and what you'd resume with. If you skipped the digest (and so the snapshot), say so explicitly.
