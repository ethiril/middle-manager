---
description: Catch-up resume on a shared-context feature (new session or after a break)
argument-hint: <feature-slug>
---

Catch-up on feature **$ARGUMENTS**. Protocol: `framework/README.md` §2 + this file. Reports state + next action; doesn't write inbox responses (use `/resume` for that).

<!-- shared:skip-rule -->
**Format-protocol skip rule:** Check `shared_context_framework_version` in your repo's `<CWD>/.claude/settings.local.json` (**not** `~/.claude/settings.local.json`). If it equals **6** (current — declared at README §7's `FRAMEWORK_VERSION`), the format note below is a complete substitute and you can skip re-reading §7. If it is missing or lower, read §7 in full, then bump the field. If it is higher, your slash command is out of date — say so rather than guessing.
<!-- /shared:skip-rule -->

<!-- shared:format-note -->
**Format note (≈ README §7, v6):** Logs are per-event DSL files in `log/` — `<iso>Z-<repo>-<slug>.dsl`, whole file one line: `from > to [kind] @at: summary | refs: … | body`. Ack slugs use `-ak-`, pivots `-pv-`; a targeted single-recipient `[ak]` may carry a body, broadcast `> all [ak]` sweeps stay body-less. Kinds are `cc q a fy bl pv ch ak tk` plus `dv` — a human directive quoted verbatim, `<self> > all`, never acked. Repo statuses are `<iso>Z.positional`, 9 `|`-separated fields. Contracts are `<iso>Z-<repo>-v<X.Y.Z>.dsl`, or md+YAML at the same stem with `.md` when the surface is too large for one line. Rolling files: `owed.dsl` at the feature root holds **open lines only** (`<iso> <repo> owes: … | trigger: … | refs: …`; resolve by appending ` | done: <iso> refs: <file>`, cancel with ` | done: <iso> refs: cancelled — <reason>`, mark a fired-but-unwritten trigger with ` | unblocked: <iso> refs: …`; `trigger: human: …` marks a line only the human can release) — resolved lines are swept into `owed.done.dsl` by the index builder, which only `/audit` reads and nobody writes by hand. Per-repo `touched.dsl` is `path | @iso: desc | keywords: …`. Filename stamps come from `date -u +"%Y-%m-%dT%H-%M-%SZ"` — never hand-composed; lint rejects a stamp more than 2 minutes ahead. Legacy `*.md`+YAML and Z-less filenames still parse.
<!-- /shared:format-note -->

### Read order — lead with the index, drill down as needed

1. **`features/$ARGUMENTS/_index.md` first.** Generated. Contains: mission status + lifecycle flags (idle / blocked-on-human / pre-pivot briefs) + open obligations (owed.dsl) + checkpoint (when the snapshot is fresh: its Headline / Open for the human / Next up / Where each repo stands excerpts; when stale: a **derived** current-state block from positionals + digests + open [q]s — trust that over the snapshot) + recent decisions + recent log + digests + latest positional per repo. ~85% of catch-up needs in one read.
2. `features/$ARGUMENTS/MISSION.md` — feature identity. Skip if already loaded this session. **If frontmatter has `project: <id>`,** also read `globals/<id>/PROJECT.md` + `globals/<id>/_index.md` once per session. **Never bulk-load** entry files — pull specific entries only when the catch-up surfaces a task that hits matching keywords (README §2).
3. Latest file in `features/$ARGUMENTS/orchestrator/` — **conditional**. Skip if `_index` excerpts answered everything. Open only for sections `_index` doesn't embed (e.g. `What shipped since the last snapshot`, `Decisions made`) or if a referenced filename in the excerpts needs broader context. **Stale-snapshot rule:** if `_index` banners the snapshot as stale by more than 10 writes, run `/refresh $ARGUMENTS` before deep-reading — a fresh snapshot is cheaper than re-deriving state from the raw log.
4. `features/$ARGUMENTS/cursors/<self>/current.md` (rolling). Fall back to latest timestamped file if missing.
5. `features/$ARGUMENTS/repos/<self>/` latest positional — your task brief.
6. **Drill down as `_index` guides:**
   - Log entries newer than `cursor.last_log_read` that `_index` flagged (asks `to:` you, pivots, contract-changes affecting your code). Skip ones already summarised.
   - For each API surface you'll actually touch: latest `contracts/<api>/*.dsl` (or legacy `.md`).
   - Decisions newer than `cursor.last_decision_read` with `status: accepted` — open only the ones `_index` suggests are relevant. Don't read every ADR.
7. **Git state (one call, bounded).** Run `git status --short && git branch --show-current` once. Stop there — don't dig into `git log`, branch history, or remote state unless an inbox item specifically calls for it. The goal is orientation, not investigation.

Default skips apply (README §2).

**Watch for in-session pivot triggers.** Before reporting state, scan the current conversation: if direction has materially shifted, propose `/pivot $ARGUMENTS <reason>` first.

Budget ≤ 5k tokens. Report state + next action.
