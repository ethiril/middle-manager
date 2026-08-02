---
description: Bootstrap a new shared-context feature folder (4-phase workshop)
argument-hint: <feature-slug> [--light] [--as <identity>]
---

Bootstrap new feature **$ARGUMENTS** as a *workshop*: scaffold instantly, then walk the human through intake → scope-out → planning. Each phase commits to `MISSION.md` so a `/clear` mid-workshop doesn't lose progress.

**Arguments.** `$ARGUMENTS` is `<slug> [--light] [--as <identity>]`. The first token is the feature slug, so every `features/$ARGUMENTS/` path below means `features/<slug>/`. Flags may come in either order; `--as <identity>` overrides identity resolution for this session (README §1).

<!-- shared:format-note -->
**Format note (≈ README §7, v6):** Logs are per-event DSL files in `log/` — `<iso>Z-<repo>-<slug>.dsl`, whole file one line: `from > to [kind] @at: summary | refs: … | body`. Ack slugs use `-ak-`, pivots `-pv-`; a targeted single-recipient `[ak]` may carry a body, broadcast `> all [ak]` sweeps stay body-less. Kinds are `cc q a fy bl pv ch ak tk` plus `dv` — a human directive quoted verbatim, `<self> > all`, never acked. Repo statuses are `<iso>Z.positional`, 9 `|`-separated fields. Contracts are `<iso>Z-<repo>-v<X.Y.Z>.dsl`, or md+YAML at the same stem with `.md` when the surface is too large for one line. Rolling files: `owed.dsl` at the feature root holds **open lines only** (`<iso> <repo> owes: … | trigger: … | refs: …`; resolve by appending ` | done: <iso> refs: <file>`, cancel with ` | done: <iso> refs: cancelled — <reason>`, mark a fired-but-unwritten trigger with ` | unblocked: <iso> refs: …`; `trigger: human: …` marks a line only the human can release) — resolved lines are swept into `owed.done.dsl` by the index builder, which only `/audit` reads and nobody writes by hand. Per-repo `touched.dsl` is `path | @iso: desc | keywords: …`. Filename stamps come from `date -u +"%Y-%m-%dT%H-%M-%SZ"` — never hand-composed; lint rejects a stamp more than 2 minutes ahead. Legacy `*.md`+YAML and Z-less filenames still parse.
<!-- /shared:format-note -->

**Light mode** (`--light` flag, or auto-selected at wrap-up when `## Repos involved` lists exactly one **participating identity** — count identities, not repos, since several may share one): single-participant features skip the multi-repo ceremony — no positional, no orchestrator snapshot, no join announcement. The retro measured ~5:1 boilerplate-to-content for single-repo features under the full scaffold. A later `/join` upgrades a light feature to the full scaffold.

### Hard rules

- **Do not create `overview/`.** Deprecated.
- **Do not skip the orchestrator snapshot at the end of phase 4** (full mode only — light mode has none by design). Until it exists, `/catch-up` and `/resume` fall back to a degraded path.
- **Detect resume-mid-bootstrap.** If `features/$ARGUMENTS/MISSION.md` already exists, read it and jump to the first phase whose section is still empty/placeholder. Don't re-do completed phases.

---

## Phase 1 — Scaffold (instant, no questions)

Do this immediately on invocation. No `AskUserQuestion`, no prose-with-the-user. Just file ops.

### 1a. Resolve root + framework version marker (one-time per repo)

**Resolve `<SHARED_CONTEXT_ROOT>`** in this order, stopping at the first hit:

1. Top-level `shared_context_root` in `~/.claude/settings.json` (written by `framework/bin/setup-claude.sh` on `apply`/`force`). This is the normal path.
2. Fallback for fresh clones: your repo's `CLAUDE.md` *"Cross-repo coordination lives at …"* line.

**Permissions and hooks live globally.** The shared-context bundle (`Read`, `Write`, `Edit`, `Bash(node …/build-index.mjs*)`, `Bash(node …/render-dashboard.mjs)`, `Bash(date -u *)`) and the three hooks (lint, index-rebuild, session-cursor) are managed by `setup-claude.sh` in `~/.claude/settings.json` — do **not** add these to per-repo `.claude/settings.local.json`. If you find them missing on this machine (permission prompts during this session, or the `_index.md` "lint hook not registered" flag), tell the user to run `framework/bin/setup-claude.sh` and choose `apply`. Don't work around a missing lint hook by being careful — say it is missing, because nothing downstream will catch what it would have caught.

**Framework version marker** — this is per-repo state. Open `.claude/settings.local.json` in your CWD and set top-level field `"shared_context_framework_version": 6`. Tells future `/resume` and `/catch-up` sessions in this repo that you've absorbed README §7 at v6.

Idempotent: skip if the marker is already at the current value. If the file doesn't exist, create it with `{"shared_context_framework_version": 6}`.

### 1b. Scaffold folders + empty MISSION

```bash
mkdir -p features/$ARGUMENTS/{digest,log,cursors}
cp framework/templates/MISSION.md features/$ARGUMENTS/MISSION.md
```

**Lazy scaffolding (v4):** do **not** create `decisions/`, `tickets/`, or `contracts/` — `mkdir -p` them on first write. Empty dirs sat dead-weight on every real feature. `repos/` and `orchestrator/` are created by the wrap-up (full mode) — light mode never needs them.

`log/` starts empty. MISSION.md has the template placeholders (`<One paragraph...>`, `<bullet>`, etc.) — those mark sections as not-yet-filled.

### 1c. Confirm and hand off to phase 2

One sentence: "Scaffolded `features/$ARGUMENTS/`. Now let's workshop it." Then go to phase 2.

---

## Phase 2 — Intake (long-form, no suggestions)

**Critical:** ask ONE open question and let the human answer at length. Do NOT prompt with suggestions, examples of feature types, or multiple-choice options. The goal is to hear *their* framing first, unbiased.

### 2a. Ask

Output to the user, verbatim or close:

> Tell me what this feature is. Walk me through it — what it does, what it touches, why it matters now. Don't worry about structure or scope yet; just lay it out.

**Do NOT use `AskUserQuestion` here.** It forces options; we want prose. Just ask in chat and wait.

**Do NOT suggest** ("Is it an API change? A new UI?...") — that anchors the user on your framing.

### 2b. Wait for the long-form answer

The human will reply with prose. Read it carefully. Don't summarise back yet.

### 2c. Commit `## Goal` to MISSION.md

Once the human has given you a substantive answer (≥ 2-3 sentences, you understand the thrust):

- Distil their answer into a `## Goal` paragraph (one paragraph, their words wherever possible).
- Edit `features/$ARGUMENTS/MISSION.md` — replace the `<One paragraph...>` placeholder under `## Goal` with your distillation. Also fill the `created_at` and `created_by` frontmatter fields.
- Tell the user: "Captured the goal. Read it back to me — does this match what you said?" Show the paragraph inline.
- If they correct it, re-edit. Then go to 2d.

### 2d. Project association (optional)

Check whether this feature belongs to an existing umbrella project under `globals/`:

```bash
ls globals/ 2>/dev/null
```

- **Existing projects found:** ask via `AskUserQuestion` — "Should this feature declare a project?" Options: each existing project ID + "Standalone (no project)". If they pick one, add `project: <id>` to MISSION frontmatter (right after `feature: <slug>`).
- **No projects yet:** skip silently. Don't propose creating one — feature work shouldn't be derailed by project bootstrap.
- **One project + the goal clearly references it:** still ask, but make the matching project the recommended option.

This is a 30-second step. If it takes longer, the answer is probably "Standalone" — pick that and move on.

---

## Phase 3 — Scope-out (prodding questions based on phase 2)

Now you ask probing questions *grounded in what they said*. Goal: surface assumptions, edges, and the end-state.

### 3a. Generate the prodding question set

Based on the phase 2 intake, draft 3–6 questions that:

- **Probe what they explicitly considered** ("You mentioned X — is Y in scope too, or out?").
- **Probe what they may not have considered** ("Did you think about error/empty-state behaviour for X?", "What happens to existing data when this ships?").
- **Surface the end-state** ("When this is done, what does a user/operator see/do?", "How will you know it's working?").
- **Pin success criteria** ("What's the minimum that has to be true for you to call this shipped?").

Avoid leading questions. Avoid generic "is this MVP?" framings unless their answer warrants it.

### 3b. Ask them

For 1–4 questions: use a single `AskUserQuestion` call, one question per row, with sensible options derived from their phase 2 intake plus an "Other" escape.

For > 4 questions: ask in plain prose, numbered, and let them answer freeform. Then iterate as needed.

### 3c. Iterate

The first round of answers will reveal more. Ask follow-ups. Don't push to closure prematurely — the point of this phase is depth.

### 3d. Commit `## Scope` + `## Success criteria` to MISSION.md

When the picture is firm:

- Replace the `**In** / **Out**` bullet placeholders under `## Scope` with concrete in/out lines from the conversation.
- Replace the `## Success criteria` placeholders with measurable outcomes.
- Show the user the diff: "Here's what I'm committing — confirm or correct."
- On confirm, save. Go to phase 4.

---

## Phase 4 — Planning (architecture back-and-forth)

The conversational phase. Goal: flesh out *how* this gets built across repos, surface architectural choices, identify contracts that will need to exist.

### 4a. Open the discussion

Prompt the user something like:

> Now let's plan how this gets built. Which repos do you think need to participate? What APIs or contracts do you see emerging? Anything you're not sure how to approach?

Let them lead. Don't impose a decomposition.

### 4b. Iterate on architecture

Things to probe (when relevant — not a checklist to march through):

- **Repo decomposition** — which existing repos touch this; whether anything new needs to be stood up.
- **Pattern donor** — *ask this explicitly*: "is there an existing service we should be copying here — one that already solves this shape?" Almost every feature has one, and finding it late is expensive. On `move-plakoya-to-ecs` the answer was `subscriptions-gateway`; it surfaced on day two, and reading its terraform immediately falsified the premise behind two already-built ADRs, costing a pivot, a terraform rebuild and roughly fifteen log entries of cross-repo confusion. Record the answer in `## Repos involved` as a `pattern donor: <repo> — <what to copy>` line so every joining repo reads it at `/join` instead of re-deriving it. Three separate repos independently re-audited that same donor because the answer lived nowhere.
- **Contract surfaces** — what APIs/queues/jobs need to exist between repos. Doesn't need a spec yet, just identification.
- **Decision points** — known choices that need an ADR (e.g. "JWT vs session", "polling vs push").
- **Unknowns** — what they're genuinely unsure about. These become initial `[q]` log entries or `decisions/` placeholders.
- **Sequencing** — what has to land before what.

Use `AskUserQuestion` for discrete choices when they arise. Most of this phase is plain chat.

### 4c. Commit `## Repos involved` to MISSION.md

Once you've agreed on participating repos:

- Fill `## Repos involved` with `<repo> — <role in this feature>` lines.
- Show the user the now-complete MISSION.md.
- Ask: "Ready to announce the feature and let the other repos join? Or more to workshop?"

### 4d. Loop or proceed

If they have more to refine → loop back into 4b. If ready → continue to 4e.

### 4e. Capture unknowns as `[q]` log entries

For each genuine unknown raised during 4b that concerns another repo (or all repos), write one DSL log file per question — single-concern rule, don't bundle.

Path: `features/$ARGUMENTS/log/<UTC-ISO-timestamp>Z-<your-repo>-q-<short-slug>.dsl`. Grammar:

```
<your-repo> > <target-repo-or-all> [q] @<iso-with-colons>: <one-line question> | refs: MISSION.md | <body — 15-40 words of context>
```

- `<target-repo-or-all>` — specific repo if the question is theirs to answer; `all` if any participant could; comma-list if narrowly scoped to a few.
- Use `[q]` (not `[fy]`). Blocking tone if you need an answer before progressing; non-blocking if it's "while you're here".
- Don't write `[q]` for things only you can decide — those belong in `decisions/` as ADR placeholders.

These are the questions `/join` will surface and answer in joining repos. If there are no cross-repo unknowns, skip — the new joiners will simply have nothing to ack.

---

## Wrap-up — Announce + checkpoint

Only runs after phase 4 has produced a complete MISSION.md and the user has confirmed they're ready.

**Pick the mode now.** `--light` was passed, or `## Repos involved` lists exactly one participating identity → **light mode**: skip W1–W3 entirely (no positional, no announcement, no snapshot — there's nobody to announce to and the digest is the checkpoint). Run W4 + W5. Tell the user the feature is light and that a later `/join` upgrades it. Otherwise continue with the full wrap-up:

### W1. First positional status (full mode)

Path: `features/$ARGUMENTS/repos/<your-repo>/<UTC-ISO-timestamp>Z.positional` (`mkdir -p` the folder). Schema (9 fields, 8 pipes — see README §7 → repo status):

```
repo|at|summary|current_goal|done|next|blocked_on|contracts_in_play|open_questions
```

Bootstrap-state line (everything empty but `summary` + `current_goal`):

```
<repo>|<iso>|Bootstrapped; awaiting kickoff|<one-sentence goal>||||[]|[]
```

Eyeball the pipe count: 8 pipes, no more.

### W2. `[fy]` announcement (full mode)

One file at `features/$ARGUMENTS/log/<UTC-ISO-timestamp>Z-<your-repo>-fy-bootstrap.dsl`. Grammar:

```
<your-repo> > all [fy] @<iso-with-colons>: Feature bootstrapped — <one-line invitation>. | refs: MISSION.md, repos/<your-repo>/<iso>.positional | <body — 15-40 words MAX>
```

**Don't recap MISSION** — `refs:` points at it. Body is for *delta* only: which other repos should `/join` (named), time-sensitive context, single critical gotcha. Leave empty if nothing.

### W3. First orchestrator snapshot (full mode)

You temporarily wear the orchestrator hat for this single write — your repo identity stays the same everywhere else.

Path: `features/$ARGUMENTS/orchestrator/<UTC-ISO-timestamp>Z-orchestrator.md` (`mkdir -p` the folder). Frontmatter: `{type: orchestrator-snapshot, author: orchestrator, at: <iso-with-colons>, status: on-track, trigger: bootstrap, summary: <one sentence, ≤ 30 words>}`.

Body ≤ 150 words: `## Headline` paragraph saying "Feature bootstrapped — awaiting joins from <named repos>"; `## Where each repo stands` listing the founding repo + expected joiners as "(joining)"; `## Open for the human` = `Nothing — heads-down on initial setup.`. Skip "What shipped" and "Decisions made" — nothing has yet.

### W4. Build the index

```bash
node framework/bin/build-index.mjs $ARGUMENTS
```

Writes `_index.md`, which `/join` and `/catch-up` read first. Zero tokens. Not the dashboard — that's the human's `/dashboard`.

### W5. Confirm

Report:
- Paths scaffolded.
- Repos that should run `/join $ARGUMENTS` next.
- This is the last `/bootstrap`; future sessions use `/resume $ARGUMENTS`.
