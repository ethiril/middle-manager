---
description: Full-history audit of a shared-context feature
argument-hint: <feature-slug>
---

Full audit of feature **$ARGUMENTS**. Protocol: `framework/README.md` §2 → Full audit.

<!-- shared:skip-rule -->
**Format-protocol skip rule:** Check `shared_context_framework_version` in your repo's `<CWD>/.claude/settings.local.json` (**not** `~/.claude/settings.local.json`). If it equals **6** (current — declared at README §7's `FRAMEWORK_VERSION`), the format note below is a complete substitute and you can skip re-reading §7. If it is missing or lower, read §7 in full, then bump the field. If it is higher, your slash command is out of date — say so rather than guessing.
<!-- /shared:skip-rule -->

<!-- shared:format-note -->
**Format note (≈ README §7, v6):** Logs are per-event DSL files in `log/` — `<iso>Z-<repo>-<slug>.dsl`, whole file one line: `from > to [kind] @at: summary | refs: … | body`. Ack slugs use `-ak-`, pivots `-pv-`; a targeted single-recipient `[ak]` may carry a body, broadcast `> all [ak]` sweeps stay body-less. Kinds are `cc q a fy bl pv ch ak tk` plus `dv` — a human directive quoted verbatim, `<self> > all`, never acked. Repo statuses are `<iso>Z.positional`, 9 `|`-separated fields. Contracts are `<iso>Z-<repo>-v<X.Y.Z>.dsl`, or md+YAML at the same stem with `.md` when the surface is too large for one line. Rolling files: `owed.dsl` at the feature root holds **open lines only** (`<iso> <repo> owes: … | trigger: … | refs: …`; resolve by appending ` | done: <iso> refs: <file>`, cancel with ` | done: <iso> refs: cancelled — <reason>`, mark a fired-but-unwritten trigger with ` | unblocked: <iso> refs: …`; `trigger: human: …` marks a line only the human can release) — resolved lines are swept into `owed.done.dsl` by the index builder, which only `/audit` reads and nobody writes by hand. Per-repo `touched.dsl` is `path | @iso: desc | keywords: …`. Filename stamps come from `date -u +"%Y-%m-%dT%H-%M-%SZ"` — never hand-composed; lint rejects a stamp more than 2 minutes ahead. Legacy `*.md`+YAML and Z-less filenames still parse.
<!-- /shared:format-note -->

Audit reads **everything** regardless of format — superseded entries, tombstoned digests, `[pv]`-retired lines, and `owed.done.dsl`. It is the only command that opens the obligation archive.

**Audit differs from `/catch-up`:**
- Reads every log/decision/contract version newer than your cursor, **regardless of `to:`**.
- **Includes `status: superseded` entries, tombstones, and DSL entries retired by a later `[pv]`'s `supersedes:`.**
- **Reads `owed.done.dsl` as well as `owed.dsl`** — resolved obligations are swept into the archive by the index builder, so the full promise history (including lines cancelled with a reason) lives there. This is the only command that opens it.
- **No soft token budget.**

**Steps:**

1. Run the `/catch-up` read list first.
2. Read every entry in `features/$ARGUMENTS/{log,decisions,contracts/<api>,digest}/` newer than your cursor — including superseded. For DSL log: every `.dsl` file in `log/` whose filename timestamp (or `@at:`) is newer than the cursor (including ones retired by later `[pv]`s — that's the supersession chain you're auditing).
3. For each tombstone (`*.superseded.md`), also read the original it points at — needed to reconstruct the supersession chain. For pivot retirements, read both the `[pv]` entry and every entry it supersedes.

**Report:** summarise the supersession chain (retired → replacement) across both YAML tombstones and DSL pivots, call out inconsistencies, then say what prompted the audit.
