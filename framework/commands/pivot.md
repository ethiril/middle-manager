---
description: Record a direction change on a shared-context feature
argument-hint: <feature-slug> <one-line reason>
---

Pivot feature. `$ARGUMENTS` = `<slug> <reason>` (first token is slug, rest is reason).

Pivot writes are listed in `framework/README.md` §5 (row "Direction is changing"). 2 mandatory writes (log + tombstones) + 1 conditional (placeholder decisions). Interactive prompts keep the human in the loop on retire/replace.

**The `[pv]` log is the single authoritative record of the pivot.** No parallel digest retelling it, no full recap in the next snapshot or MISSION amendment — those reference the pivot filename with at most a one-line recap. (The retro found pivots retold 4–6×; every retelling is context tokens every later reader pays again.)

### 0. Is this actually a pivot?

**A pivot retires something already built or agreed** — a built/verified design, an accepted decision's mechanism, a contract surface a consumer has coded against.

- Breaking contract version that retires a built design → **pivot**. The `[cc]` and the `[pv]` travel together; the pivot's tombstone scan (step 1) catches the decisions the `[cc]` alone would leave referencing dead mechanics.
- Additive contract bump, scope change via MISSION amendment, tactic change inside your own repo → **not a pivot**.

(The subs-refresh retro case: a breaking v2.0.0 deleted a built-and-verified 404-marker consumer design with no `[pv]` — two accepted decisions kept describing wire semantics that no longer existed.)

### 1. Scan for tombstone candidates

Read:
- `features/<slug>/decisions/` (active only — skip `status: superseded` and tombstoned).
- `features/<slug>/contracts/<api>/` latest per API (skip superseded).
- Pivot reason from `$ARGUMENTS` — what does it invalidate?

Build a candidate list. **Conservative bias**: include anything plausibly affected; user deselects what should stay.

### 2. Confirm retirement (AskUserQuestion)

If 1–4 candidates: call `AskUserQuestion` once, one question per candidate. Header: `"ADR: <slug>"`. Options (≤ 4, recommended first):

- **Tombstone now** — write `.superseded.md` sibling. *Recommended when* pivot clearly invalidates.
- **Keep active** — pivot doesn't actually retire this. *Recommended when in doubt.*
- **Defer** — leave for follow-up pivot; flag in pivot log but don't tombstone yet.

If > 4 candidates: numbered table + one open-ended "which to tombstone?" prompt (note the 4-question cap).

### 3. Confirm replacements (AskUserQuestion)

For each **Tombstone now** item, ask what replaces it. 1–4 items: one question per item. Header: `"Replace <item-name>"`. Options:

- **Placeholder ADR now** — stub `decisions/<iso>-<slug>.md` with `status: proposed`, sentence-level direction. *Recommended when* new shape is known but not designed.
- **Later, separately** — note replacement is owed in pivot log; don't write now. *Recommended when* new shape still being figured out.
- **No replacement** — pivot direction is *away from* this with nothing taking its place. *Recommended for* genuinely retired ideas.

The "placeholder ADR now" path closes the gap where a tombstone lands hours before its replacement, leaving downstream work unclear.

### 4. Pivot log

Write a new file `features/<slug>/log/<UTC-ISO-timestamp>Z-<your-repo>-pv-<slug>.dsl` (single DSL line; the `-pv-` token is the v4 canonical slug — `-pivot-` is lint-rejected):

```
<your-repo> > all [pv] @<ISO>: One sentence — the new direction. | refs: <any new contract or decision files written in step 5> | supersedes: all-prior | <body — see below>
```

`supersedes:` may be `all-prior`, a comma-separated list of prior log filenames, or `@at:` timestamps to retire specific entries. The trailing body section is plain prose after the final `|` (100–250 words; lint caps at 200 — append `# allow-oversize: pivot body covers N retired items` at the end of the line if you need to exceed it).

Body content: why pivoting, what's still valid, what to ignore from before, what changes for whom. For each tombstoned-with-no-replacement or deferred-replacement, add a "what's owed" bullet (use `~` or `;` inside the body since `|` is the field separator).

### 4b. Notify consumers at decision time — never gated on deploy

If the pivot changes anything a consumer repo observes (status codes, payloads, event shapes, endpoints), the consumer-facing notification fires **now**, as part of this pivot: either the `[pv]` itself carries `to: <consumers>` context in its body ("this changes X for you when deployed"), or write a separate `[q]`/`[fy]` to the affected repo in the same session.

**Do not** hold the notification until the change is deployed — that's how a 402→403 gate change ships with the consumer still coding against 402. The *deploy* (or any other future step the pivot depends on) becomes an `owed.dsl` line instead:

```
<iso> <your-repo> owes: deploy <change> to <env>; confirm to <consumer> | trigger: <deploy/event> | refs: <pivot-log-filename>
```

Format: README §7 → obligation ledger. The decision travels immediately; only the fulfilment is deferred, and the ledger keeps it visible until done.

### 5. Tombstones + placeholders

**Each "Tombstone now" item:**

`<folder>/<original-stem>.superseded.md`:

```yaml
---
type: tombstone
original: <original-filename>
superseded_by: <pivot-log-filename or placeholder-decision-filename>
at: <ISO>
---
```

**Each "Placeholder ADR now" item:**

`decisions/<iso>-<placeholder-slug>.md`:

```yaml
---
type: decision
title: <one-line title — the new direction at sentence-level>
author: <your-repo>
at: <ISO>
summary: One sentence — the rule and its scope.
status: proposed
affects: [<api or area>]
supersedes: <the tombstoned decision's filename>
---
```

Body 50–150 words. ≤ 3 bullets stating the new direction. `status: proposed` — team accepts/refines after the pivot lands.

### 6. No digest — reference, don't retell

Do **not** write a digest as part of the pivot. The `[pv]` body is the authoritative account; a same-content digest is pure duplication. Later artefacts that need to mention the pivot (your next session-end digest, the orchestrator's next snapshot, a MISSION amendment) reference the pivot log filename plus **at most one recap line**.

If the pivot also produced substantial *code/state* change worth a checkpoint, that's your normal `/handoff` digest at session end — scoped to state, referencing the pivot file rather than restating it.

### 7. Checkpoint — delta snapshot (always)

A checkpoint still pointing at the retired direction is what the next session resumes from. You hold the state now — spend one write. **As `orchestrator`**, this file only: `features/<slug>/orchestrator/<UTC-ISO-timestamp>Z-orchestrator.md`.

- Frontmatter: `type: orchestrator-snapshot`, `author: orchestrator`, `at:` (ISO w/ colons), `status:`, `trigger: pivot`, `summary:` (≤ 30 words), `delta_of: <prev snapshot filename>`, `unchanged_from_prev: [<sections omitted>]`.
- Body: new direction as Headline, what it retired, anything now owed or open for the human. **Reference the `[pv]` filename — don't retell it** (step 6). ≤ 250 words.
- Write **full** instead (≤ 500 words) when there's no prior snapshot, or when the last two both carry `delta_of:`.
- Ask the human nothing — the decision is made.

### 8. Rebuild the index (always, last)

```bash
node framework/bin/build-index.mjs <slug>
```

Until this runs, `_index.md` still describes the pre-pivot direction to everyone who reads it. Zero tokens. Not the dashboard.

### 9. Wrap up

2–3 lines: what you tombstoned, what placeholders you wrote (or what's owed — check the `owed.dsl` lines from step 4b landed), and the new direction's headline.
