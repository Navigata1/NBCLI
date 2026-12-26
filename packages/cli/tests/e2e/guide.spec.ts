import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const cli = resolve(__dirname, '../../dist/cli.js');
const root = resolve(__dirname, '../../../..');

// Consult only the help of known commands. Never run an example extracted from Markdown.
it.skipIf(!existsSync(cli))(
  'checks the guide and quick start against each command’s own help',
  () => {
    const actions = new Map([
      ['hooks', 'status'],
      ['skill', 'eval'],
      ['workflow', 'show'],
    ]);
    const commands = [
      'init',
      'preview',
      'check',
      'update',
      'doctor',
      'validate',
      'model-route',
      'budget',
      ...actions.keys(),
    ];
    const docs = [
      'apps/docs/src/content/docs/cli.mdx',
      'apps/docs/src/content/docs/configuration.mdx',
      'QUICK_START.md',
    ]
      .map((file) => readFileSync(resolve(root, file), 'utf8'))
      .join('\n');
    const help = new Map<string, string>();
    const seen = new Set<string>();
    const unknown: string[] = [];
    for (const [, command, tail] of docs.matchAll(/(?:^|`)nsb ([a-z-]+)([^`\n]*)/gm)) {
      if (command === '--help') continue;
      expect(commands).toContain(command);
      if (!help.has(command)) {
        help.set(
          command,
          execFileSync(process.execPath, [cli, command, '--help'], {
            encoding: 'utf8',
            timeout: 10000,
          }),
        );
      }
      const usage = help.get(command)!;
      const args = tail.split('#')[0].trim();
      const action = actions.get(command);
      if (action && args !== '--help') {
        expect(args).toBe(action);
        expect(usage.split(/\s+/)).toContain(action);
        seen.add(command);
      }
      const options = new Set(usage.match(/--[a-z][a-z-]*/g) ?? []);
      for (const flag of args.match(/--[a-z][a-z-]*/g) ?? []) {
        if (!options.has(flag)) unknown.push(command + ' ' + flag);
      }
    }
    expect([...help.keys()].sort()).toEqual(commands.sort());
    expect(seen).toEqual(new Set(actions.keys()));
    expect(unknown).toEqual([]);
  },
  30000,
);
