import { Command } from 'commander';
import { loadEffectivePolicy, PolicyLoadError } from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';
import { DEFAULT_TOOLS } from '../generators/registry';
import { gatherPreview, renderPreview, type Verdict } from '../utils/preview';
import { emitJson } from '../utils/output';
import { log } from '../utils/logger';
import { printMini } from '../utils/banner';

/**
 * `nsb preview` — a read-only, model-free resolution of the current project:
 * resolved config, hook profile, tools, MCP/auth posture, the exact files a
 * regenerate would write, and a ready/warning/blocked verdict.
 */
export const previewCommand = new Command('preview')
  .description('Preview resolved config, tools, MCP/auth, and planned writes (no model run)')
  .option('--json', 'emit only the verdict and project policy revision', false)
  .action((options) => {
    if (!options.json) printMini();
    let verdict: Verdict = 'blocked';
    let policyRevision: string | null = null;
    try {
      const root = process.cwd();
      const policy = loadEffectivePolicy(root, {
        builtInAnchors: getBuiltInAnchors(),
        requireProjectPolicy: true,
      });
      if (!policy.config || !policy.policyRevision) throw new PolicyLoadError('unavailable_policy');
      const report = gatherPreview({
        root,
        config: policy.config,
        anchors: policy.instructionAnchors,
        tools: policy.config.tools?.enabled ?? DEFAULT_TOOLS,
        force: true,
      });
      if (!options.json) renderPreview(report);
      verdict = report.verdict;
      if (verdict !== 'blocked') policyRevision = policy.policyRevision;
    } catch (error) {
      if (!options.json) {
        if (error instanceof PolicyLoadError) {
          log.error(
            error.code === 'unavailable_policy'
              ? 'Missing or unreadable project policy. Check .mbf/mbf-governance.yaml and custom-anchors.yaml.'
              : 'Invalid project policy. Check .mbf/mbf-governance.yaml and custom-anchors.yaml.',
          );
        } else {
          log.error(
            'Could not render every selected tool. Check tools.enabled and the instruction generators.',
          );
        }
      }
    }
    if (options.json) emitJson({ schemaVersion: 1, verdict, policyRevision });
    if (verdict === 'blocked') process.exitCode = 1;
  });
