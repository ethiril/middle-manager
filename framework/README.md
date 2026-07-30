# shared-context — agent protocol

> You are an agent. This is the file you act on. Top-level `README.md` is human onboarding — ignore it.

Multi-repo coordination via timestamped, append-only files under `features/<slug>/`. Latest orchestrator snapshot is your session-start checkpoint; logs/contracts/decisions are the source of truth.

---

## 1. Identify yourself

Your identity is the kebab-case `<repo>` value in every filename and `from:` / `author:` field. Resolve it in order, first hit wins:

1. **`shared_context_identity`** in the CWD's `.claude/settings.local.json` — per checkout, so a repo hosting several identities resolves without guessing.
2. **`--as <identity>`** passed on the slash command.
3. **The [`AGENTS.md`](../AGENTS.md) row whose CWD matches yours** — the only step a single-identity repo needs.

The resolved identity must be listed in `AGENTS.md`; lint refuses a `from:` that isn't. If it's missing, stop and ask the human to add the row. Don't invent an identity, and don't fall back to a path match when step 1 or 2 named one the roster doesn't carry.

**One CWD may host several identities**, separated by **work mode** rather than directory:

- shared-context repo root — `orchestrator` for synthesis passes (read [`orchestrator/brief.md`](./orchestrator/brief.md) instead of continuing here), `framework` for framework-maintenance work.
- a repo whose collaborating units are modules — one identity per module. Each owns its `repos/<self>/` and `cursors/<self>/` and coordinates through `log/` exactly as separate repos do.

**One identity per working tree; one agent per working tree.** Distinct identities don't stop two agents in one checkout racing on the branch and the files. Give each concurrently active identity a worktree (`git worktree add ../<repo>-<identity> <branch>`) carrying its own `shared_context_identity`. A fresh worktree has no `.claude/` when the repo gitignores it — wire it before writing: `framework/bin/wire-repo.sh <worktree-path> <identity>`.

---

## 2. Global read rules

Each slash command (§4) owns its own protocol. The rules below apply to every command.

- **Sort by filename, not mtime.** Filenames are UTC ISO timestamps; mtime is clock-skew-prone.
- **Default skip** `status: superseded`, files with a `*.superseded.md` sibling, and `*.skipped.md`. Only `/audit` reads them.
- **DSL entries retired by a later `[pv]`'s `supersedes:` are out of scope** in every mode except `/audit`.
- **`overview/` is deprecated.** Agents never write to it. MISSION.md + `## Amendments` is the single source of feature identity.
- **Latest orchestrator snapshot is your checkpoint.** Treat everything older than its `at:` as absorbed. Fall back to newest `digest/` if no snapshot exists.
- **`globals/<project>/` is load-on-demand.** When MISSION declares `project: <id>`: read `globals/<id>/PROJECT.md` and `globals/<id>/_index.md` once per session (cheap — index is a slug+keywords+summary table). Only pull a specific entry file when your current task hits matching keywords. **Never bulk-load** the architecture/conventions/glossary folders.
- **Source files go through the feature file index first** (see §7 for the format). Before opening a source file — your own, or another repo's that an inbox item references — grep `features/<feature>/repos/<repo>/touched.dsl` (if present). A hit's description often answers the question without opening the file. After reading or changing a source file **in your own repo** during feature work, write/refresh its `touched.dsl` line — skip lockfiles, generated/built output, binaries, vendored deps, files < 20 LOC. **Never write another repo's index.** (The v3 project-level `globals/<id>/repos/<repo>/files.dsl` is retired: existing files are read-only legacy — grep them if present, never write.)

---

## 3. Folder map + write rules

```
features/<slug>/
├── MISSION.md          static; human-authored at bootstrap, append-only `## Amendments` for scope changes
│                       Optional `project: <id>` frontmatter declares the feature's umbrella project
├── _index.md           generated; do not write
├── orchestrator/       orchestrator-only; you never write here
├── repos/<repo>/       per-repo status (`<iso>Z.positional`) + file-touch index (`touched.dsl`, rolling); only the owning repo writes its own folder
├── contracts/<api>/    versioned API surfaces; written by the API's owning repo
├── decisions/          ADRs (any repo)
├── digest/             deep checkpoints (any repo; session-end or every ~10 log entries)
├── log/                cross-repo messages (every repo)
├── owed.dsl            obligation ledger (rolling; any repo appends/resolves its own lines)
├── tickets/<slug>.md   single-source-of-truth long-form work specs (edit-in-place)
└── cursors/<repo>/     your bookmark; `current.md` rolls in place, owner-only

globals/<project-id>/   sibling of features/; shared context that spans multiple features
├── PROJECT.md          static; human-authored; mission, owners, north star
├── _index.md           generated; the agent's cheap entry point — list of slugs + keywords + summaries
├── architecture/       global architecture entries (any repo writes via /global-add)
├── conventions/        cross-repo conventions
└── glossary/           domain terms
```

(`globals/<project>/repos/` may exist from v3 — its `files.dsl` indexes are read-only legacy; see §7.)

| Folder              | Who writes                                | When                                                            |
|---------------------|-------------------------------------------|-----------------------------------------------------------------|
| `repos/<self>/`     | Only the owning repo                      | When your repo's status changes                                 |
| `repos/<other>/`    | **Never.** Use `log/` with `to:` instead. | —                                                               |
| `contracts/<api>/`  | The repo that owns the API surface        | On every API change (new version)                               |
| `decisions/`        | Anyone                                    | When a non-obvious choice is made                               |
| `digest/`           | Anyone                                    | Session end, or every ~10 log entries                           |
| `log/`              | Everyone                                  | On every meaningful change or ask                               |
| `tickets/`          | The repo owning the work                  | Cross-repo work that needs a long-form spec; edited in place    |
| `owed.dsl`          | Any repo — **own lines only**             | The moment a write is promised for later ("will [fy] after deploy", "bump to vX pending"); resolve your line when fulfilled |
| `cursors/<self>/`   | Only the owning repo                      | At session end (rolling `current.md`)                           |
| `orchestrator/`     | The `orchestrator` identity only          | `/refresh <slug>` (default) or the opt-in digest hook           |
| `features/<slug>/repos/<self>/touched.dsl` | Only the owning repo       | On every source-file read/change in your repo during this feature (rolling) |

---

## 4. Slash commands

Each command file owns its protocol. This table is just the index.

| Command                                | When                                                                  |
|----------------------------------------|-----------------------------------------------------------------------|
| `/bootstrap <slug>`                    | Starting a new feature                                                |
| `/join <slug>`                         | First time a new repo participates in a feature                       |
| `/resume <slug>`                       | Default mid-feature command (after `/clear`, between sessions, clear inbox) |
| `/catch-up <slug>`                     | Cold start after a long break                                         |
| `/audit <slug>`                        | Verify history; something looks wrong                                 |
| `/handoff <slug>`                      | Before `/clear`                                                       |
| `/pivot <slug> <reason>`               | Direction changing                                                    |
| `/refresh <slug>`                      | Update the human dashboard now                                        |
| `/tighten <slug>`                      | Review + refactor + test-verify the current branch's changes          |
| `/diagnose <slug>`                     | Analyze diagnostics-mode traces — agent pathing, index hit-rate, deviations |
| `/global-add <project> <category> <slug>` | Add or update one entry under `globals/<project>/`                |
| `/close-project <slug> [done\|paused]` | Wrapping up                                                           |

---

## 5. What to write where (during work)

| What happened                                | Write where                                                                                        |
|----------------------------------------------|----------------------------------------------------------------------------------------------------|
| Code change others should know about         | `log/<iso>-<self>-<slug>.dsl` (`[kind]` = `ch` or `fy`)                                            |
| Designing a **brand-new** API (no version yet) | Shape-proposal `[q]` to every consumer first; build v1.0.0 only after a shape `[a]`/`[ak]` (see CONVENTIONS → shape gate) |
| Changed/added an API surface                 | `contracts/<api>/<iso>-<repo>-v<version>.dsl` + `log/` `[cc]`                                      |
| Published a **breaking** contract version    | `[cc]` as above **+** sweep `decisions/` for entries whose mechanism it retires — annotate or supersede each; if it retires a *built* design, ship `/pivot` with it |
| Non-obvious design choice                    | `decisions/<iso>-<title>.md` + `log/` `[ch]` or `[fy]` referencing it                              |
| Need something from another repo (blocking)  | `log/` `[q]`, `from > <repo>`                                                                       |
| Open-ended discussion, not blocking          | `log/` `[q]`, non-blocking by tone                                                                  |
| Answering an inbound ask/question            | `log/` `[a]`, `refs: <inbound-filename>`                                                            |
| Scoped cross-repo work needing a spec        | `tickets/<kebab-slug>.md` + `log/` `[tk]`, `refs: tickets/<slug>.md`                                |
| Updating an existing ticket                  | Edit `tickets/<slug>.md` in place + `log/` `[tk]`                                                   |
| Contract version discussed and declined      | `contracts/<api>/<iso>-<repo>-v<version>.skipped.md` + log entry explaining why                    |
| Direction is changing                        | `/pivot <slug> <reason>` — writes `[pv]` with `supersedes:`                                        |
| Your repo's status changed                   | `repos/<self>/<iso>.positional`                                                                     |
| Read/changed a source file in your repo      | `features/<slug>/repos/<self>/touched.dsl` line (rolling; refresh in place)                        |
| Promised a future write (gated on deploy/human/event) | `owed.dsl` line — at promise time, not from memory later                                  |
| Fulfilled a promised write                   | append ` \| done: <iso> refs: <file>` to your `owed.dsl` line                                       |
| Want a checkpoint                            | `digest/<iso>-<repo>.md`                                                                            |
| Want the dashboard re-synthesised            | `/refresh <slug>`                                                                                   |

**Single-concern rule:** one change → one file. Don't bundle.

---

## 6. File naming

YAML-frontmatter artefacts: `YYYY-MM-DDTHH-MM-SSZ-<repo>[-<slug>].md` — UTC (`date -u +"%Y-%m-%dT%H-%M-%SZ"`). **The trailing `Z` is part of the canonical name** (v4; lint-enforced on new writes). Legacy Z-less names still parse; chronological filename sort is unaffected except same-second ties. Decisions drop the `<repo>` prefix: `<iso>Z-<title>.md`. Tickets are kebab-slug only (no timestamp; edit-in-place). Cursor is `cursors/<repo>/current.md` (overwrite each session).

Compact artefacts (§7): `log/<iso>Z-<repo>-<slug>.dsl`, `repos/<repo>/<iso>Z.positional`, `contracts/<api>/<iso>Z-<repo>-v<X.Y.Z>.dsl`. Rolling (§7): `features/<slug>/owed.dsl`, `features/<slug>/repos/<repo>/touched.dsl` — fixed names, edited in place.

**Kind-coded log slugs use the kind code** (v4): an ack file is `<iso>Z-<repo>-ak-<slug>.dsl` (never `-ack-`), a pivot `<iso>Z-<repo>-pv-<slug>.dsl` (never `-pivot-`). The filename token must match the inline `[kind]` tag.

Tombstones: `<original-stem>.superseded.md` (retires a sibling); `<iso>-<repo>-v<version>.skipped.md` (contract version discussed and not published, standalone).

---

## 7. Artefact formats

**`FRAMEWORK_VERSION = 5`** — bumped when grammars change. Agents whose `.claude/settings.local.json` carries `"shared_context_framework_version": 5` can skip re-reading this section. `/bootstrap` and `/join` write the field.

**Bump triggers:** changing an existing format's grammar; introducing a new compact format flavour; renaming a kind code. **Non-bumps:** adding optional YAML fields with defaults; adding a new kind code that doesn't replace an existing one. Bumps require a `vN → vN+1: <what changed>` migration note.

**`v4 → v5`:**
- **Targeted `[ak]` may carry a body** — an ack to a **single repo** may include a substantive body ("received, and here's what I did with it"). Broadcast sweeps (`<self> > all [ak]`) stay batched and body-less. v4 forbade bodies on every ack; practice wrote them anyway, usefully — the spec now matches the useful practice. Lint enforces the split.
- **owed.dsl `unblocked:` annotation** — optional labelled section marking a line's trigger as fired while the write itself is still owed: `| unblocked: <iso> [<note>] refs: <file>`. The line stays **open** (it resolves only via `done:`); the index badges it actionable-now.
- **Cancel-resolution promoted into the ledger grammar** — `| done: <iso> refs: cancelled — <reason>` retires a line whose trigger died (declined [tk], direction change). Previously documented only in `/close-project`.

**`v3 → v4`:**
- **Batched acks** — `[ak]` is one file per session (`<self> > all [ak] @<iso>: absorbed <N> fyis | refs: <f1>,<f2>,...`), not one per fyi. See the log section below.
- **Canonical filename slugs** — kind-coded slugs use the kind code: `-ak-`, `-pv-` (never `-ack-`, `-pivot-`). Filename timestamps carry the `Z` suffix: `<YYYY-MM-DDTHH-MM-SS>Z-<repo>-<slug>`. Lint-enforced on new writes; legacy names still parse.
- **New format: obligation ledger** — rolling `features/<slug>/owed.dsl`; see its section below.
- **Two-tier file index retired** — `globals/<project>/repos/<repo>/files.dsl` is no longer written; the feature-scoped `touched.dsl` (now standalone, with descriptions + keywords) is the only file index. Existing `files.dsl` files are read-only legacy.
- Non-breaking additions: snapshot status `blocked-on-human`; `human:` prefix on positional `blocked_on`; digest tombstoning on supersession (handoff); pivot is single-body (`[pv]` authoritative, no parallel digest).

**`v2 → v3`:** added the two-tier file index (project `files.dsl` + feature `touched.dsl`). Retired again in v4 — see above.

`summary:` is **required** on every agent-targeted file. One sentence, ≤ 30 words. Feeds `_index.md`.

Three artefacts use compact line-based formats: `log/`, `repos/`, `contracts/`. The rest use YAML frontmatter + optional body. Legacy md+YAML for any artefact still parses on read; only **new writes** use the compact shapes.

### log entries — DSL, one file per event

Path: `features/<slug>/log/<iso>-<repo>-<slug>.dsl`. Whole file is a single line. Per-file naming = concurrent writers never collide.

```
from > to [kind] @at: summary | refs: r1,r2 | body...
```

- `from` — repo identifier. `to` — repo OR `all` OR comma-separated list.
- `kind` — `cc` contract-change, `q` question/ask, `a` answer, `fy` fyi, `bl` blocker, `pv` pivot, `ch` change, `ak` ack, `tk` ticket-update.
- `@at` — ISO with colons (UTC). Legacy: leading `[at]` prefix; parser accepts both.
- `summary` — ≤ 30 words. `refs:` — optional comma-separated paths. `body` — prose; pipe-escape (`\|`) embedded `|`.
- `kind: pv` includes `supersedes: all-prior` (or comma-separated filenames/`@at`s) as a labelled section before `body`. The `[pv]` body is the **single authoritative account** of a pivot — later digests/snapshots/amendments reference its filename, max one recap line.
- `kind: ak` has two shapes (v5): **broadcast sweep** — one file per session, `<self> > all [ak] @<iso>: absorbed <N> fyis | refs: <f1>,<f2>,...`, refs list every absorbed `[fy]`, **no body**, never one file per fyi; **targeted ack** — `<self> > <one-repo> [ak]` may carry a body when the acknowledgment says something ("received; here's what I did / what still stands"). If the body answers a `[q]`, it's an `[a]`, not an `[ak]`.
- `q`-ask is **blocking** (asker can't proceed without `a`). `q`-question is non-blocking ("while you're here").

Example `2026-05-15T14-23-00Z-api-welcome-email-cc.dsl`:

```
api > worker [cc] @2026-05-15T14:23:00Z: POST /signup enqueues welcome-email-job v1.0.0 | refs: contracts/auth-api/2026-05-15T14-23-00Z-backend-v0.3.0.dsl | Fire-and-forget; no retry. @worker confirm dequeue.
```

Append-only at folder level; never edit. Pivots retire via `supersedes:`.

### obligation ledger — DSL, rolling, feature-level

Path: `features/<slug>/owed.dsl`. One line per promised-but-not-yet-fulfilled write. **Rolling, edit-in-place**: any repo appends lines for itself and resolves *its own* lines by appending a `done:` section — never touch another repo's line.

```
<iso> <repo> owes: <what> | trigger: <event-or-date> | refs: r1,r2
```

Resolved lines get ` | done: <iso> refs: <fulfilling-file>` appended in place:

```
2026-05-15T14:23:00Z api owes: [fy] to worker once staging deploy lands | trigger: staging deploy | refs: log/2026-05-15T14-20-00Z-api-ch-enqueue.dsl | done: 2026-05-16T09:12:00Z refs: log/2026-05-16T09-12-00Z-api-fy-deployed.dsl
```

- `<iso>` — when the promise was made (ISO with colons, UTC).
- `<what>` — the owed write, ≤ 20 words. Name the artefact kind (`[fy]`, contract bump, `[ch]`) and the audience.
- `trigger:` — the event or date that makes the write due ("prod deploy", "flutter merge", "2026-06-01").
- `refs:` — where the promise was made (log/digest file).
- `unblocked:` *(optional, v5)* — `| unblocked: <iso> [<note>] refs: <file>` — the trigger has fired but the write hasn't happened yet. Line stays open; the index badges it actionable-now.
- **Cancelling** *(v5)* — a line whose trigger died (declined `[tk]`, direction change) resolves with `| done: <iso> refs: cancelled — <reason>`. Owner-only, like any resolution.
- Allowed labelled sections are exactly `trigger:`, `refs:`, `unblocked:`, `done:` — lint rejects others.
- Pipe-escape (`\|`) embedded `|`.

**Write at promise time, not from memory later.** Any phrasing like "will [fy] after…", "owed", "pending vX bump" in a log/digest you're writing means an `owed.dsl` line exists before your session ends (`/handoff` enforces this). Open lines are pinned on the dashboard's "Needs your attention" and in `_index.md`; `/close-project done` refuses while any line is open.

### contract versions — DSL, one file per version

Path: `features/<slug>/contracts/<api>/<iso>-<repo>-v<X.Y.Z>.dsl`.

```
name@version [status] @at by <author>: summary | consumers: r1,r2 | breaking: true|false | queue: name=<n> backend=<b> vt=<seconds>s | payload: f1(type;req|opt;notes); f2(...); ... | producer: <p> | consumer: <c> | coupling: <c>
```

`@at` optional (filename usually carries it). Sections after `summary` are optional and order-independent. `payload:` items are `field(type;req|opt;notes)` triplets, semicolon-separated.

```
welcome-email-job@1.0.0 [active] by api: v1 job schema | consumers: worker | breaking: false | queue: name=welcome-emails backend=Redis-bull vt=30s | payload: userId(string;req;UUIDv4); email(string;req;RFC5322); locale(string;req;BCP-47) | producer: API enqueues once per signup | consumer: Worker idempotent on retry | coupling: fire-and-forget
```

Supersession: `<api>/<original-stem>.superseded.md` sibling tombstone (YAML, see below).

### repo status — positional, one file per snapshot

Path: `features/<slug>/repos/<repo>/<iso>.positional`. Single line per file.

Schema (field separator `|`; multi-value `~`; embedded `|` → `\|`):

```
repo|at|summary|current_goal|done|next|blocked_on|contracts_in_play|open_questions
```

- `done`, `next`, `blocked_on` are `~`-separated string lists.
- `contracts_in_play`, `open_questions` are **inline JSON** (empty = `[]`; blank field is a parse error).
- **`blocked_on` auto-surfaces on the dashboard's "Needs your attention".** One short phrase per concrete blocker. No `/refresh` needed.
- **`human:` prefix on a `blocked_on` entry** (e.g. `human: deploy subs-gw to prod`) marks a blocker only the human can clear — a deploy, an approval, credentials. The dashboard pins these at the top and they never age out with feature activity. Use it whenever your next step is gated on human action; the matching snapshot status is `blocked-on-human` (see CONVENTIONS).

```
api|2026-05-15T14:23:00Z|v1 enqueue shipped; awaiting worker ack|Enqueue welcome-email on signup|POST /signup enqueues v1.0.0~ADR published~Tests green|Joint staging test once worker confirms||[{"name":"welcome-email-job","version":"1.0.0","role":"owner","consumer":"worker"}]|[{"to":"worker","ask":"confirm consumer wired"}]
```

### file-touch index — DSL, rolling, feature-level

Path: `features/<slug>/repos/<repo>/touched.dsl`. One line per source file of `<repo>` this feature has touched — self-contained description included (v4 promoted this standalone shape; it's what agents actually wrote in practice). **Rolling**, not append-only: each path appears at most once; when a file's role for the feature changes, edit its line in place. Owner-write-only; any agent reads.

```
<rel-path> | @<iso>: <description> | keywords: k1,k2,...
```

- `<rel-path>` — path relative to the **repo root** (not shared-context).
- `<description>` — ≤ 30 words. What the file is for and what this feature did to it (e.g. "added trial_state column").
- `keywords:` — comma- or space-separated concepts so `grep` finds files by idea, not just by name.
- Pipe-escape (`\|`) embedded `|`.

**Populate on every source-file read/change during feature work.** **Skip:** lockfiles, generated/built output, binaries, vendored deps, files < 20 LOC. **Lookup order when seeking code:** grep `touched.dsl` → read the file only if the description isn't enough → write/refresh the line.

```
src/billing/StripeWebhookHandler.kt | @2026-05-26T14:23:00Z: Receives Stripe webhooks; we added the subscription.expired branch for reverse-trial downgrade. | keywords: stripe, webhook, downgrade, trial
```

**v3 legacy:** the project-level `globals/<project>/repos/<repo>/files.dsl` (path→sha256→description) is retired — never write it; grep existing ones as read-only history if present. Hash-gating went with it: `touched.dsl` descriptions are refreshed when you touch the file, not hash-verified.

### YAML artefacts

Frontmatter shapes (body follows after `---`):

```yaml
# decision (ADR)
type: decision
title: Use JWT for stateless auth
author: <repo>
at: 2026-05-15T14:23:00Z
summary: One sentence — the rule and its scope.
status: proposed | accepted | superseded
affects: [auth-api]
```

```yaml
# digest
type: digest
author: <repo>
at: 2026-05-15T14:30:00Z
summary: One sentence — state at this checkpoint.
```

```yaml
# cursor — cursors/<repo>/current.md (rolling)
type: cursor
repo: <repo>
at: 2026-05-15T14:50:00Z
last_checkpoint_read: 2026-05-15T14-30-00Z-orchestrator.md
last_log_read: 2026-05-15T14-45-12Z-frontend.md
last_pivot_read: null
contracts_synced:
  auth-api: 2026-05-15T14-23-00Z-backend-v0.3.0.md
last_decision_read: 2026-05-15T14-23-00Z-use-jwt.md
# body: one short line — what next-session-you should remember in five words
# Optional `auto: true`: written by the SessionEnd safety net (hook-session-cursor.sh)
# when a session ended without /handoff — trace-derived bookmark only, no digest
# behind it. Treat as a valid cursor; expect no session synthesis to accompany it.
```

```yaml
# ticket — tickets/<kebab-slug>.md, edit-in-place
type: ticket
slug: flutter-voucher-migration
title: Flutter voucher migration — swap Firebase RC for /vouchers/validate
author: <repo-who-scoped-it>
assignee: <repo-who-executes>
at: 2026-05-15T14:23:00Z
last_updated: 2026-05-16T01:00:00Z
status: open | in-progress | done | cancelled
summary: One sentence — what the ticket asks for.
refs: [contracts/vouchers-api/2026-05-15T15-56-43Z-app-gateway-v1.0.1.md]
# body: spec as long as needed. Logs reference via refs: [tickets/<slug>.md]; don't paste body into logs.
```

```yaml
# tombstone — <original-stem>.superseded.md (body empty)
type: tombstone
variant: superseded
original: 2026-05-13T10-00-00Z-use-jwt.md
superseded_by: 2026-05-20T09-00-00Z-use-paseto.md
at: 2026-05-20T09:00:00Z
```

```yaml
# tombstone — <iso>-<repo>-v<version>.skipped.md under contracts/<api>/ (standalone)
type: tombstone
variant: skipped
contract: vouchers-api
version: 1.0.2
declined_by: log/2026-05-15T22-06-40Z-subscriptions-gateway-change-architecture.md
at: 2026-05-15T22:06:40Z
reason: One sentence — why this version was discussed and not written.
```

### Legacy contract md+YAML (still read; do not write new)

```yaml
type: contract
name: auth-api
version: 0.3.0
author: <repo>
at: 2026-05-15T14:23:00Z
summary: One sentence — what this version adds.
supersedes: 2026-05-13T10-00-00Z-backend-v0.2.0.md
consumers: [frontend, mobile]
breaking: false
status: active | superseded
```

---

## 8. Principles & anti-patterns

- **Append-only.** Never edit existing files outside the exceptions: `MISSION.md` amendments, `cursors/<self>/current.md` (rolling), `tickets/<slug>.md`, generated files. Retire via `.superseded.md` tombstones.
- **Read the snapshot, not the digest.** Latest `orchestrator/<file>.md` is your checkpoint. Digest is for deep audits.
- **`summary:` required** (≤ 30 words) on every agent-targeted file.
- **One change → one file.** Don't bundle.
- **Never write another repo's `repos/<them>/`.** Use `log/` with `to: [<them>]`.
- **Every contract change ships with `[cc]`. Every direction change ships with `/pivot`.** A direction change is anything that retires something already built or agreed — including a breaking contract version that deletes a built consumer design (see `/pivot` step 0).
- **New contracts get consumer shape sign-off before the owner builds.** One `[q]`/`[a]` round-trip beats a retired version — review the consumer's *usage pattern* (a cohort-iterating cron wants a batch shape, not a per-item GET).
- **A breaking `[cc]` ripples to `decisions/`.** Any decision whose wire mechanism the version retires gets a one-line mechanism note ("mechanism superseded by vX; principle unchanged") or a proper supersession — in the same session as the `[cc]`.
- **One ticket, one location.** Cross-repo specs in `tickets/<slug>.md`, `refs:`-pointed from logs.
- **Latest wins by filename sort.** UTC ISO timestamps; never sort by mtime.
- **Skip superseded by default.** Use `/audit` if you need full history.
- **Don't change a contract or direction without the matching kind line.**
- **Don't greedy-read the full log when an orchestrator snapshot exists.**
- **Don't skip the cursor write at session end.**
- **Don't paste long-form ticket content into a log entry.**

---

## 9. Where to go next

- [`CONVENTIONS.md`](./CONVENTIONS.md) — Mission Control rules (orchestrator snapshot format, word budgets, lint).
- [`orchestrator/brief.md`](./orchestrator/brief.md) — read this **if your identity is `orchestrator`**.
- [`examples/sample-feature/`](./examples/sample-feature/) — a complete worked feature.
- [`templates/MISSION.md`](./templates/MISSION.md) — what `/bootstrap` copies in.
- [`AGENTS.template.md`](./AGENTS.template.md) — roster template for a new team.
