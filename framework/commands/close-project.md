---
description: Close out a shared-context feature (mark done or paused)
argument-hint: <feature-slug> [done|paused] <one-line reason>
---

Close feature **$ARGUMENTS**.

`$ARGUMENTS` shape: `<slug> [done|paused] <reason>`. Default state is `done`.

**Format note (see README §7):** MISSION and closing digest are YAML+body — no DSL writes. But the pre-check spans both DSL (`log/*.dsl`) and legacy `log/*.md` when sweeping for unresolved items.

**Pre-check:** read the latest orchestrator snapshot (or `MISSION` + latest digest if no snapshot). Surface any unresolved "Open for the human" items or unmerged work to the user; ask whether to proceed before writing. Unmerged-work sweep should include open asks in `log/*.dsl` (kind `[q]` / `[bl]`) and legacy `log/*.md` (`kind: ask` / `kind: blocker`).

**Hard gate for `done`:**

- `features/<slug>/owed.dsl` has a line without a `done:` marker → **refuse `done`**. List the open lines and their owing repos. Options: the owing repo fulfils (or explicitly cancels — append `| done: <iso> refs: cancelled — <reason>`) each line first, or close as `paused` instead.
- Any contract file under `contracts/` with `status: proposed` → **refuse `done`**. A proposed surface is an unfinished negotiation; it gets accepted, superseded, or `.skipped.md`-tombstoned before the feature can be done.

`paused` is not gated — parking a feature with open obligations is legitimate; the ledger keeps them visible (dashboard pins open lines even for archived features).

**Four steps, in order: MISSION status → closing digest → closing snapshot → index.**

### 1. Flip `MISSION.md` status

Edit `features/<slug>/MISSION.md` frontmatter: `status: done` (shipped, archived) or `status: paused` (parked, can resume later).

Do **not** rewrite the body. MISSION captures what you agreed to do; that doesn't change retroactively. If goal shifted mid-project, that should have been a `/pivot`.

### 2. Closing digest

Write `features/<slug>/digest/<UTC-ISO-timestamp>Z-<your-repo>.md`:

```yaml
---
type: digest
kind: closing
author: <your-repo>
at: <ISO with colons>
summary: <one sentence, ≤ 30 words — what was closed and why>
refs: [<final PRs, decisions, contracts>]
---
```

Body must cover:

- **What shipped** — concrete, with refs.
- **What didn't** — and why; what a resumer would need to know.
- **Where the work lives now** — merged PRs, deploys, follow-up tickets.
- **Open threads** — anything tracked elsewhere from here.
- For `paused`: **what would unblock resuming.**

Timestamp via `date -u +"%Y-%m-%dT%H-%M-%SZ"` (filenames — trailing Z is canonical in v4); ISO with colons in frontmatter `at:`.

### 3. Closing snapshot

Nobody runs `/refresh` on an archived feature, so whatever checkpoint you leave is permanent — make it say "closed". Write **as `orchestrator`**, this file only: `features/<slug>/orchestrator/<UTC-ISO-timestamp>Z-orchestrator.md`.

- **Full, not a delta** (unlike `/handoff` and `/pivot`) — a reader months from now shouldn't walk a chain. Use `covers_since: <prev snapshot filename>`, no `delta_of:`.
- Frontmatter: `type: orchestrator-snapshot`, `author: orchestrator`, `at:` (ISO w/ colons), `status: <done|paused>`, `trigger: close`, `summary:` (≤ 30 words).
- Body: Headline (closed, why), what shipped, and for `paused` the unblock condition + any open `owed.dsl` lines leaving with it. Reference the closing digest, don't restate. ≤ 500 words.

### 4. Rebuild the index (always, last)

```bash
node framework/bin/build-index.mjs <slug>
```

Zero tokens. The feature moves to the dashboard's **Archived** section next time anyone runs `/dashboard`.

**Confirm:** what was closed, link the closing digest filename, and — for `paused` — restate the unblock condition.
