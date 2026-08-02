// Agent-facing per-feature index. Rendered as plain markdown to
// `_index.md` so an agent running /catch-up can read a single file
// instead of opening N raw notes. Entries marked superseded are
// segregated so the default read skips them.

import { extractSummary, extractSection, extractBullets } from './markdown.mjs';
import {
  rowFor, authorOf, snapshotFreshness, deriveCurrentState,
  idleInfo, staleBriefs, isHumanBlocker, stripHumanBlockerPrefix,
  openObligations, unsweptPromises, invalidatedTriggers,
} from './feature.mjs';

const CLOSED_TICKET_STATUSES = new Set(['done', 'cancelled']);
const SUPERSEDED = 'superseded';
const SKIPPED = 'skipped';
const RECENT_LOG_LIMIT = 15;
const RECENT_DIGEST_LIMIT = 5;
const RECENT_DECISION_LIMIT = 5;

export function renderIndex(feature, { lintGap = null } = {}) {
  const generatedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const lines = [];

  lines.push(`# ${feature.slug} — agent index`);
  lines.push('');
  lines.push(`Generated ${generatedAt}. **Auto-regenerated on every feature write — do not edit by hand.**`);
  lines.push('');
  lines.push('This is the entry point for /catch-up. Entries marked **superseded** are skipped by default; full audit reads them.');
  lines.push('');

  // The derived-state block only renders when the snapshot is stale, and when
  // it does it already carries latest-position and latest-digest-per-repo.
  // Computing freshness once here lets the later sections skip what it covered
  // instead of printing the same rows a second time.
  const freshness = snapshotFreshness(feature);
  const derived = feature.orchestrator && freshness.stale;

  appendMissionSection(lines, feature);
  appendLifecycleFlagsSection(lines, feature, lintGap);
  appendObligationsSection(lines, feature);
  appendLatestCheckpointSection(lines, feature, freshness, derived);
  appendDecisionsSections(lines, feature);
  appendContractsSections(lines, feature);
  appendTicketsSections(lines, feature);
  appendRecentLogSection(lines, feature);
  appendRecentDigestsSection(lines, feature, derived);
  appendRepoStatusesSection(lines, feature, derived);

  return lines.join('\n');
}

// Obligation `refs:` are author-written and regularly carry trailing prose
// ("…tfvars.json — deliberately not pre-emptive; those three carry no plakoya
// block…"), which the comma split turns into enormous pseudo-refs. The ledger
// keeps the full text; the index is a pointer, so it shows enough to find the
// file and nothing more.
const REF_DISPLAY_LIMIT = 3;
const REF_LENGTH_LIMIT = 70;

function formatRefs(refs) {
  if (!refs?.length) return '';
  const shown = refs.slice(0, REF_DISPLAY_LIMIT).map(ref => {
    const trimmed = ref.length > REF_LENGTH_LIMIT ? `${ref.slice(0, REF_LENGTH_LIMIT).trimEnd()}…` : ref;
    return `\`${trimmed}\``;
  });
  const overflow = refs.length - shown.length;
  return ` · refs: ${shown.join(', ')}${overflow > 0 ? ` +${overflow} more` : ''}`;
}

function appendMissionSection(lines, feature) {
  lines.push('## Mission');
  if (feature.mission?.fm) {
    const summary = extractSummary({ fm: feature.mission.fm, body: feature.mission.body });
    lines.push(`- Status: \`${feature.mission.fm.status || 'unknown'}\``);
    if (summary) lines.push(`- ${summary}`);
    // MISSION.md is append-only apart from its Amendments list, so this count
    // is a complete change-detector for it. A cursor recording the same number
    // has already absorbed the current MISSION and can skip re-reading a file
    // that costs ~1.5k tokens on every resume.
    lines.push(`- Amendments: ${missionAmendmentCount(feature)} — re-read MISSION.md only if your cursor's \`mission_amendments\` differs`);
  } else {
    lines.push('- (no MISSION.md)');
  }
  lines.push('');
}

function missionAmendmentCount(feature) {
  const body = feature.mission?.body || '';
  const section = extractSection(body, 'Amendments');
  if (!section) return 0;
  return extractBullets(section).length;
}

// Mechanical lifecycle flags: idle-while-active, blocked-on-human, and repos
// resuming from a pre-pivot brief. Omitted entirely when nothing applies.
function appendLifecycleFlagsSection(lines, feature, lintGap) {
  const flags = [];

  // Machine state, not feature state, but it belongs at the top of the first
  // file an agent reads: without lint, nothing downstream validates a write.
  if (lintGap) {
    flags.push(`**Lint hook not registered** — ${lintGap}. Artifact writes are going unvalidated. Ask the human to run \`framework/bin/setup-claude.sh\` and choose \`apply\`; say so rather than trying to self-enforce the formats.`);
  }

  const idle = idleInfo(feature);
  if (idle) {
    flags.push(`**Idle while \`active\`** — no content write for ${idle.idleDays} days (last ${idle.lastWrite}). Close or pause? \`/close-project ${feature.slug}\``);
  }
  if (feature.orchestrator?.fm?.status === 'blocked-on-human') {
    flags.push(`**Blocked on human** since ${feature.orchestrator.fm.at || '?'} — see \`orchestrator/${feature.orchestrator.filename}\``);
  }
  for (const [repo, status] of Object.entries(feature.repoStatuses || {})) {
    const blockedOn = Array.isArray(status?.fm?.blocked_on) ? status.fm.blocked_on : [];
    for (const blocker of blockedOn) {
      if (isHumanBlocker(blocker)) {
        flags.push(`**${repo} needs a human**: ${stripHumanBlockerPrefix(blocker)}`);
      }
    }
  }
  for (const repo of feature.unparsedRepoStatuses || []) {
    flags.push(`**${repo}'s latest status does not parse** — \`repos/${repo}/\` has a status file the positional grammar rejects (9 \`|\`-separated fields; README §7), so that repo is missing from derived state and its blockers are invisible. Owner: write a fresh valid \`<iso>Z.positional\`.`);
  }
  for (const brief of staleBriefs(feature)) {
    flags.push(`**${brief.repo} has a pre-pivot brief** — \`cursors/${brief.repo}/current.md\` predates \`log/${brief.newestPivot}\`; re-read the pivot before resuming`);
  }
  for (const promise of unsweptPromises(feature)) {
    flags.push(`**Possible unswept promise** in \`${promise.folder}/${promise.filename}\` ("${promise.snippet}") — no owed.dsl line references it; add one (or one with \`done: … refs: cancelled — <reason>\` to dismiss)`);
  }
  for (const inv of invalidatedTriggers(feature)) {
    flags.push(`**Owed-line trigger answered** — **${inv.obligation.repo}**'s open line ("${inv.obligation.what.slice(0, 90)}") refs \`log/${inv.askFile}\`, which \`log/${inv.answerFile}\` has since answered — owner: confirm the trigger still stands, update it, or resolve with \`done: … refs: cancelled — <reason>\``);
  }

  if (!flags.length) return;
  lines.push('## Lifecycle flags');
  for (const flag of flags) lines.push(`- ${flag}`);
  lines.push('');
}

// Open obligations from owed.dsl. Own-repo filtering happens at read time
// (agents bold their own lines per /resume); the index lists all open lines.
function appendObligationsSection(lines, feature) {
  const open = openObligations(feature);
  if (!open.length) return;

  // Human-gated lines are separated out: an agent re-reading "trigger: now" on
  // a manually-triggered pipeline run every single resume, and never being able
  // to action it, is noise that trains agents to skim the whole section.
  const humanGated = open.filter(o => isHumanBlocker(o.trigger || ''));
  const agentOwned = open.filter(o => !isHumanBlocker(o.trigger || ''));

  const renderRow = (obligation) => {
    const trigger = obligation.trigger
      ? ` · trigger: ${stripHumanBlockerPrefix(obligation.trigger)}`
      : '';
    const unblocked = obligation.unblocked ? ` · **TRIGGER FIRED ${obligation.unblocked.at} — actionable now**` : '';
    lines.push(`- **${obligation.repo}** owes: ${obligation.what}${trigger}${unblocked} · since ${obligation.at}${formatRefs(obligation.refs)}`);
  };

  if (agentOwned.length) {
    lines.push('## Open obligations (owed.dsl — promised writes not yet fulfilled)');
    agentOwned.forEach(renderRow);
    lines.push('');
  }
  if (humanGated.length) {
    lines.push('## Open obligations — waiting on the human (not agent-actionable)');
    humanGated.forEach(renderRow);
    lines.push('');
  }
}

// When the snapshot has been overtaken by newer writes, the entry point is
// DERIVED from files agents actually keep fresh (digests, positionals, open
// questions). The stale snapshot is still listed, but below a banner — it must
// never masquerade as current state.
function appendDerivedStateSection(lines, feature, freshness) {
  const { digests, positionals, openQuestions } = deriveCurrentState(feature);
  const staleSince = freshness.snapshotAt || '?';

  lines.push('## Current state — read this first (derived; snapshot is stale)');
  lines.push('');
  const writeCount = freshness.newerWrites || 0;
  const refreshNudge = writeCount > 10
    ? `**${writeCount} writes since — run \`/refresh ${feature.slug}\` FIRST** (stale-snapshot rule, /resume step 1).`
    : `${writeCount} write${writeCount === 1 ? '' : 's'} since. Run \`/refresh ${feature.slug}\` to re-synthesise.`;
  lines.push(`> **Snapshot stale since ${staleSince}** — newer writes exist (latest ${freshness.latestWrite}). ${refreshNudge} Until then, the derived state below is the trustworthy entry point.`);
  lines.push('');

  if (positionals.length) {
    // Carries the filename so this is the *only* place latest positions are
    // listed — the standalone "Repo statuses" section stands down when this
    // block renders rather than repeating every row.
    lines.push('**Latest repo positions:**');
    for (const status of positionals) {
      const summary = extractSummary(status) || status.fm?.current_goal || '';
      const path = status.filename ? ` · \`repos/${status.repo}/${status.filename}\`` : '';
      lines.push(`- **${status.repo}** · ${status.fm?.at || '?'}${path}${summary ? ` — ${summary}` : ''}`);
      const blockedOn = Array.isArray(status.fm?.blocked_on) ? status.fm.blocked_on.filter(Boolean) : [];
      for (const blocker of blockedOn) lines.push(`  - blocked on: ${blocker}`);
    }
    lines.push('');
  }

  if (digests.length) {
    lines.push('**Latest digest per repo:**');
    for (const digest of digests) {
      const summary = extractSummary(digest);
      lines.push(`- **${digest.repo}**: \`digest/${digest.filename}\` · ${digest.fm?.at || digest.ts || '?'}${summary ? ` — ${summary}` : ''}`);
    }
    lines.push('');
  }

  if (openQuestions.length) {
    lines.push('**Open questions (no answer on file):**');
    for (const question of openQuestions) {
      const recipients = Array.isArray(question.fm.to) ? question.fm.to.join(',') : (question.fm.to || '?');
      lines.push(`- \`log/${question.filename}\` · ${question.fm.from || '?'} → ${recipients} — ${extractSummary(question) || question.fm.summary || ''}`);
    }
    lines.push('');
  }
}

function appendLatestCheckpointSection(lines, feature, freshness, derived) {
  if (derived) {
    appendDerivedStateSection(lines, feature, freshness);
    lines.push('## Stale snapshot (superseded by newer writes — see derived state above)');
  } else {
    lines.push('## Latest checkpoint — read this first');
  }
  if (feature.orchestrator) {
    const { fm, body, filename } = feature.orchestrator;
    const summary = extractSummary({ fm, body });
    const status = fm.status || '?';
    const at = fm.at || '?';
    lines.push(`- \`orchestrator/${filename}\` · ${at} · ${status}`);
    if (summary) lines.push(`  - ${summary}`);

    // A stale snapshot gets its reference line only — inlining its sections
    // is exactly how a month-old "awaiting join" headline keeps misleading
    // every reader. The derived state above carries the fast path instead.
    if (freshness.stale) {
      lines.push('');
      return;
    }

    // Inline the most actionable snapshot sections so /catch-up doesn't need
    // to open the snapshot file on the fast path. Keep tight — full snapshot
    // is always one file-open away if needed. Order matches the canonical
    // snapshot template (Headline → Where each repo stands → Open for the
    // human → Next up).
    const headline = (extractSection(body, 'Headline') || '').trim();
    if (headline) {
      lines.push('');
      lines.push('  **Headline (from latest snapshot):**');
      for (const line of headline.split('\n').map(l => l.trim()).filter(Boolean)) {
        lines.push(`  > ${line}`);
      }
    }

    const whereStands = extractSection(body, 'Where each repo stands');
    if (whereStands) {
      const bullets = extractBullets(whereStands);
      if (bullets.length) {
        lines.push('');
        lines.push('  **Where each repo stands (from latest snapshot):**');
        for (const bullet of bullets) {
          // Truncate each repo bullet to its first sentence to bound _index growth.
          const firstSentence = bullet.split(/(?<=[.!?])\s+/)[0] || bullet;
          lines.push(`  - ${firstSentence.trim()}`);
        }
      }
    }

    const openForHuman = extractSection(body, 'Open for the human');
    if (openForHuman) {
      const bullets = extractBullets(openForHuman)
        .filter(b => !b.toLowerCase().startsWith('nothing'));
      if (bullets.length) {
        lines.push('');
        lines.push('  **Open for the human (from latest snapshot):**');
        for (const bullet of bullets) {
          lines.push(`  - ${bullet}`);
        }
      }
    }

    const nextUp = extractSection(body, 'Next up');
    if (nextUp) {
      const bullets = extractBullets(nextUp);
      if (bullets.length) {
        lines.push('');
        lines.push('  **Next up (from latest snapshot):**');
        for (const bullet of bullets) {
          lines.push(`  - ${bullet}`);
        }
      }
    }
  } else if (feature.digest) {
    lines.push(`- (no orchestrator snapshot yet — fall back to digest \`digest/${feature.digest.filename}\`)`);
  } else {
    lines.push('- (no checkpoint at all — bootstrap the feature)');
  }
  lines.push('');
}

function appendDecisionsSections(lines, feature) {
  const decisions = feature.browse?.decisions || [];
  const active = decisions.filter(d => d.fm.status !== SUPERSEDED);
  const superseded = decisions.filter(d => d.fm.status === SUPERSEDED);

  if (active.length) {
    const shown = active.slice(0, RECENT_DECISION_LIMIT);
    const hidden = active.length - shown.length;
    const heading = hidden > 0
      ? `## Recent active decisions (last ${shown.length}, newest first)`
      : '## Active decisions';
    lines.push(heading);
    for (const decision of shown) {
      const summary = extractSummary(decision);
      const title = decision.fm.title || rowFor('decisions', decision).primary;
      lines.push(`- \`decisions/${decision.filename}\` · ${decision.fm.at || decision.ts || '?'} · ${title}`);
      if (summary && summary !== title) lines.push(`  - ${summary}`);
    }
    if (hidden > 0) {
      lines.push(`- _… ${hidden} older active decision${hidden === 1 ? '' : 's'} not shown; see \`decisions/\` for full list._`);
    }
    lines.push('');
  }

  if (superseded.length) {
    lines.push('## Superseded decisions (skip in default reads)');
    for (const decision of superseded) {
      const title = decision.fm.title || rowFor('decisions', decision).primary;
      lines.push(`- \`decisions/${decision.filename}\` · ${title} — superseded by \`${decision.fm.superseded_by || '?'}\``);
    }
    lines.push('');
  }
}

function appendContractsSections(lines, feature) {
  const subfolderTree = feature.browse?.contracts || {};
  const apis = Object.keys(subfolderTree).sort();

  const active = [];
  const superseded = [];
  const skipped = [];

  for (const api of apis) {
    for (const contract of subfolderTree[api]) {
      const enriched = { api, ...contract };
      if (contract.fm.status === SKIPPED) skipped.push(enriched);
      else if (contract.fm.status === SUPERSEDED) superseded.push(enriched);
      else active.push(enriched);
    }
  }

  if (active.length) {
    lines.push('## Active contracts');
    for (const contract of active) {
      const summary = extractSummary(contract);
      const breakingSuffix = String(contract.fm.breaking) === 'true' ? ' · BREAKING' : '';
      lines.push(`- \`contracts/${contract.api}/${contract.filename}\` · ${contract.api} v${contract.fm.version || '?'} · ${contract.fm.author || '?'}${breakingSuffix}`);
      if (summary) lines.push(`  - ${summary}`);
    }
    lines.push('');
  }

  if (superseded.length) {
    lines.push('## Superseded contract versions (skip in default reads)');
    for (const contract of superseded) {
      lines.push(`- \`contracts/${contract.api}/${contract.filename}\` · ${contract.api} v${contract.fm.version || '?'} — superseded by \`${contract.fm.superseded_by || '?'}\``);
    }
    lines.push('');
  }

  if (skipped.length) {
    lines.push('## Skipped contract versions (discussed, not published)');
    for (const contract of skipped) {
      const reason = contract.fm.reason ? ` — ${contract.fm.reason}` : '';
      const declinedBy = contract.fm.declined_by ? ` · declined by \`${contract.fm.declined_by}\`` : '';
      lines.push(`- \`contracts/${contract.api}/${contract.filename}\` · ${contract.api} v${contract.fm.version || '?'}${reason}${declinedBy}`);
    }
    lines.push('');
  }
}

function appendTicketsSections(lines, feature) {
  const tickets = feature.browse?.tickets || [];
  if (!tickets.length) return;

  const open = tickets.filter(t => !CLOSED_TICKET_STATUSES.has(String(t.fm.status)));
  const closed = tickets.filter(t => CLOSED_TICKET_STATUSES.has(String(t.fm.status)));

  if (open.length) {
    lines.push('## Open tickets');
    for (const ticket of open) {
      const assignee = Array.isArray(ticket.fm.assignee) ? ticket.fm.assignee.join(', ') : (ticket.fm.assignee || '?');
      const summary = extractSummary(ticket);
      const lastUpdated = ticket.fm.last_updated || ticket.fm.at || '?';
      lines.push(`- \`tickets/${ticket.filename}\` · ${ticket.fm.status || 'open'} · ${assignee} · last updated ${lastUpdated}`);
      if (summary) lines.push(`  - ${summary}`);
    }
    lines.push('');
  }

  if (closed.length) {
    lines.push('## Closed tickets (skip in default reads)');
    for (const ticket of closed) {
      const title = ticket.fm.title || ticket.fm.slug || ticket.filename;
      lines.push(`- \`tickets/${ticket.filename}\` · ${ticket.fm.status} · ${title}`);
    }
    lines.push('');
  }
}

function appendRecentLogSection(lines, feature) {
  const logs = (feature.browse?.log || []).slice(0, RECENT_LOG_LIMIT);
  if (!logs.length) return;

  lines.push(`## Recent log (last ${logs.length}, newest first)`);
  for (const entry of logs) {
    const summary = extractSummary(entry);
    const recipients = Array.isArray(entry.fm.to) ? entry.fm.to.join(',') : (entry.fm.to || '?');
    const sender = entry.fm.from || '?';
    const at = entry.fm.at || entry.ts || '?';
    lines.push(`- \`log/${entry.filename}\` · ${at} · ${entry.fm.kind || 'log'} · ${sender} → ${recipients}`);
    if (summary) lines.push(`  - ${summary}`);
  }
  lines.push('');
}

function appendRecentDigestsSection(lines, feature, derived) {
  let digests = (feature.browse?.digest || []).slice(0, RECENT_DIGEST_LIMIT);

  // The derived block already printed the newest digest per repo. Listing them
  // again here is pure duplication — keep only the older ones, which is the
  // history this section exists for.
  if (derived) {
    const shownAbove = new Set(deriveCurrentState(feature).digests.map(d => d.filename));
    digests = digests.filter(digest => !shownAbove.has(digest.filename));
  }
  if (!digests.length) return;

  lines.push(`## ${derived ? 'Earlier digests' : 'Recent digests'} (last ${digests.length}, newest first)`);
  for (const digest of digests) {
    const summary = extractSummary(digest);
    const at = digest.fm.at || digest.ts || '?';
    lines.push(`- \`digest/${digest.filename}\` · ${at} · ${authorOf(digest)}`);
    if (summary) lines.push(`  - ${summary}`);
  }
  lines.push('');
}

function appendRepoStatusesSection(lines, feature, derived) {
  // Identical content to the derived block's "Latest repo positions", which
  // now carries the filename too. Only one of the two ever renders.
  if (derived) return;

  const repos = feature.browse?.repos || {};
  const repoKeys = Object.keys(repos).sort();
  if (!repoKeys.length) return;

  lines.push('## Repo statuses (latest per repo)');
  for (const repo of repoKeys) {
    const latest = repos[repo][0]; // newest first from loadFolder
    if (!latest) continue;
    const summary = extractSummary(latest);
    const at = latest.fm.at || latest.ts || '?';
    lines.push(`- **${repo}**: \`repos/${repo}/${latest.filename}\` · ${at}`);
    if (summary) lines.push(`  - ${summary}`);
  }
  lines.push('');
}
