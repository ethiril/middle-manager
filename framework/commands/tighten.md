---
description: Review + refactor + test-verify the current branch's changes — never the whole repo
argument-hint: <feature-slug>
---

Tighten the current branch's changes for feature **$ARGUMENTS**. Critical review + reuse check, structural refactor, test audit, mutation verification — strictly scoped to what this branch added or modified.

**Hard rules — these are not suggestions.**

- **Scope is the branch diff. Never the whole repo.** Compute once at start, never widen by discovery. Exactly two carve-outs let the pass touch lines the branch didn't change: Phase 1's reuse consolidation (autonomous, within the fan-out cap) and a Phase 2 modularity split (only ever with the human's explicit go-ahead via the prompt). Nothing else licenses an edit outside the diff.
- **Refuse to start if the working tree is dirty.** Mutation step needs a clean revert.
- **Don't invent tests where coverage is already adequate.** Filling a gap is fine; padding a test file because "more is better" is not.
- **No backfill cleanup.** Don't refactor unchanged files you happen to notice. Stay in the diff, except for the two carve-outs above.

### 1. Establish scope

```bash
git status --porcelain          # MUST be empty
git merge-base HEAD origin/main # or main, or the configured base branch
git diff --name-only <merge-base>...HEAD
git diff <merge-base>...HEAD -- <file>   # per-file when reviewing
```

If working tree is dirty: stop and tell the human. Don't `git stash` automatically — that's a destructive call only they should make.

If the diff is huge (> 50 changed files or > 5000 net LOC), surface that with `AskUserQuestion`: proceed full / scope to a subdirectory / abort. Default recommendation: scope down.

Record the merge-base SHA and the changed-file list in memory. Every subsequent phase reads from this set only. It grows exactly two ways: a file the Phase 1 carve-out consolidates joins it, and files the pass itself creates (an extraction, an approved split) inherit membership. Either way, diff-owned lines keep their Phase 3–4 obligations wherever they land. Nothing else grows the set.

**Re-check the size guard once Phase 1 is done.** The thresholds above are measured before consolidation grows the set. If the grown set crosses > 50 files or > 5000 net LOC, raise the same `AskUserQuestion` before Phase 3 starts — the added files carry full test-audit and mutation duty, and that cost is the human's call.

### 2. Phase 1 — Critical review (changed lines only)

For each changed file, read the diff hunks and apply the rubric below. **Read the file in full whenever the diff adds a new symbol to it** — a function, class, mapper, parser, formatter, or query — because the reuse check and the modularity judgement both need the surrounding surface. Hunks-only is for pure edits of existing code, and even then read further when:

- A hunk references something outside it.
- A changed function's body extends past the hunk.
- The file is already past ~300 lines, which puts modularity (Phase 2) in question. You cannot judge modularity from hunks.

Flag:
- Dead code: unused params, unreferenced helpers, vars assigned and never read.
- Over-abstraction: a class/interface/helper introduced for one caller; a generic wrapper around one concrete use.
- Defensive code for impossible cases: validation of values the type system already guarantees; error-handling for branches that can't be reached from internal callers.
- Backwards-compat shims for code that hasn't shipped yet (renamed `_unused`, re-exports of removed types, `// removed` tombstones).
- Comments that restate the code, narrate an obvious line, run longer than one sentence (doc blocks excepted — see the doctrine below), or point outward instead of explaining (ticket/PR/issue IDs, `see decision X`, links to shared-context or other external artifacts).
- Premature config/feature-flag plumbing for behavior with no second caller.
- Three+ near-duplicate lines that *could* be a helper, but only if the duplication is real and the helper has a clean name. (This is line-level duplication *inside* the diff. Duplicated *capabilities* across the repo are the reuse check below, which is not optional.)

**Reuse check — mandatory.** Scope still governs what you *edit*; this is about what you *read*. "Does this already exist?" cannot be answered from the diff, so this check reads outside it — within the bound below, so that "mandatory" stays affordable enough to actually happen.

For every new function, class, mapper, parser, formatter, query, extension, or test fixture the diff introduces, search before accepting it — three ways (by name, by signature shape, and by a distinctive term from its body) over **the module the new code lands in plus the repo's shared/util surface**, not the whole repo. Widen past that only when one of the three searches lands a near-miss that looks like the real thing elsewhere. Then classify:

| What you find | Verdict |
|---|---|
| The capability already exists | **Call it.** Delete the new one. |
| Two-plus near-variants now exist, differing only in incidentals (a param, a default, an ordering, one extra field) | **Wrap them.** Extract the shared core, express each caller's difference as an argument. This is the case the rubric exists for — a third slightly-divergent variant is how a codebase rots, and it is *never* justified by "the existing ones are out of scope". Consolidating is in scope precisely because the diff is what created the third. |
| Similar shape, different meaning | **Leave both.** Note it in the report. Coincidental resemblance is not reuse — don't couple two things that merely look alike today. |

The bar is a *genuine semantic match*: would a change to the rule this code encodes have to be made in both places to stay correct? If yes, share it. If no, they're different things wearing the same shape.

Consolidating an unchanged file is the Phase 1 carve-out: keep the edit to the consolidation itself, don't tidy the rest of the file you opened, and let the pulled-in original join the scope set (§1). The extracted shared core may live in a brand-new file when no existing home reads well — creating a file is never the scope violation.

**Fan-out cap.** Consolidation rewrites *shipped* code, so it gets a ceiling the way splitting gets a prompt: if the wrap would edit **more than two files the branch didn't touch**, don't do it autonomously. Hold it, and raise the held candidates in one `AskUserQuestion` at the end of Phase 1 — per candidate, the duplication found, the files it would edit, and how much Phase 3–4 work that adds. Options: consolidate now / leave it and report. A decline is a report line, not a failure.

Present findings as a tight list. For each item: file:line, one-sentence rationale, proposed change. Then apply the fixes — but bundle them as one commit-worthy change per file, not 30 micro-edits.

**Comment doctrine.** Comments are the exception, not the default — engineers read code fine, so don't baby them. Keep a comment only when it explains a non-obvious *why*: a decision, constraint, or intent the code cannot show on its own. Every surviving comment obeys all three rules:

1. **One sentence**, directly above the code it explains. If it needs a second sentence, that second sentence is explaining *what* — cut it. (Soft-wrapping isn't the test; a sentence is.)
2. **Self-contained.** The reason lives in the comment itself — never behind a pointer to a ticket, PR, issue, or shared-context decision.
3. **Stated once**, where the decision physically lives. Don't echo a rationale across files.

The shape to match:

```kotlin
// Null here means the journey hasn't started, not that the calculation failed.
val calculatedState: ExtractedForecastState? = ...

// Derive `now` from referenceDateTime so the fixed-clock test fixture stays authoritative.
val now = referenceDateTime.toInstant(TimeZone.UTC)
```

If the *why* genuinely won't fit in a sentence, it isn't a comment — it's an ADR or a decision file, and the code keeps the one-line version with no pointer to it.

**No doc blocks on self-evident members.** KDoc/JSDoc/docstrings that restate a name and its parameter list are noise; delete them. A doc block survives only when it documents something the signature can't — a unit, a precondition, a thrown case that callers must handle — and it stays minimal: one line per such fact, no prose paragraphs.

Rewriting a comment counts as a fix, not a nitpick: a two-paragraph *why* becomes one sentence, and a *what* comment becomes a rename (see Phase 2 — renaming is the first move, not the fallback).

### 3. Phase 2 — Structural refactor

These rules govern **production code and tests alike, in every language.** Don't delegate to a language-specific sub-command and don't invent one inline — the principles below are the bar, and only the *banned constructs* table is language-specific.

**Structure.**

- **One job per function.** If a function does two things, split it. See *Extraction* for how.
- **Early returns over nesting.** Invert a guard rather than indenting past it. Four levels of indentation is a defect, not a style preference.
- **Files stay modular.** A source file past **~300 lines**, or holding more than one behaviour surface, wants splitting by concern — production files and test files equally. A test class covering several distinct behaviours splits into one class per behaviour surface, not one per source file.
- Modularity is the one rubric hunks can't show you. If the diff adds to a file already past ~300 lines, read the file and judge it.

**Splitting a file: whose lines must move decides how far you go.**

- **Only diff-owned lines need to move** — the branch's own additions are the separable concern (e.g. the diff bolted 120 lines of formatting helpers onto a service): extract them into a new file **autonomously**. That's placing new code well, not restructuring old code.
- **Untouched lines would have to move** — the file was a grab-bag before this branch, or clean separation drags pre-existing code along: **don't split unprompted.** Collect every such candidate across the diff and raise them in one `AskUserQuestion` at the end of Phase 2 — never one prompt per file, and no prompt at all when there are no candidates. Per candidate give: current size, the concerns you'd separate, roughly how many untouched lines would move. Options: split now / extract only the branch's additions / leave it. A decline is a report line ("wants splitting by X/Y — declined this pass"), not a failure.
- An approved split is a **move, not a rewrite**: bodies and signatures relocate verbatim (imports and visibility aside), the suite stays green afterward, and diff-owned lines keep their Phase 3–4 obligations wherever they land. Approval to split is not approval to also restructure what moved.

**Extraction — motive decides, not line count.** Ambivalence here is the main reason a tighten pass under-delivers, so the precedence is explicit and the first row wins:

| Motive | Verdict |
|---|---|
| The function has more than one responsibility | **Split it. Unconditional.** The extracted step needs no second caller to justify itself — it's justified by the parent becoming readable. Do not talk yourself out of this with the *leave-them-inline* row below. |
| The diff duplicates logic that already exists elsewhere | **Share it** — Phase 1's reuse check already decided this. |
| Several lines merely *look* similar | **Leave them inline**, unless there are already ≥2 real call sites *and* the shared thing has a clean name. Three similar lines inline beats a one-off wrapper. |
| A helper **the diff introduced** has one call site and adds no name worth having | **Inline it.** A pre-existing helper stays put — it's outside the diff — unless the diff removed its last other caller, which makes it dead code (Phase 1). |

Before inlining or deleting any helper, verify no other caller references it — including outside the diff. Typed languages surface a miss at compile time; in dynamic ones, grep before you cut.

**Placement is a separate call from existence.** Once something deserves to exist:

- Does it express a concept meaningful *outside* this class? → hoist it top-level or shared, named for the concept.
- Is it one step of this class's own single job? → **private is correct.** Leave it private.

A private helper is wrong when it's a public concept in hiding — not merely because it's private. (Splitting by responsibility *produces* private steps; a blanket "private helpers should be rare" would make the first extraction rule unenforceable.)

**Naming.** Verbose and descriptive: `userContext` not `ctx`, `remainingBalance` not `rem`, `voucherCampaignsByCode` not `map`. If you need a comment to say *what* the code does, rename instead — that's the first move, not the fallback. Verify every rename's call sites, including files outside the diff; if a rename would force edits out of scope, don't do it — report it.

**Failure handling.** Fail gracefully, return typed results, let the type system carry nullability rather than papering over it. Banned outright in changed code:

| Language | Banned | Use instead |
|---|---|---|
| `.kt`, `.kts` | `!!` | `?.`, `?:`, `let`/`also`/`takeIf`, or a type that's honestly non-null |
| `.ts`, `.tsx`, `.js`, `.jsx` | `as any`, non-null `!` | narrowing, `unknown` + a guard, honest types |
| `.swift` | `!` force-unwrap, `try!`, `as!` | `guard let`, `if let`, `try?` (`!` tolerated only in test fixtures) |
| `.py` | bare/broad `except` | the specific exception, or a typed result |

**Control-flow shape.** (Idioms shown in Kotlin — apply each language's equivalent.)

- Functional aggregation over imperative tallies. "Produce items, process each, count outcomes" is `map`/`fold`/`groupingBy { … }.eachCount()` — not `while (true) { … ?: break }` wrapped around `var passed = 0; var failed = 0`.
- A `Boolean` return whose `true`/`false` needs a comment to explain wants a sealed type or enum — the type carries the meaning and survives a third outcome being added. Reserve `Boolean` for genuine predicates (`isActive`, `hasPartner`).
- Elvis + `takeIf` over `when { flag -> a; else -> b }`. One `setOf`/`listOf` + `any` over a `when` whose branches all map to the same result.

**Order of work.** Structure → file modularity (autonomous moves now; prompted splits batch into the end-of-phase question) → extraction/placement → naming → failure handling → control flow. Renaming after restructuring is cheaper than before.

**After edits:** run the repo's formatter and linter (e.g. `./gradlew ktlintFormat ktlintCheck`) plus the tests covering the touched code. Never leave a refactor that breaks the build.

**Config-and-infra languages** (`.tf`, `.tfvars`, and similar): degraded mode — `fmt` + `validate` (defer to CI if the local toolchain is version-gated), review the plan-diff if one is available. Phases 3–4 are **n/a by design** — state that in the report; don't frame it as "skipped by request".

**Any other language** not named above: apply the principles by hand and say in the report that the language wasn't auto-handled.

### 4. Phase 3 — Test audit (changed files only)

For each changed source file, locate its tests:

| Language       | Test discovery                                                          |
|----------------|-------------------------------------------------------------------------|
| Kotlin         | `src/test/**` mirror path, or `*Test.kt` siblings                       |
| TS/JS          | `*.test.{ts,tsx,js,jsx}` siblings or `__tests__/` peer dir              |
| Python         | `tests/` mirror path or `test_<name>.py` sibling                        |
| Swift          | `*Tests.swift` in the package's test target                              |

For each (source, tests) pair, classify coverage of the **diff lines only** (not the whole file):

- **Sufficient** → state explicitly: `<file>: coverage sufficient, no new tests`. Move on.
- **Gap** → write the minimum tests that exercise the new behavior. One test per branch, not three. Names describe the behavior, not the implementation.
- **No tests exist at all for new behavior** → write the smallest meaningful set.

**Expand before adding.** If tests already cover the functionality the diff changed, update and extend them rather than adding parallel cases beside them. Net coverage rises; the test count doesn't balloon with overlaps. One self-contained test covering several related assertions beats three that each re-set-up the same world.

**Tests obey Phase 2 in full** — same structure, naming, banned constructs, and file-modularity rules. The test *name* says what is asserted and the *body* says how, so a comment is justified only to name a non-obvious constraint the test locks in (a past incident, a subtle race, a domain invariant) — and then it's one line like any other.

If a changed file has no corresponding test target (e.g., a config file, a pure type def), say so and skip.

**Test isolation.** Flag shared-fixture wipes that aren't scoped to the test's own data — `deleteAll()`, table truncation, global resets in `@BeforeEach`/setup — whenever the suite shares a database/container/singleton. They couple tests to execution order and break under parallel execution: a concurrent test's setup wipes another's rows mid-run. Prefer scoping each test to its own data via unique keys (e.g. random UUIDs) so leftover rows can't affect it. Keep a global wipe *only* when a test genuinely needs a clean baseline (e.g. asserting aggregate counts or a bare `findAll`) — and when it stays, note that it forces the suite to run serially. This is a review flag even when it isn't in the diff's own lines but the changed test adopts the pattern.

### 5. Phase 4 — Mutation verification (changed lines only)

One mutation per changed source file. Skip files with no executable changes (formatting, imports-only, comments-only, type-aliases-only).

**Pick the line.** From the diff hunks for that file, choose one changed line whose behavior matters — a conditional, a return, an operator, a constant, a guard. Skip whitespace, imports, comments, log strings.

**Pick the mutation.** Frame it adversarially: *which mutation would this test suite NOT catch?* — then apply that one. Candidate shapes:
- Negate a condition (`if (x)` → `if (!x)`)
- Swap an operator (`<` → `<=`, `&&` → `||`)
- Replace a return with a null/default/empty
- Flip a constant (`true` → `false`, `1` → `0`, `"foo"` → `""`)

**Predicates and queries get TWO mutations, not one** — a negation and a degeneracy (make the filter return *everything*, or return *nothing*). A negation can be "caught" for the wrong reason: a `IN → NOT IN` mutation dies when every seeded row is also requested, while the real leak — `IN … OR NOT IN …`, i.e. return-all — survives silently. Any changed line that filters, selects, matches, or authorizes (SQL/JPQL `WHERE`/`IN`, collection `filter`/`takeIf`, security matchers) gets both shapes before it counts as verified.

**Verify per file, one at a time:**

```bash
# Apply mutation (Edit tool, one line)
# Run only the tests that exercise this file
<test runner> <test-target-for-this-file>
# Required: at least one test FAILS
# Revert mutation (Edit tool, one line back)
# Rerun: all green
```

If no test fails: that's a real gap. Add the minimum test that catches the mutation, then re-run with the mutation reapplied to confirm the new test fails, then revert again.

Hard invariant: never leave a mutated line in the tree.

**Write the mutation down before you apply it** — file, line number, and the exact before → after text — to a scratch file, not working memory alone. An interruption that costs you the record is precisely when you need it, and "interrupted" includes a compaction, a crash, or a `/clear`, not just a failed command.

If a sequence is interrupted, re-apply the one-line revert from that record. **Never `git checkout`/`git restore` the file wholesale:** the tree also carries this pass's own uncommitted fixes, and a wholesale restore destroys them. If the record is gone, read `git diff -- <file>` — it shows this pass's fixes and the mutation side by side — identify the mutated line, and revert only that line by hand. Never commit or stash to make a restore safe; that's a human-only call.

**The invariant covers running processes, not just the tree.** If a locally running service (a dev server, a Docker'd sibling repo, a JVM another repo's E2E calls) serves any file you mutated, restart it after the revert — a process started mid-mutation keeps serving the mutated class after the tree is clean, and the resulting phantom failure lands on someone else's desk. If you can't restart it, flag it prominently in the report and the log entry.

### 6. Phase 5 — Changelog + version

Only if the repo already has the convention: a `CHANGELOG`/`CHANGES` file, and/or a `version` field in its build manifest. Skip silently if neither exists — never introduce one.

- Add **one entry stating the purpose** of the change — one or two lines, matching the file's existing format and section headings (`Added` / `Changed` / …). Say what was added or changed and why it exists; **no implementation detail, no essay.**
- Bump the version by the repo's **observed** convention — check recent history first; some repos patch-bump even for features, so don't impose strict semver. Keep any separate API/contract version distinct from the module version.
- Same rules as comments: the entry stands alone, no outward pointers.

### 7. Optional log entry

If you tightened anything substantive (not just "ran the audit, all clean"), write one `[ch]` log entry to `features/$ARGUMENTS/log/<UTC-ISO-timestamp>Z-<your-repo>-ch-tightened.dsl` (repeat passes: `…-ch-tightened-v2.dsl`, `-v3`, …). One short body: what categories of change you applied (e.g. "removed two unused params, filled a coverage gap in TokenRotator, verified mutation kills").

**Body stays inside the 200-word log budget.** A tighten pass generates far more detail than a peer needs, and the log is the wrong home for it: every other repo pays to read it on resume. Keep the entry to what changes a *reader's* behaviour — the behavioural fixes, anything that moves a shared contract or a shared assumption, and residual gaps someone else might trip on. Everything else (per-file rationale, declined refactors, coverage notes) goes in your session digest, which has a 800-word budget and is read by the next agent in *your* repo. If the pass genuinely needs a long cross-repo write-up, it is an ADR or a digest with a one-line `[ch]` pointing at it — not a 500-word log entry.

**Mutation ledger.** End the body with a `mutations:` section listing every mutation applied, machine-readably: `mutations: <file>@<what-was-mutated>→<mutation>=killed-by:<test>; …` (e.g. `mutations: SubscriptionsRepository@IN-filter→return-all=killed-by:BatchTest.excludesUnrequested; SecurityConfig@permitAll→authenticated=killed-by:SecurityTest.jwtlessPost`). This is what makes repeat passes and cross-repo audits mechanical instead of archaeological, and it is exempt from the word budget — it is data, not prose. Skip the log entry entirely if nothing changed.

### 8. Repeat passes

A `/tighten` on a branch that already has tighten `[ch]` entries is a **repeat pass**, not a fresh one:

- Same merge-base, same scope rules. Phases 1–3 are quick when there's nothing left to flag.
- **Re-run the prior passes' mutation ledgers first** — every mutation listed in earlier `…-ch-tightened*.dsl` entries for this branch must still be killed (refactors move lines; a killing test can rot). Only then extend with new mutations for newly changed lines.
- Log filename takes the next `-vN` suffix; the body says what the re-verification found ("prior 8/8 still killed") before the new work.

### 9. Confirm

A short report — one short paragraph or a compact list, not a wall of text:

- Merge-base + N files in scope.
- Phase 1: <count> items flagged, <count> fixed. Reuse check: what you consolidated, any similar-but-different pairs you deliberately left alone, and the fan-out prompt outcome if one was raised (per candidate: consolidated / left).
- Phase 2: which files were restructured and which rule each change served (structure / modularity / extraction / naming / failure-handling / control-flow). Modularity prompt outcome if one was raised (per file: split / new-code-only / declined→follow-up). Plus rule violations you spotted **outside** the diff and deliberately did not fix (`file:line` + rule) — the ones you happened to see while reading for the checks above; don't go looking, that's widening by discovery.
- Phase 3: per-file coverage verdict (`sufficient` / `gap-filled` / `no-test-target`), plus any test-isolation flags.
- Phase 4: per-file mutation result (`✓ caught` / `✗ gap-found-and-filled`), and — on a repeat pass — the prior-ledger re-verification result.
- Phase 5: changelog entry + version bump (or `n/a` — no changelog convention).
- **Residual accepted gaps**: anything consciously left unclosed (e.g. "REFRESHED path is MockWebServer-only; accepted, contract-guarded"). Say it here and in the log entry — an accepted gap that lives only in your head needs archaeology later; one stated in the record is a decision.
- Final test status: green / red (and what's red). If a local service was left running with pre-revert classes, say so.

No re-narration of every fix. The diff and the log entry are the record.

## Notes

- This command does not push, commit, or open a PR. Those are human-confirmed actions.
- If the human runs `/tighten` mid-feature (not at session end), that's fine — the command is read-only-on-shared-context except for the optional log entry in step 7.
