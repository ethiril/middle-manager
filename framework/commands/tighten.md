---
description: Review + refactor + test-verify the current branch's changes — never the whole repo
argument-hint: <feature-slug>
---

Tighten the current branch's changes for feature **$ARGUMENTS**. Critical review, language-aware refactor, test audit, mutation verification — strictly scoped to what this branch added or modified.

**Hard rules — these are not suggestions.**

- **Scope is the branch diff. Never the whole repo.** Compute once at start, never widen.
- **Refuse to start if the working tree is dirty.** Mutation step needs a clean revert.
- **Don't invent tests where coverage is already adequate.** Filling a gap is fine; padding a test file because "more is better" is not.
- **No backfill cleanup.** Don't refactor unchanged files you happen to notice. Stay in the diff.

### 1. Establish scope

```bash
git status --porcelain          # MUST be empty
git merge-base HEAD origin/main # or main, or the configured base branch
git diff --name-only <merge-base>...HEAD
git diff <merge-base>...HEAD -- <file>   # per-file when reviewing
```

If working tree is dirty: stop and tell the human. Don't `git stash` automatically — that's a destructive call only they should make.

If the diff is huge (> 50 changed files or > 5000 net LOC), surface that with `AskUserQuestion`: proceed full / scope to a subdirectory / abort. Default recommendation: scope down.

Record the merge-base SHA and the changed-file list in memory. Every subsequent phase reads from this set only.

### 2. Phase 1 — Critical review (changed lines only)

For each changed file, read the diff hunks and apply the rubric below. **Do not read the full file unless a hunk references something outside it.**

Flag:
- Dead code: unused params, unreferenced helpers, vars assigned and never read.
- Over-abstraction: a class/interface/helper introduced for one caller; a generic wrapper around one concrete use.
- Defensive code for impossible cases: validation of values the type system already guarantees; error-handling for branches that can't be reached from internal callers.
- Backwards-compat shims for code that hasn't shipped yet (renamed `_unused`, re-exports of removed types, `// removed` tombstones).
- Comments that restate the code, narrate an obvious line, or point outward instead of explaining (ticket/PR/issue IDs, `see decision X`, links to shared-context or other external artifacts).
- Premature config/feature-flag plumbing for behavior with no second caller.
- Three+ near-duplicate lines that *could* be a helper, but only if the duplication is real and the helper has a clean name.
- **Reuse over reinvention:** new code that reimplements something the repo already provides — a hand-rolled version of an existing shared util/helper/extension, a second mapper/parser/formatter/query/test-fixture when one exists. Search for the existing capability before accepting the new code; prefer calling it. Only on a *genuine semantic match*, not coincidental shape — don't couple two things that merely look alike today.

Present findings as a tight list. For each item: file:line, one-sentence rationale, proposed change. Then apply the fixes — but bundle them as one commit-worthy change per file, not 30 micro-edits.

**Comment doctrine.** Comments are the exception, not the default — engineers read code fine, so don't baby them. Keep a comment only when it explains a non-obvious *why* (a decision the code cannot show on its own). Each surviving comment must be **self-contained**: the reason lives in the comment itself, never behind a pointer to a ticket, PR, issue, or shared-context decision. State a rationale **once**, where the decision physically lives — don't echo it across files.

### 3. Phase 2 — Language-aware refactor

Per changed file's language:

| Language extension(s) in diff   | Action                                                                         |
|---------------------------------|--------------------------------------------------------------------------------|
| `.kt`, `.kts`                   | Invoke `/kotlin-refactor` (it already encodes our Kotlin rules)                |
| `.ts`, `.tsx`, `.js`, `.jsx`    | Apply the same principles inline: clean naming, no `as any`/`!`, extract a helper only when reuse already exists in the diff, modular tests |
| `.py`                           | Same principles: clean naming, no broad `except`, helpers only on real reuse  |
| `.swift`                        | Same principles: no force-unwrap (`!`), no `try!`, no `as!` outside test fixtures |
| `.tf`, `.tfvars`                | Infra-as-code degraded mode: `fmt` + `validate` (defer to CI if the local toolchain is version-gated) + review the plan-diff if one is available. Phases 3–4 are **n/a by design** — state that in the report; don't frame it as "skipped by request". |
| Other                           | State the language wasn't auto-handled; apply the principles by hand          |

For non-Kotlin: don't create a new "refactor skill" inline — just hold the diff to the same bar.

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

Hard invariant: never leave a mutated line in the tree. If a mutation+test sequence is interrupted, restore from git before continuing.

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
- Phase 1: <count> items flagged, <count> fixed.
- Phase 2: which languages were refactored, and via which mechanism (`/kotlin-refactor` vs inline).
- Phase 3: per-file coverage verdict (`sufficient` / `gap-filled` / `no-test-target`), plus any test-isolation flags.
- Phase 4: per-file mutation result (`✓ caught` / `✗ gap-found-and-filled`), and — on a repeat pass — the prior-ledger re-verification result.
- Phase 5: changelog entry + version bump (or `n/a` — no changelog convention).
- **Residual accepted gaps**: anything consciously left unclosed (e.g. "REFRESHED path is MockWebServer-only; accepted, contract-guarded"). Say it here and in the log entry — an accepted gap that lives only in your head needs archaeology later; one stated in the record is a decision.
- Final test status: green / red (and what's red). If a local service was left running with pre-revert classes, say so.

No re-narration of every fix. The diff and the log entry are the record.

## Notes

- This command does not push, commit, or open a PR. Those are human-confirmed actions.
- If the human runs `/tighten` mid-feature (not at session end), that's fine — the command is read-only-on-shared-context except for the optional log entry in step 7.
