import { describe, expect, it } from 'vitest';
import { parseHookPayload } from '../../src/commands/check';

describe('PreToolUse target validation', () => {
  it('rejects parseable objects with absent or malformed targets', () => {
    for (const payload of [
      {},
      { tool_input: [] },
      { tool_name: 'Write', tool_input: { file_path: 'file' } },
      { tool_name: 'Write', tool_input: { file_path: 7, content: 'x' } },
      { tool_name: 'Write', tool_input: { file_path: ' ', content: 'x' } },
      { tool_name: 'Write', tool_input: { file_path: 'file', content: 1 } },
      { tool_name: 'Write', tool_input: { file_path: 'file', command: 'echo hello' } },
      { tool_name: 'MultiEdit', tool_input: { file_path: 'file', edits: [null] } },
      { tool_name: 'Bash', tool_input: { command: '  ' } },
      { tool_name: 'Bash', tool_input: { file_path: 'file' } },
    ]) {
      expect(parseHookPayload(JSON.stringify(payload)).parseFailed, JSON.stringify(payload)).toBe(
        true,
      );
    }
  });

  it('permits a legitimate edit that removes text', () => {
    const edit = { tool_name: 'Edit', tool_input: { file_path: 'file', new_string: '' } };
    expect(parseHookPayload(JSON.stringify(edit)).parseFailed).toBe(false);
  });
});
