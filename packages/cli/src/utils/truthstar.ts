import { accessSync, constants, lstatSync, readFileSync, type Stats } from 'fs';
import path from 'path';
import { configuredTools, getGenerator, resolveOutPath } from '../generators/registry';
import { SKILL_PREAMBLE } from '../generators/skill-md';
import { hasIntactStamp } from './generate';
import { log } from './logger';
import type { GovernanceConfig } from '@nsb/core';

const isUnlinkedFile = (stat: Stats) => stat.isFile() && stat.nlink === 1;

function hasReadableUnlinkedPage(root: string): boolean {
  const page = path.join(root, 'TRUTHSTAR.md');
  try {
    const stat = lstatSync(page);
    if (!isUnlinkedFile(stat) || stat.size === 0) return false;
    accessSync(page, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** Preflight the project-owned page, selected instructions and governance files together. */
export function truthStarIssue(
  root: string,
  config: GovernanceConfig,
  tools: string[],
): string | undefined {
  const enabled = config.tools?.truthstar;
  const selected = configuredTools(config);
  if (!selected.length || !tools.length)
    return 'BLOCKED — Select at least one tool in tools.enabled or omit it for defaults.';
  if ([...selected, ...tools].some((name) => !getGenerator(name)))
    return 'BLOCKED — Unknown tool in tools.enabled or the requested selection.';
  if (enabled === undefined || enabled === false) return;
  if (enabled !== true) return 'tools.truthstar must be a boolean.';
  if (!hasReadableUnlinkedPage(root))
    return 'TruthStar requires a nonempty, readable TRUTHSTAR.md file at the project root (no links).';
  return checkDestinations(root, tools);
}

/** Stop actual writes and drift checks before touching any destination. */
export function guardTruthStar(
  root: string,
  config: GovernanceConfig,
  tools: string[],
  legacySkill?: string,
): boolean {
  const issue =
    truthStarIssue(root, config, tools) ??
    (legacySkill === undefined ? undefined : checkDestinations(root, ['skill'], legacySkill));
  if (!issue) return true;
  log.error(issue);
  process.exitCode = 1;
  return false;
}

// Opting in must not silently replace handwritten project instructions, even on update.
function checkDestinations(
  root: string,
  tools: string[],
  legacySkill?: string,
): string | undefined {
  try {
    return destinationIssue(root, tools, legacySkill);
  } catch {
    return 'Unable to verify the selected instruction paths. Check file access.';
  }
}

function destinationIssue(root: string, tools: string[], legacySkill?: string): string | undefined {
  const outputs = new Set<string>();
  for (const tool of tools) {
    const generator = getGenerator(tool);
    if (!generator) return 'Unknown tool selected for TruthStar instruction generation.';
    outputs.add(resolveOutPath(root, generator));
  }
  const governance = ['mbf-governance.yaml', 'anchors.yaml', 'custom-anchors.yaml'].map((name) =>
    path.join(root, '.mbf', name),
  );
  for (const file of [...outputs, ...governance]) {
    let folder = root;
    for (const part of path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean)) {
      folder = path.join(folder, part);
      const stat = lstatSync(folder, { throwIfNoEntry: false });
      if (!stat) break;
      if (!stat.isDirectory())
        return `Expected a real output directory at ${path.relative(root, folder)}.`;
    }
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    const relative = path.relative(root, file);
    if (!isUnlinkedFile(stat)) return `Expected a regular, unlinked file at ${relative}.`;
    if (!outputs.has(file)) continue;
    const current = readFileSync(file, 'utf8');
    // A standalone legacy skill has no stamp. Preserve a changed body before replacing it.
    const legacy =
      legacySkill !== undefined &&
      current.startsWith(SKILL_PREAMBLE) &&
      !current.includes('<!-- nbcli-generated');
    if (!legacy && !hasIntactStamp(current)) {
      return `Preserve local instructions in ${relative}. Move the edited or unstamped file to a safe backup and compare it with regenerated output before adopting it.`;
    }
  }
}
