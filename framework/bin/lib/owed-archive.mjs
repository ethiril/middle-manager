// Move resolved obligations out of the hot read path.
//
// `owed.dsl` is read on every /resume, and a resolved line never changes
// again — but it keeps costing tokens forever. On move-plakoya-to-ecs the
// ledger reached 18KB, 70% of it lines that had already been fulfilled or
// cancelled. That is ~3k tokens of settled history re-read every session by
// every repo.
//
// Resolved lines move to `owed.done.dsl`, which only /audit reads. The sweep is
// mechanical and runs with the index build, so it does not depend on an agent
// remembering — the same reasoning as the index itself.
//
// Safety: only lines carrying a `done:` section move, and a resolved line is
// terminal, so nothing an agent is still editing is touched. The operation is
// idempotent — if a stale write re-adds an archived line, the next build sweeps
// it again.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ARCHIVE_HEADER = [
  '# Resolved obligations, swept out of owed.dsl by the index builder.',
  '# Read by /audit only. Newest appended at the bottom; order within a sweep',
  '# preserves the order the lines had in owed.dsl.',
  '',
];

// A resolved line carries a `| done:` section. Matching the labelled section
// rather than the bare word avoids catching prose that mentions being done.
const RESOLVED = /\|\s*done:/;

function isLedgerLine(line) {
  return line.trim() && !line.trimStart().startsWith('#');
}

/**
 * Sweeps resolved lines from `<featureDir>/owed.dsl` into `owed.done.dsl`.
 * Returns the number of lines moved. Never throws — a ledger that cannot be
 * read or written is not worth failing an index build over.
 */
export async function archiveResolvedObligations(featureDir) {
  const ledgerPath = join(featureDir, 'owed.dsl');

  let text;
  try {
    text = await readFile(ledgerPath, 'utf8');
  } catch {
    return 0;
  }

  const lines = text.split('\n');
  const keep = [];
  const move = [];
  for (const line of lines) {
    if (isLedgerLine(line) && RESOLVED.test(line)) move.push(line);
    else keep.push(line);
  }
  if (!move.length) return 0;

  const archivePath = join(featureDir, 'owed.done.dsl');
  let existing = await readFile(archivePath, 'utf8').catch(() => null);
  if (existing === null) existing = ARCHIVE_HEADER.join('\n');
  if (existing && !existing.endsWith('\n')) existing += '\n';

  try {
    await writeFile(archivePath, existing + move.join('\n') + '\n');
  } catch {
    return 0;                              // leave owed.dsl intact if the archive write fails
  }

  // Collapse the blank runs the removals leave behind, but keep a trailing
  // newline so the next append starts on its own line.
  const remaining = keep.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '');
  await writeFile(ledgerPath, remaining ? remaining + '\n' : '');
  return move.length;
}
