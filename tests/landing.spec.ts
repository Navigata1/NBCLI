import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:4392' });

const read = (file: string) => readFileSync(resolve(__dirname, '..', file), 'utf8');
const guide = read('apps/docs/src/content/docs/cli.mdx');
const router = read('vendor/nbb/bootstrap/NBB_CORE.md');

for (const width of [375, 1280]) {
  test(`a reader can preview and recheck a handoff at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (entry) => {
      if (entry.type() === 'error') errors.push(entry.text());
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page).toHaveTitle('North Star Build · NBCLI');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('North Star Build');
    const start = page.getByRole('link', { name: 'Preview the setup' });
    await start.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/#preview');
    const snippet = page.locator('#preview pre code');
    const command = await snippet.innerText();
    expect(await snippet.textContent()).toBe(command);
    expect(command).toMatch(/^nsb init --dry-run /);
    expect(guide.split(/\r?\n/)).toContain(command);
    await page.getByRole('link', { name: 'See a handoff' }).click();
    await expect(page).toHaveURL('/#handoff');
    const example = page.locator('#handoff');
    await expect(example.getByRole('listitem')).toHaveCount(4);
    const route = router.match(/\| add payments \| MBF Category (\d+)\b/);
    expect(route).not.toBeNull();
    await expect(example).toContainText('Payments & Billing is ' + route?.[1]);
    const answer = example.locator('details p');
    await expect(answer).toBeHidden();
    await example.locator('summary').click();
    await expect(answer).toContainText('Publication stays on hold');
    await expect(answer).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the build guide' })).toHaveAttribute(
      'href',
      'https://github.com/Navigata1/NBCLI/blob/main/README_REPO.md#develop',
    );
    await expect(page.getByRole('link', { name: 'Browse NBB routes' })).toHaveAttribute(
      'href',
      'https://github.com/Navigata1/NBB/blob/main/BRIDGE.md',
    );
    expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    expect(errors).toEqual([]);
  });
}
