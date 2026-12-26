import { describe, expect, it } from 'vitest';
import { buildWorkflowPlan, validateWorkflowPlan } from '../../src/commands/workflow';

describe('buildWorkflowPlan', () => {
  it('produces bounded caps and an adversarial-verify stage', () => {
    const plan = buildWorkflowPlan('review', 'Review the diff');
    expect(plan.concurrency_cap).toBeGreaterThan(0);
    expect(plan.total_agent_cap).toBeGreaterThanOrEqual(plan.concurrency_cap);
    expect(plan.keep_plan_out_of_context).toBe(true);
    expect(plan.stages.some((s) => s.adversarial_verify)).toBe(true);
    expect(plan.stages.every((s) => s.input && s.output)).toBe(true);
  });
});

describe('validateWorkflowPlan', () => {
  const validPlan = () => buildWorkflowPlan('review', 'Review the diff');

  it('passes on a valid workflow plan', () => {
    const res = validateWorkflowPlan(validPlan());
    expect(res.valid).toBe(true);
    expect(res.errors).toHaveLength(0);
  });

  it('fails when stage 0 is missing input (and when input is blank)', () => {
    const plan = validPlan();
    const { input: _omit, ...stage0NoInput } = plan.stages[0];
    void _omit;
    const missing = validateWorkflowPlan({
      ...plan,
      stages: [stage0NoInput, ...plan.stages.slice(1)],
    });
    expect(missing.valid).toBe(false);
    expect(missing.errors.join('\n')).toContain('stages[0].input');

    const blank = validPlan();
    blank.stages[0].input = '   ';
    const blankRes = validateWorkflowPlan(blank);
    expect(blankRes.valid).toBe(false);
    expect(blankRes.errors.join('\n')).toContain('stages[0].input');
  });

  it('fails when stage 0 is missing output (and when output is blank)', () => {
    const plan = validPlan();
    const { output: _omit, ...stage0NoOutput } = plan.stages[0];
    void _omit;
    const missing = validateWorkflowPlan({
      ...plan,
      stages: [stage0NoOutput, ...plan.stages.slice(1)],
    });
    expect(missing.valid).toBe(false);
    expect(missing.errors.join('\n')).toContain('stages[0].output');

    const blank = validPlan();
    blank.stages[0].output = '';
    const blankRes = validateWorkflowPlan(blank);
    expect(blankRes.valid).toBe(false);
    expect(blankRes.errors.join('\n')).toContain('stages[0].output');
  });

  it('fails when stage 0 is missing adversarial_verify / check field', () => {
    const plan = validPlan();
    const { adversarial_verify: _omit, ...stage0NoVerify } = plan.stages[0];
    void _omit;
    const res = validateWorkflowPlan({
      ...plan,
      stages: [stage0NoVerify, ...plan.stages.slice(1)],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.join('\n')).toContain('stages[0].adversarial_verify');
  });

  it('fails when no stage enables adversarial_verify or a check gate', () => {
    const plan = validPlan();
    plan.stages.forEach((s) => {
      s.adversarial_verify = false;
    });
    const res = validateWorkflowPlan(plan);
    expect(res.valid).toBe(false);
    expect(res.errors.join('\n')).toContain('at least one stage');
  });

  it('accepts handoff arrays and explicit checks in place of the generated fields', () => {
    const plan = validPlan();
    const stage = {
      id: 'review',
      description: 'Check every finding',
      parallel: false,
      inputs: ['diff', 'findings'],
      outputs: ['decision'],
    };
    for (const gate of [{ check: 'Inspect the diff' }, { verification: 'Review the evidence' }]) {
      expect(validateWorkflowPlan({ ...plan, stages: [{ ...stage, ...gate }] }).valid).toBe(true);
    }
  });

  it('rejects each malformed supplied field even when a valid alternative is present', () => {
    for (const malformed of [
      { input: ' ', inputs: ['diff'] },
      { output: null, outputs: ['decision'] },
      { inputs: [] },
      { outputs: ['decision', ''] },
      { adversarial_verify: 'false', check: 'review' },
      { adversarial_verify: null, verification: 'review' },
      { check: ' ' },
      { verification: false },
    ]) {
      const plan = validPlan();
      Object.assign(plan.stages[0], malformed);
      const result = validateWorkflowPlan(plan);
      expect(result.valid, JSON.stringify(malformed)).toBe(false);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain('stages[0].');
    }
  });

  it('fails when keep_plan_out_of_context is missing or non-boolean', () => {
    const plan = validPlan();
    const { keep_plan_out_of_context: _omit, ...withoutFlag } = plan;
    void _omit;
    const res = validateWorkflowPlan(withoutFlag);
    expect(res.valid).toBe(false);
    expect(res.errors.join('\n')).toContain('keep_plan_out_of_context');
  });

  it('fails when duplicate stage IDs are present', () => {
    const plan = validPlan();
    plan.stages[1].id = plan.stages[0].id;
    const res = validateWorkflowPlan(plan);
    expect(res.valid).toBe(false);
    expect(res.errors.join('\n')).toContain('duplicate stage id');
  });

  it('fails when stage description is blank', () => {
    const plan = validPlan();
    plan.stages[0].description = '   ';
    const res = validateWorkflowPlan(plan);
    expect(res.valid).toBe(false);
    expect(res.errors.join('\n')).toContain('stages[0].description');
  });
});
