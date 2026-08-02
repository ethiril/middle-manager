# Canonical shared command blocks

Single source for the paragraphs that several slash commands need to state
identically. `bin/sync-command-blocks.mjs` stamps them into the command files
between `<!-- shared:<name> -->` markers; `--check` fails if a copy has drifted.

**Why generated rather than referenced.** The blocks stay *inlined* in each
command because a command body is already in the model's context when it runs —
pointing at a separate file would cost a tool call and more tokens than the
duplication does. What inlining cannot survive is hand-maintenance: the format
note lived in five files, and a `FRAMEWORK_VERSION` bump updated three of them.
The two stragglers went on telling agents they were fully briefed at the new
version while describing the old formats, which is worse than having no note at
all — a stale copy is authoritative-looking. Edit this file, run the script.

`{{VERSION}}` is substituted with `FRAMEWORK_VERSION` (read from
`bin/wire-repo.py`, cross-checked against README §7).

A command may add its own sentence immediately *after* a block's closing marker;
that text is never touched. Use it for command-specific emphasis rather than
forking the shared wording.

---

<!-- block: skip-rule -->
**Format-protocol skip rule:** Check `shared_context_framework_version` in your repo's `<CWD>/.claude/settings.local.json` (**not** `~/.claude/settings.local.json`). If it equals **{{VERSION}}** (current — declared at README §7's `FRAMEWORK_VERSION`), the format note below is a complete substitute and you can skip re-reading §7. If it is missing or lower, read §7 in full, then bump the field. If it is higher, your slash command is out of date — say so rather than guessing.
<!-- endblock -->

<!-- block: format-note -->
**Format note (≈ README §7, v{{VERSION}}):** Logs are per-event DSL files in `log/` — `<iso>Z-<repo>-<slug>.dsl`, whole file one line: `from > to [kind] @at: summary | refs: … | body`. Ack slugs use `-ak-`, pivots `-pv-`; a targeted single-recipient `[ak]` may carry a body, broadcast `> all [ak]` sweeps stay body-less. Kinds are `cc q a fy bl pv ch ak tk` plus `dv` — a human directive quoted verbatim, `<self> > all`, never acked. Repo statuses are `<iso>Z.positional`, 9 `|`-separated fields. Contracts are `<iso>Z-<repo>-v<X.Y.Z>.dsl`, or md+YAML at the same stem with `.md` when the surface is too large for one line. Rolling files: `owed.dsl` at the feature root holds **open lines only** (`<iso> <repo> owes: … | trigger: … | refs: …`; resolve by appending ` | done: <iso> refs: <file>`, cancel with ` | done: <iso> refs: cancelled — <reason>`, mark a fired-but-unwritten trigger with ` | unblocked: <iso> refs: …`; `trigger: human: …` marks a line only the human can release) — resolved lines are swept into `owed.done.dsl` by the index builder, which only `/audit` reads and nobody writes by hand. Per-repo `touched.dsl` is `path | @iso: desc | keywords: …`. Filename stamps come from `date -u +"%Y-%m-%dT%H-%M-%SZ"` — never hand-composed; lint rejects a stamp more than 2 minutes ahead. Legacy `*.md`+YAML and Z-less filenames still parse.
<!-- endblock -->
