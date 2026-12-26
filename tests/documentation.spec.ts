import { expect, test } from '@playwright/test';

test('the overview links to all four guides', async ({ page }) => {
  for (const title of ['CLI', 'Configuration', 'Anchors', 'SSAP']) {
    await page.goto('/');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('North Star Build');
    await main.getByRole('link', { name: title, exact: true }).click();
    await expect(page).toHaveURL('/' + title.toLowerCase() + '/');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(title);
  }
  await page.goto('/configuration/');
  await page.getByRole('link', { name: 'manual handoff', exact: true }).click();
  await expect(page).toHaveURL('/cli/#hand-a-decision-to-another-reader');
  await expect(page.locator('#hand-a-decision-to-another-reader')).toBeInViewport();
});

test('the narrow sidebar opens the CLI handoff instructions', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.locator('#starlight__sidebar').getByRole('link', { name: 'CLI', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('CLI');
  await expect(page.getByRole('main')).toContainText('manual TruthStar exercise');
  const width = await page.locator('html').evaluate((root) => root.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);
});

test('a reader can find the CLI via the local search index', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Search' }).click();
  const search = page.getByRole('dialog');
  await search.getByRole('textbox').fill('truthstar');
  const result = search.locator('a[href*="/cli/"]').first();
  await expect(result).toBeVisible({ timeout: 10_000 });
  await result.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('CLI');
  await expect(page.getByRole('main')).toContainText('manual TruthStar exercise');
});
