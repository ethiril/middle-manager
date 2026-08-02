#!/usr/bin/env node
// Rebuild the agent-facing indexes — `features/<slug>/_index.md` and
// `globals/<project>/_index.md`. Zero deps, no LLM, no HTML.
//
// This is the cheap, mandatory artifact: every skill that writes feature state
// ends by running it, and the PostToolUse hook runs it again as a safety net.
// For the human-facing dashboard, run `render-dashboard.mjs` (or /dashboard).
//
//   node framework/bin/build-index.mjs              # every feature + project
//   node framework/bin/build-index.mjs <slug>       # one feature + projects
//   node framework/bin/build-index.mjs <slug> -q    # no stdout (hook use)

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildIndexes } from './lib/build-indexes.mjs';

// Script lives at <repo-root>/framework/bin/build-index.mjs.
const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

async function main() {
  const args = process.argv.slice(2);
  const quiet = args.includes('-q') || args.includes('--quiet');
  const slug = args.find(arg => !arg.startsWith('-')) || null;

  const { featureCount, projectCount } = await buildIndexes({
    featuresDir: join(REPO_ROOT, 'features'),
    globalsDir: join(REPO_ROOT, 'globals'),
    repoRoot: REPO_ROOT,
    slug,
  });

  if (quiet) return;
  console.log(`Wrote _index.md for ${featureCount} feature${featureCount === 1 ? '' : 's'} + ${projectCount} project${projectCount === 1 ? '' : 's'}`);
}

main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
