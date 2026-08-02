// Is the lint hook actually registered on this machine?
//
// Exists because a silently-absent hook is invisible. The move-plakoya-to-ecs
// feature ran to completion with no lint at all: `setup-claude.sh` registered
// only the index hook globally, `/bootstrap` and `/join` wrote only the version
// marker, and `wire-repo.sh` — the one thing that wired lint — was never run on
// those repos. Every repo carried a current-looking version marker, so nothing
// on the read path had any reason to suspect a problem, and the artifact
// formats drifted for two days without a single write being rejected.
//
// The result of this check is rendered as a lifecycle flag at the top of
// `_index.md`, which is the first file every agent reads. Zero model tokens,
// and it clears itself the moment setup is re-run.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LINT_HOOK_SUFFIX = 'framework/bin/hook-lint.sh';

// One check per process. build-index runs on every artifact write, so the
// answer is re-derived constantly; it cannot change mid-run.
let cached;

async function readJson(path) {
  try {
    return JSON.parse((await readFile(path, 'utf8')) || '{}');
  } catch {
    return null;
  }
}

function registersLintHook(settings) {
  const events = settings?.hooks;
  if (!events || typeof events !== 'object') return false;
  return Object.values(events).some(entries =>
    Array.isArray(entries) && entries.some(entry =>
      Array.isArray(entry?.hooks) && entry.hooks.some(hook =>
        typeof hook?.command === 'string' && hook.command.endsWith(LINT_HOOK_SUFFIX))));
}

// Roster CWDs, so a machine that wired lint per-repo the old way is not
// falsely flagged. Duplicated CWDs (several identities, one checkout) collapse.
async function rosterCwds(repoRoot) {
  const text = await readFile(join(repoRoot, 'AGENTS.md'), 'utf8').catch(() => '');
  const cwds = new Set();
  for (const line of text.split('\n')) {
    const match = /^\|\s*`[a-z0-9-]+`\s*\|\s*`([^`]+)`\s*\|/.exec(line);
    if (match) cwds.add(match[1]);
  }
  return [...cwds];
}

/**
 * Resolves to null when lint is covered, or a short reason string when it is
 * not. Never throws and never flags on an unreadable settings file — a false
 * alarm on every index write would train agents to ignore the flag.
 */
export async function lintHookGap(repoRoot) {
  if (cached !== undefined) return cached;

  const globalSettings = await readJson(
    process.env.CLAUDE_SETTINGS_FILE || join(homedir(), '.claude', 'settings.json'));

  if (globalSettings === null) {
    cached = null;
    return cached;
  }
  if (registersLintHook(globalSettings)) {
    cached = null;
    return cached;
  }

  // Not global — fall back to the legacy per-repo shape before flagging.
  const uncovered = [];
  for (const cwd of await rosterCwds(repoRoot)) {
    const local = await readJson(join(cwd, '.claude', 'settings.local.json'));
    if (local === null) continue;              // checkout absent on this machine
    if (!registersLintHook(local)) uncovered.push(cwd);
  }

  cached = uncovered.length
    ? `not registered in ~/.claude/settings.json, and missing from ${uncovered.length} rostered checkout${uncovered.length === 1 ? '' : 's'}`
    : null;
  return cached;
}

// Test seam — the cache is per-process and would otherwise outlive a fixture.
export function resetLintHookGapCache() {
  cached = undefined;
}
