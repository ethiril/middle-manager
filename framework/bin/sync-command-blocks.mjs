#!/usr/bin/env node
// Stamp the canonical shared blocks from `framework/command-blocks.md` into the
// slash-command files, between `<!-- shared:<name> -->` markers.
//
// The format note and the version skip-rule have to say the same thing in every
// command that carries them. Hand-maintained, they don't: a FRAMEWORK_VERSION
// bump updated three of five copies, leaving two commands asserting "you are at
// the current version, use the note below" above a description of the previous
// version's formats. A stale copy is worse than no copy, because the skip rule
// makes it authoritative.
//
//   node framework/bin/sync-command-blocks.mjs           # rewrite drifted blocks
//   node framework/bin/sync-command-blocks.mjs --check    # exit 1 if any drifted
//   node framework/bin/sync-command-blocks.mjs -q         # no stdout

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const FRAMEWORK_DIR = join(REPO_ROOT, 'framework');
const COMMANDS_DIR = join(FRAMEWORK_DIR, 'commands');
const BLOCKS_FILE = join(FRAMEWORK_DIR, 'command-blocks.md');
const WIRE_REPO = join(FRAMEWORK_DIR, 'bin', 'wire-repo.py');
const README = join(FRAMEWORK_DIR, 'README.md');

// `FRAMEWORK_VERSION` lives in wire-repo.py (it writes the per-repo marker) and
// is restated in README §7 for readers. Disagreement between them is itself a
// drift bug, so fail loudly rather than silently picking one.
async function resolveVersion() {
  const wire = await readFile(WIRE_REPO, 'utf8');
  const fromWire = /^FRAMEWORK_VERSION\s*=\s*(\d+)/m.exec(wire)?.[1];
  if (!fromWire) throw new Error(`no FRAMEWORK_VERSION in ${WIRE_REPO}`);

  const readme = await readFile(README, 'utf8');
  const fromReadme = /`FRAMEWORK_VERSION\s*=\s*(\d+)`/.exec(readme)?.[1];
  if (fromReadme && fromReadme !== fromWire) {
    throw new Error(
      `FRAMEWORK_VERSION disagrees: wire-repo.py says ${fromWire}, README §7 says ${fromReadme}. `
      + 'Fix both before syncing — the skip rule keys on this number.');
  }
  return fromWire;
}

async function loadBlocks(version) {
  const text = await readFile(BLOCKS_FILE, 'utf8');
  const blocks = new Map();
  const re = /<!--\s*block:\s*([a-z0-9-]+)\s*-->\n([\s\S]*?)\n<!--\s*endblock\s*-->/g;
  for (const [, name, body] of text.matchAll(re)) {
    blocks.set(name, body.replaceAll('{{VERSION}}', version));
  }
  if (!blocks.size) throw new Error(`no blocks found in ${BLOCKS_FILE}`);
  return blocks;
}

function applyBlocks(text, blocks, filename, problems) {
  const re = /(<!--\s*shared:([a-z0-9-]+)\s*-->\n)([\s\S]*?)(\n<!--\s*\/shared:\2\s*-->)/g;
  let changed = false;
  const next = text.replace(re, (whole, open, name, current, close) => {
    const canonical = blocks.get(name);
    if (canonical === undefined) {
      problems.push(`${filename}: unknown shared block "${name}"`);
      return whole;
    }
    if (current === canonical) return whole;
    changed = true;
    return open + canonical + close;
  });
  return { next, changed };
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const quiet = args.includes('-q') || args.includes('--quiet');
  const log = (...a) => { if (!quiet) console.log(...a); };

  const version = await resolveVersion();
  const blocks = await loadBlocks(version);

  const files = (await readdir(COMMANDS_DIR)).filter(f => f.endsWith('.md')).sort();
  const problems = [];
  const drifted = [];
  let stamped = 0;

  for (const filename of files) {
    const path = join(COMMANDS_DIR, filename);
    const text = await readFile(path, 'utf8');
    if (!text.includes('<!-- shared:')) continue;
    stamped++;

    const { next, changed } = applyBlocks(text, blocks, filename, problems);
    if (!changed) continue;
    drifted.push(filename);
    if (!check) await writeFile(path, next);
  }

  if (problems.length) {
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(2);
  }

  if (check) {
    if (drifted.length) {
      console.error(`command blocks OUT OF SYNC in ${drifted.length} file(s): ${drifted.join(', ')}`);
      console.error('Run: node framework/bin/sync-command-blocks.mjs');
      process.exit(1);
    }
    log(`command blocks in sync (v${version}, ${stamped} file${stamped === 1 ? '' : 's'})`);
    return;
  }

  log(drifted.length
    ? `Synced ${drifted.length} file(s) to v${version}: ${drifted.join(', ')}`
    : `Already in sync (v${version}, ${stamped} file${stamped === 1 ? '' : 's'})`);
}

main().catch(err => {
  console.error(err.message);
  process.exit(2);
});
