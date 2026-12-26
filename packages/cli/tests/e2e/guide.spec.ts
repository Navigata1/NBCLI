import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const cli = resolve(__dirname, '../../dist/cli.js');
const guides = resolve(__dirname, '../../../../apps/docs/src/content/docs');

// Read only the flag names from examples. Never execute text extracted from a guide.
it.skipIf(!existsSync(cli))(
  'advertises the documented options on the right subcommand',
  () => {
    const named = ['init', 'preview', 'check', 'hooks', 'update', 'doctor', 'validate'];
    const docs = ['cli.mdx', 'configuration.mdx']
      .map((file) => readFileSync(resolve(guides, file), 'utf8'))
      .join('\n');
    const flags = new Map<string, Set<string>>();
    const unknown: string[] = [];
    for (const [, command, args] of docs.matchAll(/(?:^|`)nsb ([a-z-]+)([^`\n]*)/gm)) {
      if (command === '--help') continue;
      expect(named).toContain(command);
      const options = args.match(/--[a-z][a-z-]*/g) ?? [];
      if (!options.length) continue;
      if (!flags.has(command)) {
        const help = execFileSync(process.execPath, [cli, command, '--help'], {
          encoding: 'utf8',
          timeout: 10000,
        });
        flags.set(command, new Set(help.match(/--[a-z][a-z-]*/g) ?? []));
      }
      for (const flag of options) {
        if (!flags.get(command)?.has(flag)) unknown.push(command + ' ' + flag);
      }
    }
    expect([...flags.keys()]).toEqual(
      expect.arrayContaining(['init', 'preview', 'check', 'update', 'hooks']),
    );
    expect(unknown).toEqual([]);
  },
  30000,
);
