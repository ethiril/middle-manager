---
description: Rebuild the human-facing Mission Control dashboard (optional — no agent read path depends on it)
argument-hint: (none)
---

Rebuild `dashboard.html`.

**Only run this when the human asks for it** — "refresh the dashboard", "update Mission Control", "show me where things are". Never at the end of your own work, never as a courtesy. Nothing an agent reads depends on it; `_index.md` is the agent-facing artifact and every state-writing command rebuilds that itself.

### 1. Render

```bash
node framework/bin/render-dashboard.mjs
```

From the shared-context root. Writes (all generated, all gitignored): `dashboard.html`; per-feature `dashboard.html` + `dashboard-fragment.html` + `browse-fragment.html`; styled `.html` siblings of the docs; and the `_index.md` files, refreshed here too so page and index can't disagree. Sub-second, zero tokens.

### 2. Confirm

One line: the counts the script printed, plus `file:///<abs-path>/dashboard.html`. The human opens it themselves.

## Notes

- **It renders raw state; it doesn't synthesise it.** A thin card or an old checkpoint is fixed by `/refresh <slug>`, not by rendering again.
- Identity doesn't matter here — nothing reads or writes feature content.
- `MISSION_STALE_DAYS` (default 7) controls when a feature drops to the Archived tab.
