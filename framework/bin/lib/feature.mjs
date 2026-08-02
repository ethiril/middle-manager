// Domain model for a "feature" — a folder under `features/<slug>/` containing
// MISSION.md, snapshots, logs, decisions, contracts, repos, cursors, etc.
//
// Everything here is about *loading and classifying* a feature: status,
// staleness, attention items, the browse tree. The HTML and markdown
// renderers depend only on the shapes returned here.

import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  listDirectoryNames,
  listMarkdownFilenames,
  listArtefactFilenames,
  latestMarkdownFilename,
  readFileIfExists,
  readLatestMarkdown,
} from './fs-utils.mjs';
import { parseFrontmatter, extractSection, extractBullets } from './markdown.mjs';
import {
  parseDslLogEntry,
  parseDslContract,
  parsePositionalRepoStatus,
  parseOwedFile,
} from './parsers.mjs';

const MS_PER_DAY = 86_400_000;
const TOMBSTONE_VARIANTS = { SKIPPED: 'skipped' };
const STATUSES = {
  SUPERSEDED: 'superseded',
  SKIPPED: 'skipped',
  DONE: 'done',
  PAUSED: 'paused',
  BLOCKED_ON_HUMAN: 'blocked-on-human',
};

// An `active` feature with no content write for this long gets a
// "close or pause?" lifecycle flag. Distinct from the dashboard's archive
// threshold: idle is about a status nobody maintains, not about tab sorting.
const IDLE_DAYS = Number(process.env.SHARED_CONTEXT_IDLE_DAYS || 14);

// `blocked_on` entries prefixed `human:` mark blockers only the human can
// clear (deploys, approvals, credentials). They get top billing on the
// dashboard and never silently age out.
const HUMAN_BLOCKER_PREFIX = /^human:\s*/i;

// ISO timestamp embedded in canonical filenames like
// `2026-01-10T09-00-00-headline.md`. The colons are encoded as dashes for
// filesystem-safety; we reverse that here so downstream sorting compares
// real ISO strings. In-the-wild variants are accepted too: an optional `Z`
// suffix and colon-form times (some agents wrote raw ISO into filenames).
const FILENAME_TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2})[-:](\d{2})[-:](\d{2})Z?/;

export function timestampFromFilename(filename) {
  if (!filename) return null;
  const match = filename.match(FILENAME_TIMESTAMP_PATTERN);
  if (!match) return null;
  return `${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`;
}

// The `<repo>` segment of a canonical `<iso>[-Z]-<repo>[-<slug>].md` filename.
// Repo identities contain dashes, so this returns everything between the
// timestamp and the extension; callers with a known repo list (digest files
// are `<iso>-<repo>.md`) get an exact value, others a best-effort one.
export function repoFromFilename(filename) {
  if (!filename) return null;
  const rest = String(filename)
    .replace(FILENAME_TIMESTAMP_PATTERN, '')
    .replace(/^-/, '')
    .replace(/\.(md|dsl|positional)$/, '');
  return rest || null;
}

// Author of an artefact: explicit frontmatter wins (`author:`, then the
// `repo:` some agents wrote instead), falling back to the filename's repo
// segment so a missing field never renders as `?`.
export function authorOf(item) {
  return item?.fm?.author || item?.fm?.repo || repoFromFilename(item?.filename) || '?';
}

export function pickLatestTimestamp(candidateValues) {
  const cleaned = candidateValues.filter(Boolean).map(value => String(value));
  if (!cleaned.length) return null;
  cleaned.sort();
  return cleaned[cleaned.length - 1];
}

export function relativeTime(isoTimestamp) {
  if (!isoTimestamp) return 'unknown';
  const epochMs = new Date(isoTimestamp).getTime();
  if (Number.isNaN(epochMs)) return isoTimestamp;

  const minutesAgo = Math.round((Date.now() - epochMs) / 60_000);
  if (minutesAgo < 1) return 'just now';
  if (minutesAgo < 60) return `${minutesAgo} min ago`;

  const hoursAgo = Math.round(minutesAgo / 60);
  if (hoursAgo < 24) return `${hoursAgo} hr ago`;

  const daysAgo = Math.round(hoursAgo / 24);
  return `${daysAgo} day${daysAgo === 1 ? '' : 's'} ago`;
}

// Normalise a supersede-tombstone's frontmatter. Wild data uses several key
// spellings (`original` vs `supersedes`, `superseded_by` vs
// `superseded_by_log`, `at` vs `superseded_at`) — accept all of them.
function tombstoneFrom(fm, filename) {
  return {
    original: fm.original || fm.supersedes || filename.replace(/\.superseded\.md$/, '.md'),
    superseded_by: fm.superseded_by || fm.superseded_by_log || null,
    at: fm.at || fm.superseded_at || null,
  };
}

// Find the item a tombstone retires. Exact filename first; if the tombstone
// names an `.md` stem but the original is a compact-format file (or vice
// versa), match on the stem across artefact extensions.
function findTombstoneTarget(items, originalFilename) {
  const exact = items.find(item => item.filename === originalFilename);
  if (exact) return exact;
  const stem = originalFilename.replace(/\.(md|dsl|positional)$/, '');
  return items.find(item => item.filename.replace(/\.(md|dsl|positional)$/, '') === stem) || null;
}

function applyTombstones(items, supersedeTombstones) {
  for (const tombstone of supersedeTombstones) {
    const target = findTombstoneTarget(items, tombstone.original);
    if (!target) continue;
    target.fm.status = STATUSES.SUPERSEDED;
    if (tombstone.superseded_by) target.fm.superseded_by = tombstone.superseded_by;
    if (tombstone.at) target.fm.superseded_at = tombstone.at;
  }
}

// Reads every markdown file in a folder, applies tombstone semantics
// (`.superseded.md` retires its sibling; `.skipped.md` is a standalone
// "discussed but not published" marker), and returns items newest-first.
async function loadFolderItems(folderPath) {
  const filenames = await listMarkdownFilenames(folderPath);
  const items = [];
  const supersedeTombstones = [];

  for (const filename of filenames) {
    const raw = await readFile(join(folderPath, filename), 'utf8');
    const { fm, body } = parseFrontmatter(raw);

    const isSkippedTombstone = /\.skipped\.md$/.test(filename) || fm.variant === TOMBSTONE_VARIANTS.SKIPPED;
    if (isSkippedTombstone) {
      fm.type = 'tombstone';
      fm.variant = TOMBSTONE_VARIANTS.SKIPPED;
      fm.status = STATUSES.SKIPPED;
      items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
      continue;
    }

    const isSupersedeTombstone = fm.type === 'tombstone' || /\.superseded\.md$/.test(filename);
    if (isSupersedeTombstone) {
      supersedeTombstones.push(tombstoneFrom(fm, filename));
      continue;
    }

    items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
  }

  applyTombstones(items, supersedeTombstones);

  return items.sort((a, b) => b.filename.localeCompare(a.filename));
}

async function loadSubfolderedItems(folderPath) {
  const subfolders = await listDirectoryNames(folderPath);
  const result = {};
  for (const subfolder of subfolders) {
    result[subfolder] = await loadFolderItems(join(folderPath, subfolder));
  }
  return result;
}

// Multi-format loader for `log/`. Reads:
//   - DSL files (one event per file, `<iso>-<repo>-<slug>.dsl`).
//   - Legacy md+YAML files (one item per file).
async function loadLogFolder(folderPath) {
  const filenames = await listArtefactFilenames(folderPath);
  const items = [];

  for (const filename of filenames) {
    const filePath = join(folderPath, filename);
    if (filename.endsWith('.dsl')) {
      const text = await readFile(filePath, 'utf8');
      const { fm, body } = parseDslLogEntry(text);
      if (!fm) continue;
      const ts = fm.at || timestampFromFilename(filename);
      items.push({ filename, fm, body, ts });
      continue;
    }
    if (!filename.endsWith('.md')) continue;
    const raw = await readFile(filePath, 'utf8');
    const { fm, body } = parseFrontmatter(raw);

    const isSupersedeTombstone = fm.type === 'tombstone' || /\.superseded\.md$/.test(filename);
    if (isSupersedeTombstone) continue;

    items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
  }

  return items.sort((a, b) => (b.ts || b.filename).localeCompare(a.ts || a.filename));
}

// Shared multi-format loader for `repos/<repo>/` and `contracts/<api>/`.
// `options.positionalKind === 'repo-status'` enables `.positional` parsing.
// `options.dslKind === 'contract'` enables `.dsl` parsing.
async function loadFlatMultiFormatFolder(folderPath, options) {
  const filenames = await listArtefactFilenames(folderPath);
  const items = [];
  const supersedeTombstones = [];

  for (const filename of filenames) {
    const filePath = join(folderPath, filename);
    const text = await readFile(filePath, 'utf8');

    if (filename.endsWith('.positional') && options.positionalKind === 'repo-status') {
      const { fm, body } = parsePositionalRepoStatus(text);
      if (!fm) continue;
      items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
      continue;
    }
    if (filename.endsWith('.dsl') && options.dslKind === 'contract') {
      const { fm, body } = parseDslContract(text);
      if (!fm) continue;
      items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
      continue;
    }
    if (!filename.endsWith('.md')) continue;

    const { fm, body } = parseFrontmatter(text);

    const isSkippedTombstone = /\.skipped\.md$/.test(filename) || fm.variant === TOMBSTONE_VARIANTS.SKIPPED;
    if (isSkippedTombstone) {
      fm.type = 'tombstone';
      fm.variant = TOMBSTONE_VARIANTS.SKIPPED;
      fm.status = STATUSES.SKIPPED;
      items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
      continue;
    }

    const isSupersedeTombstone = fm.type === 'tombstone' || /\.superseded\.md$/.test(filename);
    if (isSupersedeTombstone) {
      supersedeTombstones.push(tombstoneFrom(fm, filename));
      continue;
    }

    items.push({ filename, fm, body, ts: timestampFromFilename(filename) });
  }

  applyTombstones(items, supersedeTombstones);

  return items.sort((a, b) => b.filename.localeCompare(a.filename));
}

async function loadReposSubfolder(folderPath) {
  const subfolders = await listDirectoryNames(folderPath);
  const result = {};
  for (const subfolder of subfolders) {
    result[subfolder] = await loadFlatMultiFormatFolder(
      join(folderPath, subfolder),
      { positionalKind: 'repo-status' },
    );
  }
  return result;
}

async function loadContractsSubfolder(folderPath) {
  const subfolders = await listDirectoryNames(folderPath);
  const result = {};
  for (const subfolder of subfolders) {
    result[subfolder] = await loadFlatMultiFormatFolder(
      join(folderPath, subfolder),
      { dslKind: 'contract' },
    );
  }
  return result;
}

async function loadBrowseTree(featurePath) {
  return {
    overview: await loadFolderItems(join(featurePath, 'overview')),
    orchestrator: await loadFolderItems(join(featurePath, 'orchestrator')),
    digest: await loadFolderItems(join(featurePath, 'digest')),
    decisions: await loadFolderItems(join(featurePath, 'decisions')),
    log: await loadLogFolder(join(featurePath, 'log')),
    tickets: await loadFolderItems(join(featurePath, 'tickets')),
    contracts: await loadContractsSubfolder(join(featurePath, 'contracts')),
    repos: await loadReposSubfolder(join(featurePath, 'repos')),
    cursors: await loadSubfolderedItems(join(featurePath, 'cursors')),
  };
}

async function parseLatestSnapshot(folderPath) {
  const latest = await readLatestMarkdown(folderPath);
  if (!latest) return null;
  return { filename: latest.filename, ...parseFrontmatter(latest.content) };
}

// Find the latest status snapshot for one repo across formats:
//   - md+YAML (legacy) → use parseFrontmatter
//   - .positional → use parsePositionalRepoStatus
// Returns {filename, fm, body} or null. The "latest" is by filename sort
// (filenames begin with ISO timestamp).
async function latestRepoStatus(folderPath) {
  // `repos/<repo>/` holds timestamped status files *and* the rolling
  // `touched.dsl` file index. `touched.dsl` sorts after every ISO-stamped name,
  // so taking the plain last entry picked the file index and returned null —
  // silently erasing that repo from derived state, its `blocked_on` lifecycle
  // flags, and the staleness calculation. It went unnoticed on
  // move-plakoya-to-ecs because the one repo that never wrote a touched.dsl was
  // the only one that kept showing up.
  const filenames = (await listArtefactFilenames(folderPath))
    .filter(name => name.endsWith('.positional') || name.endsWith('.md'));
  if (!filenames.length) return null;
  const latest = filenames[filenames.length - 1];
  const text = await readFile(join(folderPath, latest), 'utf8');
  if (latest.endsWith('.positional')) {
    const { fm, body } = parsePositionalRepoStatus(text);
    return fm ? { filename: latest, fm, body } : null;
  }
  if (latest.endsWith('.md')) {
    const { fm, body } = parseFrontmatter(text);
    return { filename: latest, fm, body };
  }
  return null;
}

export async function loadFeature(featuresDir, slug) {
  const featurePath = join(featuresDir, slug);

  const missionRaw = await readFileIfExists(join(featurePath, 'MISSION.md'));
  const mission = parseFrontmatter(missionRaw);

  const orchestrator = await parseLatestSnapshot(join(featurePath, 'orchestrator'));
  const digest = await parseLatestSnapshot(join(featurePath, 'digest'));

  const repoDirs = await listDirectoryNames(join(featurePath, 'repos'));
  // A status file that doesn't parse is dropped from every downstream view —
  // derived state, blocked_on flags, staleness. Silently, which is the problem:
  // features exist whose repo wrote YAML into a `.positional` and then
  // disappeared from its own index. Track those repos so the index can say so.
  const repoStatuses = {};
  const unparsedRepoStatuses = [];
  for (const repo of repoDirs) {
    const repoPath = join(featurePath, 'repos', repo);
    const latest = await latestRepoStatus(repoPath);
    if (latest) {
      repoStatuses[repo] = latest;
      continue;
    }
    const hasStatusFile = (await listArtefactFilenames(repoPath))
      .some(name => name.endsWith('.positional') || name.endsWith('.md'));
    if (hasStatusFile) unparsedRepoStatuses.push(repo);
  }

  // log items come from the rolling .dsl plus any legacy md files.
  const logItems = await loadLogFolder(join(featurePath, 'log'));

  const counts = {
    log: logItems.length,
    decisions: (await listMarkdownFilenames(join(featurePath, 'decisions'))).length,
    digest: (await listMarkdownFilenames(join(featurePath, 'digest'))).length,
    orchestrator: (await listMarkdownFilenames(join(featurePath, 'orchestrator'))).length,
    contracts: (await listDirectoryNames(join(featurePath, 'contracts'))).length,
  };

  // Latest log activity timestamp: max `at` across all log items (DSL lines
  // and legacy md files alike).
  const latestLogTimestamp = logItems
    .map(item => item.ts || item.fm?.at)
    .filter(Boolean)
    .sort()
    .pop() || null;

  const lastActivity = pickLatestTimestamp([
    orchestrator?.fm?.at,
    digest?.fm?.at,
    latestLogTimestamp,
    ...Object.values(repoStatuses).map(status => status.fm?.at),
  ]);

  const browse = await loadBrowseTree(featurePath);

  // Obligation ledger — rolling owed.dsl at the feature root. Open lines
  // (no `done:`) are promised writes that must not be silently dropped.
  const owed = parseOwedFile(await readFileIfExists(join(featurePath, 'owed.dsl')));

  return {
    slug,
    dir: featurePath,
    mission,
    orchestrator,
    digest,
    repoStatuses,
    unparsedRepoStatuses,
    repoDirs,
    counts,
    lastActivity,
    browse,
    owed,
  };
}

// Open obligations: owed.dsl lines with no `done:` marker.
export function openObligations(feature) {
  return (feature.owed || []).filter(entry => !entry.done);
}

export function statusOf(feature) {
  // Terminal MISSION status (done/paused, set by /close-project) wins over a
  // snapshot that predates the close — snapshots mirror terminal status only
  // when /refresh has run since, which in practice it hasn't.
  const missionStatus = feature.mission?.fm?.status;
  if (missionStatus === STATUSES.DONE || missionStatus === STATUSES.PAUSED) return missionStatus;
  return feature.orchestrator?.fm?.status || missionStatus || 'unknown';
}

export function isStale(feature, staleDays) {
  const status = statusOf(feature);
  if (status === STATUSES.DONE || status === STATUSES.PAUSED) return true;
  if (!feature.lastActivity) return true;

  const epochMs = new Date(feature.lastActivity).getTime();
  if (Number.isNaN(epochMs)) return true;

  const ageInDays = (Date.now() - epochMs) / MS_PER_DAY;
  return ageInDays >= staleDays;
}

export function staleReason(feature, staleDays) {
  const status = statusOf(feature);
  if (status === STATUSES.DONE) return 'marked done';
  if (status === STATUSES.PAUSED) return 'paused';
  if (!feature.lastActivity) return 'no activity recorded';
  return `${relativeTime(feature.lastActivity)} — past ${staleDays}-day threshold`;
}

// --- Snapshot freshness gate ---------------------------------------------
//
// The orchestrator snapshot is only a trustworthy "read this first" while
// nothing newer has been written. /refresh is human-triggered and in practice
// rarely run, so the entry point must DERIVE current state mechanically when
// the snapshot has been overtaken by newer writes in log/, digest/ or repos/.

// Newest content write across log/, digest/ and repos/ (all files, not just
// the latest per repo). Generated files and orchestrator snapshots excluded.
export function latestContentWrite(feature) {
  return pickLatestTimestamp(contentWriteTimestamps(feature));
}

// All content-write timestamps (same sources as latestContentWrite).
function contentWriteTimestamps(feature) {
  const candidates = [];
  for (const entry of feature.browse?.log || []) candidates.push(entry.ts || entry.fm?.at);
  for (const digest of feature.browse?.digest || []) candidates.push(digest.fm?.at || digest.ts);
  for (const statuses of Object.values(feature.browse?.repos || {})) {
    for (const status of statuses) candidates.push(status.fm?.at || status.ts);
  }
  return candidates.filter(Boolean);
}

// `stale: true` when the newest snapshot predates the newest content write.
// `newerWrites` counts the writes since — the /resume stale-snapshot rule
// (refresh first when > 10) keys off this number.
// No snapshot at all is not "stale" — that's the bootstrap-missing case the
// renderers already handle separately.
export function snapshotFreshness(feature) {
  const snapshotAt = feature.orchestrator?.fm?.at
    || timestampFromFilename(feature.orchestrator?.filename);
  if (!snapshotAt) return { stale: false, snapshotAt: null, latestWrite: null, newerWrites: 0 };
  const latestWrite = latestContentWrite(feature);
  const stale = Boolean(latestWrite && String(latestWrite) > String(snapshotAt));
  const newerWrites = stale
    ? contentWriteTimestamps(feature).filter(ts => String(ts) > String(snapshotAt)).length
    : 0;
  return { stale, snapshotAt, latestWrite, newerWrites };
}

const QUESTION_KINDS = new Set(['question', 'q', 'ask']);
const ANSWER_KINDS = new Set(['answer', 'a']);

function refStem(ref) {
  return String(ref).split('/').pop().replace(/\.(md|dsl)$/, '');
}

// Open questions: `[q]` log entries with no later `[a]` whose refs point back
// at the question file. Ref matching is by filename stem so `log/<file>` and
// bare-filename refs both count.
export function openQuestions(feature) {
  const logItems = feature.browse?.log || [];
  const answeredStems = new Set();
  for (const entry of logItems) {
    if (!ANSWER_KINDS.has(entry.fm?.kind)) continue;
    for (const ref of entry.fm?.refs || []) answeredStems.add(refStem(ref));
  }
  return logItems
    .filter(entry => QUESTION_KINDS.has(entry.fm?.kind))
    .filter(entry => entry.fm?.status !== STATUSES.SUPERSEDED)
    .filter(entry => !answeredStems.has(refStem(entry.filename)));
}

// Mechanical stand-in for a fresh snapshot: latest digest headline per repo,
// latest positional per repo, and open questions. Everything here is derived
// from files agents write as a side-effect of working, so it can't go stale
// the way the human-triggered snapshot does.
export function deriveCurrentState(feature) {
  const digestByRepo = new Map();
  for (const digest of feature.browse?.digest || []) {
    if (digest.fm?.status === STATUSES.SUPERSEDED) continue;
    const repo = authorOf(digest);
    if (!digestByRepo.has(repo)) digestByRepo.set(repo, digest); // newest first
  }

  const positionals = Object.entries(feature.repoStatuses || {})
    .map(([repo, status]) => ({ repo, ...status }))
    .sort((a, b) => a.repo.localeCompare(b.repo));

  return {
    digests: [...digestByRepo.entries()]
      .map(([repo, digest]) => ({ repo, ...digest }))
      .sort((a, b) => a.repo.localeCompare(b.repo)),
    positionals,
    openQuestions: openQuestions(feature),
  };
}

// --- Lifecycle automation -------------------------------------------------
//
// /close-project is never run in practice, so lifecycle state must be
// derived. These are pure functions over already-loaded feature state.

// A feature that says `active` but has had no content write for IDLE_DAYS.
// Returns null when the flag doesn't apply (non-active status, or recent
// activity).
export function idleInfo(feature) {
  const missionStatus = feature.mission?.fm?.status;
  if (missionStatus && missionStatus !== 'active') return null;
  const snapshotStatus = feature.orchestrator?.fm?.status;
  if ([STATUSES.DONE, STATUSES.PAUSED, STATUSES.BLOCKED_ON_HUMAN].includes(snapshotStatus)) return null;

  const lastWrite = latestContentWrite(feature);
  if (!lastWrite) return null;
  const epochMs = new Date(lastWrite).getTime();
  if (Number.isNaN(epochMs)) return null;
  const idleDays = Math.floor((Date.now() - epochMs) / MS_PER_DAY);
  if (idleDays < IDLE_DAYS) return null;
  return { idleDays, lastWrite };
}

export function isHumanBlocker(blocker) {
  return HUMAN_BLOCKER_PREFIX.test(String(blocker || ''));
}

export function stripHumanBlockerPrefix(blocker) {
  return String(blocker || '').replace(HUMAN_BLOCKER_PREFIX, '').trim();
}

// Repos working from a pre-pivot brief: their cursor's `last_pivot_read`
// (or, failing that, the cursor write itself) predates the newest `[pv]` log
// entry. The retro's reverse-trial case: flutter's cursor frozen before the
// pivot, agent resuming into a retired plan.
export function staleBriefs(feature) {
  const pivots = (feature.browse?.log || []).filter(entry => entry.fm?.kind === 'pivot');
  if (!pivots.length) return [];
  const newestPivot = pivots[0]; // browse.log is newest-first
  const newestPivotTs = newestPivot.ts || newestPivot.fm?.at;
  if (!newestPivotTs) return [];

  const flagged = [];
  for (const [repo, cursors] of Object.entries(feature.browse?.cursors || {})) {
    const cursor = cursors[0];
    if (!cursor) continue;
    const lastPivotRead = cursor.fm?.last_pivot_read;
    // `last_pivot_read` holds a pivot filename; fall back to the cursor's own
    // write time when the field is null/absent (a cursor written after the
    // pivot implies the pivot was in that session's inbox).
    const readMark = (lastPivotRead && lastPivotRead !== 'null')
      ? timestampFromFilename(String(lastPivotRead)) || String(lastPivotRead)
      : (cursor.fm?.at || cursor.ts || '');
    if (String(readMark) < String(newestPivotTs)) {
      flagged.push({ repo, cursorAt: cursor.fm?.at || cursor.ts, newestPivot: newestPivot.filename, newestPivotTs });
    }
  }
  return flagged;
}

// --- Unswept-promise detection --------------------------------------------
//
// A promise written into a log/digest ("will [fy] after deploy", "bump to vX
// pending") with no matching owed.dsl line is a write waiting to be silently
// dropped. This catches the written ones mechanically; promises that only
// ever lived in conversation are unrecoverable by anything render-side.

const PROMISE_PATTERNS = [
  // "owed" as a promise — not mentions of the ledger mechanism itself
  // ("owed.dsl", "owed grammar/ledger/line(s)", "becomes/became owed").
  /(?<!\bbecomes\s)(?<!\bbecome\s)(?<!\bbecame\s)\bowed\b(?!\.dsl|\s*(?:grammar|ledger|lines?|format|sweep))/i,
  /\bwill\s+(?:\[?(?:fy|ch|cc|a|tk)\]?\b|notify|announce|publish|bump|send|write|follow\s+up)/i,
  // "pending commit/human" is a human-gated action, not an agent write
  // promise — only deploy/merge/release imply a later agent [fy]/[ch].
  /\bpending\s+(?:the\s+)?(?:deploy|merge|release)/i,
  /\bonce\s+[^.|]{0,50}?\b(?:lands?|deploys?|merges?|ships?)\b/i,
  /\bafter\s+(?:the\s+)?(?:deploy|merge|release)\b/i,
];

const MAX_UNSWEPT_FLAGS = 5;

function promiseSnippet(text) {
  for (const pattern of PROMISE_PATTERNS) {
    const match = text.match(pattern);
    if (!match) continue;
    const start = Math.max(0, match.index - 20);
    const snippet = text.slice(start, match.index + match[0].length + 30).replace(/\s+/g, ' ').trim();
    return `${start > 0 ? '…' : ''}${snippet}…`;
  }
  return null;
}

// Distinctive tokens of an owed line: its [kind] tags plus long words from
// `what` + `trigger`, lightly stemmed so "deployed"/"deploying" match "deploy".
function obligationTokens(entry) {
  const text = `${entry.what || ''} ${entry.trigger || ''}`;
  const kinds = [...text.matchAll(/\[(cc|q|a|fy|bl|pv|ch|ak|tk)\]/g)].map(m => `[${m[1]}]`);
  const words = [...text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{5,}/g)]
    .map(m => m[0].replace(/(?:ed|ing|s)$/, ''))
    .filter(word => word.length >= 5);
  return { kinds: new Set(kinds), words: new Set(words) };
}

// True when the flagged text plausibly talks about an EXISTING ledger line
// (open or resolved, any repo — logs routinely mention each other's
// obligations). Two distinct token hits required; kind tags count once.
function coveredByLedger(text, owed) {
  const lower = text.toLowerCase();
  for (const entry of owed || []) {
    const { kinds, words } = obligationTokens(entry);
    let hits = 0;
    for (const kind of kinds) {
      if (lower.includes(kind)) { hits += 1; break; }
    }
    for (const word of words) {
      if (lower.includes(word)) hits += 1;
      if (hits >= 2) return true;
    }
  }
  return false;
}

// Files whose text contains a promise phrase but which no owed.dsl line
// references. Active features only — a closed feature's unfulfilled promises
// are recorded in its closing digest instead of nagging forever.
export function unsweptPromises(feature) {
  const missionStatus = feature.mission?.fm?.status;
  if (missionStatus === STATUSES.DONE || missionStatus === STATUSES.PAUSED) return [];

  const coveredStems = new Set();
  for (const entry of feature.owed || []) {
    for (const ref of [...(entry.refs || []), ...(entry.done?.refs || [])]) {
      coveredStems.add(refStem(ref));
    }
  }

  const flagged = [];
  const scan = (items, folder, skip) => {
    for (const item of items) {
      if (flagged.length >= MAX_UNSWEPT_FLAGS) return;
      if (item.fm?.status === STATUSES.SUPERSEDED) continue;
      if (skip && skip(item)) continue;
      if (coveredStems.has(refStem(item.filename))) continue;
      const text = `${item.fm?.summary || ''} ${item.body || ''}`;
      if (coveredByLedger(text, feature.owed)) continue;
      const snippet = promiseSnippet(text);
      if (snippet) flagged.push({ folder, filename: item.filename, snippet });
    }
  };

  scan(feature.browse?.log || [], 'log', item => item.fm?.kind === 'ack');
  scan(feature.browse?.digest || [], 'digest', item => item.fm?.kind === 'closing');
  return flagged;
}

// --- Invalidated-trigger detection -----------------------------------------
//
// An open owed line whose trigger hangs off an ask ([tk]/[q] in its refs)
// that has SINCE been answered. The answer may fulfil, reshape, or decline
// the trigger (the subs-refresh case: a seed-endpoint [tk] declined, leaving
// the dependent E2E line waiting on an event that can never fire) — and only
// the line's owner may edit it, so surface it for them to confirm, update,
// or cancel.

const ASK_KINDS = new Set(['ticket-update', 'tk', 'question', 'q', 'ask']);

export function invalidatedTriggers(feature) {
  const logItems = feature.browse?.log || [];
  const byStem = new Map();
  for (const entry of logItems) byStem.set(refStem(entry.filename), entry);

  const flagged = [];
  for (const obligation of openObligations(feature)) {
    for (const ref of obligation.refs || []) {
      const asked = byStem.get(refStem(ref));
      if (!asked || !ASK_KINDS.has(asked.fm?.kind)) continue;
      const answer = logItems.find(item =>
        ANSWER_KINDS.has(item.fm?.kind)
        && (item.fm?.refs || []).some(r => refStem(r) === refStem(ref))
        && String(item.ts || item.fm?.at || '') > String(obligation.at || ''));
      if (!answer) continue;
      flagged.push({ obligation, askFile: asked.filename, answerFile: answer.filename });
      break; // one flag per line is enough
    }
  }
  return flagged;
}

// Aggregates "Open for the human" bullets across ACTIVE features. Stale or
// archived features don't surface here — they're not currently in play.
// Two sources, listed in this order on the dashboard:
//   1. Orchestrator snapshot's "Open for the human" section (rich prose,
//      updated by /refresh). Bullets reading "Nothing — …" are dropped.
//   2. Per-repo positional `blocked_on` fields (terse, updated by every
//      `repos/<self>/<iso>.positional` write — no /refresh needed). This is
//      how open asks surface without ceremony for cross-repo chattiness.
export function attentionItems(features, staleDays) {
  const items = [];
  for (const feature of features) {
    const archived = isStale(feature, staleDays);

    // Lifecycle flags surface regardless of tab placement — a feature that
    // aged into the archive while claiming `active`, or one parked on a
    // human, is exactly what must not disappear from view.
    const idle = idleInfo(feature);
    if (idle) {
      items.push({
        slug: feature.slug,
        text: `STALE: \`active\` but idle ${idle.idleDays} days (last write ${idle.lastWrite}) — close or pause? \`/close-project ${feature.slug}\``,
      });
    }
    if (feature.orchestrator?.fm?.status === STATUSES.BLOCKED_ON_HUMAN) {
      items.push({
        slug: feature.slug,
        text: `blocked-on-human since ${feature.orchestrator.fm.at || '?'} — see snapshot \`${feature.orchestrator.filename}\``,
      });
    }
    for (const [repo, status] of Object.entries(feature.repoStatuses || {})) {
      const blockedOn = Array.isArray(status?.fm?.blocked_on) ? status.fm.blocked_on : [];
      for (const blocker of blockedOn) {
        if (!isHumanBlocker(blocker)) continue;
        items.push({
          slug: feature.slug,
          text: `STALE: **${repo}** needs a HUMAN: ${stripHumanBlockerPrefix(blocker)}`,
        });
      }
    }

    // Open obligations from owed.dsl — promised writes that haven't happened.
    // Pinned regardless of archive state; dropping these silently is the
    // failure mode the ledger exists to prevent.
    for (const obligation of openObligations(feature)) {
      const trigger = obligation.trigger ? ` (trigger: ${obligation.trigger})` : '';
      items.push({
        slug: feature.slug,
        text: `**${obligation.repo}** owes: ${obligation.what}${trigger} — since ${obligation.at}`,
      });
    }

    // Open lines whose trigger's ask has since been answered — pinned like
    // the obligations themselves; a line waiting on a dead trigger dangles
    // forever unless its owner is told.
    for (const inv of invalidatedTriggers(feature)) {
      items.push({
        slug: feature.slug,
        text: `**${inv.obligation.repo}**'s open owed line refs \`log/${inv.askFile}\`, which \`log/${inv.answerFile}\` has since answered — owner: confirm the trigger still stands, update it, or cancel the line`,
      });
    }

    if (archived) continue;

    // Source 1: orchestrator snapshot.
    const orchestratorBody = feature.orchestrator?.body;
    if (orchestratorBody) {
      const section = extractSection(orchestratorBody, 'Open for the human');
      for (const bullet of extractBullets(section)) {
        // Convention: "Nothing — we're heads-down." (and variants) means the
        // feature has no human-blocking work. Drop these from the dashboard.
        if (bullet.toLowerCase().startsWith('nothing')) continue;
        items.push({ slug: feature.slug, text: bullet });
      }
    }

    // Source 2: per-repo positional blocked_on. Each non-empty entry becomes
    // its own attention item, prefixed with the blocking repo's name.
    // (`human:` blockers already surfaced above.)
    for (const [repo, status] of Object.entries(feature.repoStatuses || {})) {
      const blockedOn = status?.fm?.blocked_on;
      if (!Array.isArray(blockedOn)) continue;
      for (const blocker of blockedOn) {
        const trimmed = (blocker || '').trim();
        if (!trimmed) continue;
        if (/^(nothing|none|n\/a|-)\b/i.test(trimmed)) continue;
        if (isHumanBlocker(trimmed)) continue;
        items.push({
          slug: feature.slug,
          text: `**${repo}** blocked on: ${trimmed}`,
        });
      }
    }

    // Source 3: repos resuming from a pre-pivot brief.
    for (const brief of staleBriefs(feature)) {
      items.push({
        slug: feature.slug,
        text: `**${brief.repo}** is working from a pre-pivot brief — cursor predates \`${brief.newestPivot}\` (${brief.newestPivotTs})`,
      });
    }

    // Source 4: written promises with no owed.dsl line.
    for (const promise of unsweptPromises(feature)) {
      items.push({
        slug: feature.slug,
        text: `possible unswept promise in \`${promise.folder}/${promise.filename}\` ("${promise.snippet}") — add an owed.dsl line or resolve it`,
      });
    }
  }
  return items;
}

// Row metadata (time, primary, secondary labels) for the browse list. Shared
// between the HTML browse rows and the markdown agent index, hence here in
// the domain layer rather than next to either renderer.
export function rowFor(folder, item) {
  const rawTimestamp = (typeof item.fm.at === 'string' ? item.fm.at : null) || item.ts || '';
  const time = rawTimestamp.replace('Z', '').replace('T', ' ').replace(/:\d{2}$/, '');

  switch (folder) {
    case 'log': {
      const recipients = Array.isArray(item.fm.to) ? item.fm.to.join(', ') : (item.fm.to || '');
      const sender = item.fm.from || '?';
      return {
        time,
        primary: item.fm.kind || 'log',
        secondary: `${sender}${recipients ? ` → ${recipients}` : ''}`,
      };
    }
    case 'decisions': {
      const bodyHeading = (item.body || '').match(/^#\s+(.+)$/m);
      const fallbackTitle = bodyHeading ? bodyHeading[1] : item.filename.replace(/\.md$/, '');
      return { time, primary: item.fm.title || fallbackTitle, secondary: item.fm.status || '' };
    }
    case 'digest':
      return { time, primary: 'digest', secondary: authorOf(item) };
    case 'orchestrator':
      return { time, primary: item.fm.status || 'snapshot', secondary: item.fm.trigger || 'manual' };
    case 'overview':
      return { time, primary: 'overview', secondary: `${item.fm.author || '?'} · ${item.fm.status || ''}` };
    case 'cursors': {
      const readMark = item.fm.last_checkpoint_read;
      return { time, primary: 'cursor', secondary: readMark ? `synced to ${String(readMark).slice(0, 19)}` : '' };
    }
    case 'repos':
      return { time, primary: 'status', secondary: '' };
    case 'contracts': {
      if (item.fm.variant === TOMBSTONE_VARIANTS.SKIPPED) {
        const reason = item.fm.reason ? String(item.fm.reason).slice(0, 80) : '';
        return { time, primary: `v${item.fm.version || '?'} skipped`, secondary: reason };
      }
      const breakingSuffix = String(item.fm.breaking) === 'true' ? ' · BREAKING' : '';
      return {
        time,
        primary: `v${item.fm.version || '?'}`,
        secondary: `${item.fm.author || '?'}${breakingSuffix}`,
      };
    }
    case 'tickets': {
      const title = item.fm.title || item.fm.slug || item.filename.replace(/\.md$/, '');
      const assignee = Array.isArray(item.fm.assignee) ? item.fm.assignee.join(', ') : (item.fm.assignee || '?');
      return { time, primary: title, secondary: `${item.fm.status || 'open'} · assignee: ${assignee}` };
    }
  }
  return { time, primary: item.filename, secondary: '' };
}
