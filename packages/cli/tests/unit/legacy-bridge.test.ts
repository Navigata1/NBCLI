import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// The local BRIDGE is for MBF v2.0. It does not govern the current generators.
const read = (name: string) =>
  readFileSync(resolve(__dirname, '../../../..', name), 'utf8').split(/\r?\n/);
const bridge = read('BRIDGE.md');
const catalog = read('superseded/master-build-framework-v2.0/MASTER_BUILD_FRAMEWORK_v2.0.md');

it.each([
  ['How do I add payments?', 'Payments & Billing', 'MBF Category #'],
  ['How do I add authentication?', 'Authentication & Identity', 'NS Part X + MBF Category #'],
  ['What auth provider?', 'Authentication & Identity', 'MBF Category #'],
  ['How do I build RAG?', 'Agentic RAG Systems', 'MBF Category # + NS Part IV'],
  ['How do I deploy?', 'CI/CD Pipelines', 'NS Part XI + MBF Category #'],
  ['How do I set up CI/CD?', 'CI/CD Pipelines', 'MBF Category #'],
  ['How do I monitor?', 'Monitoring & Observability', 'MBF Category #'],
])('the v2.0 BRIDGE maps "%s" to %s', (question, title, target) => {
  const headings = catalog.filter((line) => line.match(/^\d+\. \*\*([^*]+)\*\*/)?.[1] === title);
  expect(headings).toHaveLength(1);
  const category = headings[0].split('.')[0];
  const routes = bridge.filter((line) => line.includes('"' + question + '"'));
  expect(routes).toHaveLength(1);
  const parts = routes[0].split('→');
  expect(parts).toHaveLength(2);
  expect(parts[1].trim()).toBe(target.replace('#', category));
});
