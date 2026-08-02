---
description: Write a digest + cursor before /clear so the next session resumes cheaply
argument-hint: <feature-slug>
---

Handoff on feature **$ARGUMENTS** before `/clear` or session end. Protocol: `framework/README.md` §2 → Session end.

**Safety nets exist; this command is still the quality path.** If a session ends without /handoff, the SessionEnd hook writes a trace-derived `auto: true` cursor (bookmark only), and the renderer flags written-but-unswept promises. What no net can recover is the digest — session synthesis lives in your context and dies with it — and promises that were never written down. That's what these steps are for.

**Format note (see README §7):** Digest and cursor stay YAML+body — no DSL writes in this command. But the **count** in step 1 spans both DSL entries (`log/*.dsl`) and legacy `log/*.md`.

**Steps, in order: digest → obligation sweep → cursor → idle positional → checkpoint → index.**

### 1. Digest (conditional)

Count log entries newer than the latest `digest/<file>.md` — both `log/*.dsl` and legacy `log/*.md`, comparing filename timestamp or `at:` against the digest's `at:`.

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

**Tombstone your previous digest.** A digest is a point-in-time handoff, not history — once the new one exists the old one is dead weight every future reader pays for (superseded digests once reached ~36% of a feature's corpus). Drop a sibling tombstone for **your own** most recent prior digest, unless it is already tombstoned or this is your first:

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

**Then ask the same question about durable knowledge:** did this session establish something that outlives the feature — a house pattern confirmed, a convention settled, a shared term pinned down, a repo-wide gotcha found? If yes, that is a `/global-add <project> <category> <slug>`, not a log entry. A log entry is read once by whoever is on the inbox that day; a globals entry is what stops the *next* feature re-deriving it. This is the least-used command in the framework and the most consistently regretted: one feature re-audited the same donor service four separate times from four separate repos, and its project's `globals/` folder ended with a single entry and a `PROJECT.md` still holding a TODO placeholder.

### 3. Cursor (always)

**Overwrite** `features/$ARGUMENTS/cursors/<your-repo>/current.md` (rolling, one per repo per feature):

- `at:` — now, from `date -u +"%Y-%m-%dT%H:%M:%SZ"`.
- `last_checkpoint_read` — the orchestrator snapshot you used, or the digest you just wrote if there is no snapshot yet.
- `last_log_read` — latest log entry processed, filename or `@at:` (both sort correctly, both formats).
- `last_pivot_read` — latest `[pv]` acknowledged, or `null`.
- `contracts_synced` — per-API version file you're synced against.
- `last_decision_read` — latest decision filename read.
- `mission_amendments` — the `Amendments:` count from `_index.md`, so the next resume can skip re-reading an unchanged MISSION.md.

Body: one short line — what next-session-you should remember in ≤ 5 words. Leave any legacy timestamped cursor files alone; `current.md` is the source of truth.

### 4. Idle positional (when your part is done but the feature isn't)

If you've finished your work on this feature but the whole feature isn't closing (other repos still owe work, deploy pending, etc.), write a fresh `repos/<self>/<UTC-ISO-timestamp>Z.positional` with `current_goal: idle — waiting on <repo|event>`, empty `next`, and `blocked_on: <one-phrase blocker>` (prefix `human: ` when only the human can clear it — those pin to the dashboard top and never age out). The dashboard surfaces `blocked_on` automatically. See `framework/CONVENTIONS.md` → "Signalling I'm done with my part."

Skip this step if you're mid-work and just clearing context — your existing positional already reflects in-progress state.

### 5. Checkpoint — delta snapshot (only if step 1 wrote a digest)

One extra write now, from state you already hold, instead of the next session paying a cold `/refresh` (~8k) to recover it. Write **as `orchestrator`** — this file only. Path: `features/$ARGUMENTS/orchestrator/<UTC-ISO-timestamp>Z-orchestrator.md`.

**Re-list `orchestrator/` first.** `delta_of:` must name the newest snapshot that exists *now*, not the one you loaded at session start — a peer handing off concurrently will have written one, and a delta pointing at a superseded parent forks the chain so there is no longer a single "latest checkpoint". If that newest snapshot already covers what your session did, **skip this step**: say so in the wrap-up rather than writing a near-duplicate.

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
