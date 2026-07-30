# Agent Roster

Maps each participant to its identity in this shared-context folder. When an agent starts a session it resolves its identity (`framework/README.md` §1 — usually by finding its CWD in the table below) to learn what `<repo>` value to use in filenames and frontmatter.

**Keep this list authoritative.** When a new repo joins the collaboration, add a row.

> This file is a **template**. Copy it to `AGENTS.md` at the shared-context repo root and fill in your own roster. Your `AGENTS.md` is the canonical roster; this template is just the schema.

---

## Roster

| Repo identity      | CWD (absolute path)                       | Role / scope                                                                                                       |
|--------------------|-------------------------------------------|--------------------------------------------------------------------------------------------------------------------|
| `<repo-a>`         | `/absolute/path/to/<repo-a>`              | One-line description of what this repo owns in the collaboration.                                                  |
| `<repo-b>`         | `/absolute/path/to/<repo-b>`              | One-line description.                                                                                              |
| `orchestrator`     | `/absolute/path/to/shared-context`        | Synthesises human-readable snapshots in `features/<slug>/orchestrator/` and triggers the dashboard render. Never writes to repo-owned folders. See [`framework/orchestrator/brief.md`](./orchestrator/brief.md). |

---

## Multi-identity repos (optional)

Delete this section unless a repo's collaborating units are **modules inside it** rather than repos beside it. Give each module a row here rather than in the roster above; its agents resolve identity from `shared_context_identity` in the checkout's `.claude/settings.local.json`, never from the path, since every module shares the repo's CWD and its worktrees.

| Module identity | Owns                                     | Live from | Standing duty                            |
|-----------------|------------------------------------------|-----------|------------------------------------------|
| `<module-a>`    | The assembly, package, or system cluster it owns. | `<the unit of work it first appears in>` | The recurring obligation it carries across all work. |
| `<module-b>`    | One-line description.                    |           |                                          |

Size a module so a handful are live at once and each one's history stays worth reading later. Too coarse and one identity owns most of the repo, which is the unbounded context this split exists to avoid; too fine and the roster outnumbers the work.

---

## How to add a repo

1. Append a new row above with the repo's identity, CWD, and a one-line role description.
2. From the repo, on first session, the agent should:
   - Read `framework/README.md` and this file.
   - Confirm its identity matches a row here (or ask the user to add it).
   - Bootstrap or join a feature folder under `features/`.

---

## Conventions for identities

- One identity per participating unit, not per agent — a repo, or a module inside a multi-identity repo. Different agent sessions of the same unit share its identity.
- One identity per working tree, and one agent per working tree. Distinct identities don't stop two agents in one checkout racing on the branch and the files; give each concurrently active identity its own git worktree.
- Identities never change once in use (they appear in historical filenames). If you need to rename, retire the old identity and start a new one; don't rewrite history.
- Identities must be filesystem-safe: `[a-z0-9-]+`.
- The `orchestrator` identity is reserved — there is exactly one orchestrator per shared-context repo, and its CWD is the shared-context root.
