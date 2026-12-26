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

type InstructionIssue = { name: 'Tool selection' | 'TruthStar'; message: string };

function toolSelectionIssue(config: GovernanceConfig, tools: string[]): string | undefined {
  const selected = configuredTools(config);
  if (!selected.length || !tools.length)
    return 'Select at least one tool in tools.enabled or omit it for defaults.';
  if ([...selected, ...tools].some((name) => !getGenerator(name)))
    return 'Unknown tool in tools.enabled or the requested selection.';
}

function handoffIssue(root: string, config: GovernanceConfig, tools: string[]): string | undefined {
  const enabled = config.tools?.truthstar;
  if (enabled === undefined || enabled === false) return;
  if (enabled !== true) return 'tools.truthstar must be a boolean.';
  if (!hasReadableUnlinkedPage(root))
    return 'TruthStar requires a nonempty, readable TRUTHSTAR.md file at the project root (no links).';
  return checkDestinations(root, tools);
}

/** Report invalid tool choices under the same heading, regardless of opt-in. */
export function instructionIssue(
  root: string,
  config: GovernanceConfig,
  tools: string[],
): InstructionIssue | undefined {
  const selection = toolSelectionIssue(config, tools);
  if (selection) return { name: 'Tool selection', message: selection };
  const handoff = handoffIssue(root, config, tools);
  if (handoff) return { name: 'TruthStar', message: handoff };
}

/** Stop writes and drift checks before touching any destination. */
export function guardInstructions(
  root: string,
  config: GovernanceConfig,
  tools: string[],
  action: 'generate' | 'skill-add' = 'generate',
): boolean {
  const legacy = action === 'skill-add' && !config.tools?.truthstar;
  const issue =
    instructionIssue(root, config, tools)?.message ??
    (legacy ? checkDestinations(root, ['skill'], true) : undefined);
  if (!issue) return true;
  log.error('BLOCKED — ' + issue);
  process.exitCode = 1;
  return false;
}

// Opting in must not silently replace handwritten project instructions, even on update.
function checkDestinations(
  root: string,
  tools: string[],
  allowLegacySkill = false,
): string | undefined {
  try {
    return destinationIssue(root, tools, allowLegacySkill);
  } catch {
    return 'Unable to verify the selected instruction paths. Check file access.';
  }
}

function destinationIssue(
  root: string,
  tools: string[],
  allowLegacySkill: boolean,
): string | undefined {
  const outputs = new Set<string>();
  for (const tool of tools) {
    const generator = getGenerator(tool);
    if (!generator) return 'Unknown instruction generator.';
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
      allowLegacySkill &&
      current.startsWith(SKILL_PREAMBLE) &&
      !current.includes('<!-- nbcli-generated');
    if (!legacy && !hasIntactStamp(current)) {
      return `Preserve local instructions in ${relative}. Move the edited or unstamped file to a safe backup and compare it with regenerated output before adopting it.`;
    }
  }
}
