import { describe, expect, it } from 'vitest';
import { evaluateChange, matchAnchors } from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';

const anchors = getBuiltInAnchors();
const ids = (content: string) => matchAnchors(anchors, [{ path: 'f.sh', content }]).map((m) => m.id);
const verdict = (content: string) => evaluateChange(matchAnchors(anchors, [{ path: 'f.sh', content }]), 'strict').verdict;

describe('NBB hard-stop anchors (HARD_STOPS Tier 5/4 -> enforced)', () => {
  it('blocks destructive commands (incl. rm flag-order / long-flag / no-preserve-root variants)', () => {
    expect(verdict('terraform destroy -auto-approve')).toBe('block');
    expect(verdict('DROP DATABASE prod;')).toBe('block');
    expect(verdict('git push --force origin main')).toBe('block');
    expect(verdict('prisma db push --force-reset')).toBe('block');
    for (const rm of ['rm -rf /', 'rm -fr /', 'rm -f -r /', 'rm --recursive --force /', 'rm -rf --no-preserve-root /', 'rm -rf ~']) {
      expect(verdict(rm), rm).toBe('block');
    }
  });

  it('does NOT hard-stop ordinary commands (precision)', () => {
    expect(ids('terraform plan')).not.toContain('destroy_infra');
    expect(ids('git push origin main')).not.toContain('force_push');
    for (const rm of ['rm -rf ./build', 'rm -rf node_modules', 'rm -rf "$TMPDIR"']) {
      expect(ids(rm), rm).not.toContain('rm_rf_root');
    }
  });

  it('exposes hard_stops (bash_or_exec) and control_plane categories', () => {
    expect(Object.keys(anchors)).toContain('hard_stops');
    expect(Object.keys(anchors)).toContain('control_plane');
    for (const rule of anchors.hard_stops) {
      expect(rule.surface).toBe('bash_or_exec');
    }
    for (const rule of anchors.control_plane) {
      expect(rule.surface).toBe('control_plane');
      expect(rule.enforce).toBe(true);
    }
  });

  it('does NOT self-block Markdown instruction files mentioning hard-stop commands', () => {
    const mdContent = 'HARD STOPS: terraform destroy, DROP DATABASE, --force-reset, rm -rf /, git push --force, git clean -fdx';
    for (const docPath of ['CLAUDE.md', 'AGENTS.md', '.claude/skills/north-star-build/SKILL.md', 'HARD_STOPS.md']) {
      const m = matchAnchors(anchors, [{ path: docPath, content: mdContent }]);
      expect(m.filter((x) => x.source === 'hard_stops'), docPath).toHaveLength(0);
      expect(evaluateChange(m, 'strict').verdict, docPath).not.toBe('block');
    }
  });

  it('blocks live Bash hard-stop invocations', () => {
    const m = matchAnchors(anchors, [{ path: '<bash>', content: 'terraform destroy -auto-approve', kind: 'bash' }]);
    expect(evaluateChange(m, 'standard').verdict).toBe('block');
  });

  it('blocks control-plane edits (.mbf/**, .claude/settings*.json, .git/hooks/**, .cursor/rules/**, .mbf/ledger/**)', () => {
    const protectedPaths = [
      '.mbf/mbf-governance.yaml',
      '.mbf/custom-anchors.yaml',
      '.mbf/ledger/runs.jsonl',
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.git/hooks/pre-commit',
      '.cursor/rules/mbf.mdc',
    ];
    for (const p of protectedPaths) {
      const m = matchAnchors(anchors, [{ path: p, content: '{}' }]);
      expect(evaluateChange(m, 'standard').verdict, p).toBe('block');
      expect(evaluateChange(m, 'strict').verdict, p).toBe('block');
    }
  });
});
