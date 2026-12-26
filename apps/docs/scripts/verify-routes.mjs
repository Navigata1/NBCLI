// An Astro build can succeed with nothing but 404.html. Check the routes readers use.
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { strict as assert } from 'node:assert';

const routes = [
  ['/', 'North Star Build'],
  ['/cli/', 'CLI'],
  ['/configuration/', 'Configuration'],
  ['/anchors/', 'Anchors'],
  ['/ssap/', 'SSAP'],
];

for (const [route, heading] of routes) {
  const page = new URL('../dist' + route + 'index.html', import.meta.url);
  const html = readFileSync(page, 'utf8');
  const h1 = html
    .match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
    ?.replace(/<[^>]*>/g, '')
    .trim();
  assert.equal(h1, heading, 'Unexpected page at ' + route);
  assert.match(html, /<main\b[^>]*\bdata-pagefind-body\b/, 'Missing search body at ' + route);
}

const manifest = new URL('../dist/pagefind/pagefind-entry.json', import.meta.url);
const index = JSON.parse(readFileSync(manifest, 'utf8'));
assert.ok(index.languages?.en?.page_count >= routes.length, 'Incomplete English search index');
