import { accessSync, constants, lstatSync, readFileSync, type Stats } from 'fs';
import path from 'path';
import { DEFAULT_TOOLS, getGenerator, resolveOutPath } from '../generators/registry';
import { hasIntactStamp } from './generate';
import { log } from './logger';
import type { GovernanceConfig } from '@nsb/core';

export const configuredTools = (config: GovernanceConfig) => config.tools?.enabled ?? DEFAULT_TOOLS;

const isSingleFile = (stat: Stats) => stat.isFile() && stat.nlink === 1;

function readablePage(root: string): boolean {
  const page = path.join(root, 'TRUTHSTAR.md');
  try {
    const stat = lstatSync(page);
    if (!isSingleFile(stat) || stat.size === 0) return false;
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
  if (enabled === undefined || enabled === false) return;
  if (enabled !== true) return 'tools.truthstar must be a boolean.';
  const selected = config.tools?.enabled;
  if ((selected !== undefined && (!Array.isArray(selected) || !selected.length)) || !tools.length)
    return 'TruthStar requires a nonempty tools.enabled list or the default tools.';
  if (!readablePage(root))
    return 'TruthStar requires a nonempty, readable TRUTHSTAR.md file at the project root (no links).';
  try {
    return checkDestinations(root, tools);
  } catch {
    return 'Unable to verify the selected TruthStar output paths. Check file access.';
  }
}

/** Stop actual writes and drift checks before touching any destination. */
export function guardTruthStar(root: string, config: GovernanceConfig, tools: string[]): boolean {
  const issue = truthStarIssue(root, config, tools);
  if (!issue) return true;
  log.error(issue);
  process.exitCode = 1;
  return false;
}

// Opting in must not silently replace handwritten project instructions, even on update.
function checkDestinations(root: string, tools: string[]): string | undefined {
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
    if (!outputs.has(file)) {
      if (!isSingleFile(stat)) return `Expected a regular, unlinked ${path.relative(root, file)}.`;
    } else if (!isSingleFile(stat) || !hasIntactStamp(readFileSync(file, 'utf8'))) {
      return `Preserve local instructions in ${path.relative(root, file)}. Reconcile them or exclude this output before opting in.`;
    }
  }
}
