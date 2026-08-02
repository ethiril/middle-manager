---
description: Re-synthesise a feature's orchestrator snapshot from cold — full read of the feature's state
argument-hint: <feature-slug>
---

Re-synthesise the orchestrator snapshot for feature **$ARGUMENTS**.

**This is the cold-start path, not the routine one.** `/handoff`, `/pivot` and `/close-project` each write a delta snapshot from state they already hold — that's where most snapshots come from, and it costs them one extra write. `/refresh` pays the full ~8k-token read instead, so run it only when that's what you actually need:

- You're picking a feature up cold and `_index.md` banners the snapshot as stale (its derived-state block lists the gap).
- Direction shifted across several sessions and the last delta chain no longer adds up.
- You're about to check in with the human and want the synthesised view current.
- There are decisions pending that need the human — this is the only snapshot path that stops to ask (step 4).

It does **not** touch the dashboard. That's `/dashboard`, and it's optional.

### 1. Adopt orchestrator role

Read `framework/orchestrator/brief.md`. For `/refresh` you write as `orchestrator`, not your repo. You only write to `features/<slug>/orchestrator/<timestamp>-orchestrator.md` (and `MISSION.md` for amendments — step 5). Do **not** touch `log/`, `repos/<self>/`, `decisions/`, `contracts/`, `digest/`.

### 2. Read inputs (per the brief)

<!-- shared:skip-rule -->
**Format-protocol skip rule:** Check `shared_context_framework_version` in your repo's `<CWD>/.claude/settings.local.json` (**not** `~/.claude/settings.local.json`). If it equals **6** (current — declared at README §7's `FRAMEWORK_VERSION`), the format note below is a complete substitute and you can skip re-reading §7. If it is missing or lower, read §7 in full, then bump the field. If it is higher, your slash command is out of date — say so rather than guessing.
<!-- /shared:skip-rule -->

<!-- shared:format-note -->
**Format note (≈ README §7, v6):** Logs are per-event DSL files in `log/` — `<iso>Z-<repo>-<slug>.dsl`, whole file one line: `from > to [kind] @at: summary | refs: … | body`. Ack slugs use `-ak-`, pivots `-pv-`; a targeted single-recipient `[ak]` may carry a body, broadcast `> all [ak]` sweeps stay body-less. Kinds are `cc q a fy bl pv ch ak tk` plus `dv` — a human directive quoted verbatim, `<self> > all`, never acked. Repo statuses are `<iso>Z.positional`, 9 `|`-separated fields. Contracts are `<iso>Z-<repo>-v<X.Y.Z>.dsl`, or md+YAML at the same stem with `.md` when the surface is too large for one line. Rolling files: `owed.dsl` at the feature root holds **open lines only** (`<iso> <repo> owes: … | trigger: … | refs: …`; resolve by appending ` | done: <iso> refs: <file>`, cancel with ` | done: <iso> refs: cancelled — <reason>`, mark a fired-but-unwritten trigger with ` | unblocked: <iso> refs: …`; `trigger: human: …` marks a line only the human can release) — resolved lines are swept into `owed.done.dsl` by the index builder, which only `/audit` reads and nobody writes by hand. Per-repo `touched.dsl` is `path | @iso: desc | keywords: …`. Filename stamps come from `date -u +"%Y-%m-%dT%H-%M-%SZ"` — never hand-composed; lint rejects a stamp more than 2 minutes ahead. Legacy `*.md`+YAML and Z-less filenames still parse.
<!-- /shared:format-note -->

As orchestrator your CWD is typically the shared-context root, so the settings file above is the repo-root one. Inputs span DSL and YAML alike — read both shapes and filter by the same fields. Open `owed.dsl` lines whose trigger involves the human belong in "Open for the human"; a line with an `unblocked:` section has a fired trigger, so surface it as actionable now. The per-repo `touched.dsl` file index is agent working memory, **not** a dashboard input — don't read it here.

1. `features/$ARGUMENTS/MISSION.md` (YAML).
2. Previous snapshot — `features/$ARGUMENTS/orchestrator/` latest file (YAML).
3. Latest digest per repo — `features/$ARGUMENTS/digest/` (YAML).
4. Latest status per repo — `features/$ARGUMENTS/repos/<repo>/` latest `.positional` (fallback: legacy `.md`).
5. Log entries newer than previous snapshot — `features/$ARGUMENTS/log/*.dsl` (newer than snapshot `at:`) **plus** legacy `log/*.md`. Treat retired-by-`[pv]` entries as out of scope.
6. Decisions newer than previous snapshot — `features/$ARGUMENTS/decisions/` (YAML).
7. Contracts — only if a digest mentions a version change. `.dsl` or legacy `.md`.

Budget ≤ ~8k tokens. If a single feature exceeds, read MISSION + latest digest + latest repo statuses only and say so in the snapshot.

### 3. Delta or full snapshot?

| Previous snapshot | Activity since | → Write |
|---|---|---|
| < 1h old | only acks/cursors/inbox-clearing | **delta**: frontmatter has `delta_of: <prev-filename>` and `unchanged_from_prev: [<sections>]`; body covers only what's new |
| otherwise | — | **full**, per `framework/CONVENTIONS.md` |

Main efficiency lever. Don't write a full snapshot just because the hook would have.

### 4. Surface pending decisions (AskUserQuestion)

Scan inputs for items requiring a human call. Ask one question per item, ≤ 4 options, each option ≤ 1 sentence. Trigger examples:

- `kind: pivot` newer than latest `MISSION.md` amendment → "Amend MISSION scope for `<pivot>`?"
- Contract path rename diverges from `MISSION` scope → ask about amending
- Decision `status: superseded` in a log without a sibling tombstone → ask whether to tombstone
- "Open for the human" item > 24h with no change → escalate or drop

**Don't invent questions.** If nothing genuine is pending, skip and write.

If the user's answer requires a follow-up edit (e.g. "Yes, amend MISSION"), do that edit before writing the snapshot so it can reference it.

### 5. Optional MISSION.md amendment

Only file outside `orchestrator/` you may edit. Append under `## Amendments`:

```
- YYYY-MM-DD — orchestrator: <one-line summary, ref source filename>
```

If a pivot fundamentally changes Goal or Scope, also edit those sections — minimal and surgical. Note the amendment in the snapshot's "Decisions made".

### 6. Write the snapshot

`features/$ARGUMENTS/orchestrator/<UTC-ISO-timestamp>Z-orchestrator.md` (timestamp: `date -u +"%Y-%m-%dT%H-%M-%SZ"`). Frontmatter `trigger: manual`; `status:` may be `blocked-on-human` when the feature is parked on human action (CONVENTIONS). Body per `framework/CONVENTIONS.md`, ≤ 500 words.

**"Open for the human"**: include inline `first_raised:` date if carried over from a prior snapshot (`<item> — first raised 2026-05-15`). Drop resolved items.

### 7. Rebuild the index (always, last)

```bash
node framework/bin/build-index.mjs $ARGUMENTS
```

From the shared-context root. Makes the snapshot you just wrote the checkpoint the next agent sees. Zero tokens. Not the dashboard — that's `/dashboard`.

### 8. Confirm

One sentence each: which file you wrote, what (if anything) was newly surfaced, whether you amended `MISSION.md`. No re-narration of the snapshot body.

## Notes

- Delta mode is the main efficiency lever — a snapshot that only states what changed is a few hundred tokens.
- Repo-session invocation is fine — CWD doesn't matter, only that writes go to the right paths. Switch identity to `orchestrator` for `/refresh`, then back.
- If you find yourself running `/refresh` right after your own `/handoff`, something's off: `/handoff` already wrote the delta snapshot. Check the snapshot list before paying for a cold read.
