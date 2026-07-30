// Index builder — the *required* half of the generated-artifact pipeline.
//
// `features/<slug>/_index.md` and `globals/<project>/_index.md` are context
// infrastructure: /catch-up, /resume, /join and /global-add read them first,
// and every skill that writes feature state rebuilds them before it finishes.
// They must never be stale.
//
// The dashboard HTML is a different animal — human-facing sugar, rebuilt on
// demand by `render-dashboard.mjs` (which reuses this module so the two can't
// drift). Nothing an agent reads depends on it.

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { listDirectoryNames } from './fs-utils.mjs';
import { loadFeature } from './feature.mjs';
import { discoverProjects } from './globals.mjs';
import { renderIndex } from './render-index.mjs';
import { renderGlobalIndex } from './render-global-index.mjs';

export async function loadFeatures(featuresDir) {
  const slugs = await listDirectoryNames(featuresDir);
  return Promise.all(slugs.map(slug => loadFeature(featuresDir, slug)));
}

// Writes one `_index.md` per feature. `slug`, when given, narrows the *writes*
// to that feature — the caller still passes every loaded feature, because the
// project indexes below need each one's MISSION frontmatter.
export async function writeFeatureIndexes(features, slug) {
  const targets = slug ? features.filter(feature => feature.slug === slug) : features;
  for (const feature of targets) {
    await writeFile(join(feature.dir, '_index.md'), renderIndex(feature));
  }
  return targets.length;
}

// Project indexes — one `globals/<id>/_index.md` per project under `globals/`.
// Each lists active entries (architecture/conventions/glossary) + features that
// declared `project: <id>` in MISSION.md frontmatter.
export async function writeProjectIndexes(globalsDir, features) {
  const projects = await discoverProjects(globalsDir);
  if (!projects.length) return 0;

  const featuresByProject = new Map();
  for (const feature of features) {
    const projectId = feature.mission?.fm?.project;
    if (!projectId) continue;
    if (!featuresByProject.has(projectId)) featuresByProject.set(projectId, []);
    featuresByProject.get(projectId).push(feature);
  }

  for (const project of projects) {
    const linked = featuresByProject.get(project.id) || [];
    await writeFile(join(project.dir, '_index.md'), renderGlobalIndex(project, linked));
  }

  return projects.length;
}

// One-call path for callers that don't need the loaded features afterwards
// (the CLI and the hook). Returns what was written, for the log line.
export async function buildIndexes({ featuresDir, globalsDir, slug }) {
  const features = await loadFeatures(featuresDir);

  if (slug && !features.some(feature => feature.slug === slug)) {
    throw new Error(`No feature folder at ${join(featuresDir, slug)}`);
  }

  const featureCount = await writeFeatureIndexes(features, slug);
  const projectCount = await writeProjectIndexes(globalsDir, features);

  return { features, featureCount, projectCount };
}
