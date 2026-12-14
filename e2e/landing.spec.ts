import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';

interface AppEntry {
  displayName: string;
  hidden: boolean;
  aside: boolean;
  status: string;
}

/**
 * The apps combine-dist publishes, read the same way it reads them
 * (apps/<name>/package.json `calab` block, `_template` excluded), so a new app
 * is covered without editing this spec.
 */
function publishedApps(): AppEntry[] {
  const appsDir = resolve(import.meta.dirname, '../apps');
  return readdirSync(appsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== '_template')
    .flatMap((d) => {
      try {
        const pkg = JSON.parse(readFileSync(join(appsDir, d.name, 'package.json'), 'utf-8'));
        if (pkg.calab?.displayName == null) return [];
        return [
          {
            displayName: pkg.calab.displayName,
            hidden: pkg.calab.hidden === true,
            aside: pkg.calab.aside === true,
            status: pkg.calab.status ?? 'coming-soon',
          },
        ];
      } catch {
        return [];
      }
    });
}

const apps = publishedApps();
const listed = apps.filter((a) => !a.hidden);
// Released apps get a card linking to the app, or a link in the Data sharing
// panel if `aside`; coming-soon apps are listed under "In development" with no link.
const released = listed.filter((a) => a.status !== 'coming-soon');
const carded = released.filter((a) => !a.aside);
const aside = released.filter((a) => a.aside);

/** The link that opens `app` from the landing page: its card, or its panel button. */
function appLink(page: Page, app: AppEntry): Locator {
  return app.aside
    ? page.getByRole('complementary', { name: 'Data sharing' }).getByRole('link', {
        name: `Open ${app.displayName}`,
      })
    : page.getByRole('link').filter({
        has: page.getByRole('heading', { level: 3, name: app.displayName, exact: true }),
      });
}
const upcoming = listed.filter((a) => a.status === 'coming-soon');

test('landing page links every released app, and none of the coming-soon or hidden ones', async ({
  page,
}) => {
  await page.goto('./');
  await expect(page).toHaveTitle('CaLab');
  await expect(page.getByRole('heading', { level: 1, name: /^CaLab/ })).toBeVisible();

  // Each app card is a link wrapping the app's h3, inside a stage section.
  const cards = page.getByRole('link').filter({ has: page.getByRole('heading') });
  await expect(cards).toHaveCount(carded.length);
  for (const app of released) {
    await expect(appLink(page, app)).toHaveAttribute('href', `${app.displayName}/`);
  }
  if (aside.length === 0) {
    await expect(page.getByRole('complementary', { name: 'Data sharing' })).toHaveCount(0);
  }
  // Coming-soon apps are named under "In development" but link nowhere.
  for (const app of upcoming) {
    const heading = page.getByRole('heading', { level: 3, name: app.displayName, exact: true });
    await expect(heading).toBeVisible();
    await expect(page.getByRole('link').filter({ has: heading })).toHaveCount(0);
    await expect(page.locator(`a[href="${app.displayName}/"]`)).toHaveCount(0);
  }
  for (const app of apps.filter((a) => a.hidden)) {
    await expect(page.getByRole('heading', { name: app.displayName, exact: true })).toHaveCount(0);
  }
});

test('a card details button expands and collapses its feature list', async ({ page }) => {
  await page.goto('./');
  const toggle = page.getByRole('button', { name: /^Details about / }).first();
  test.skip((await toggle.count()) === 0, 'no released app lists features');
  const panel = page.locator(`#${await toggle.getAttribute('aria-controls')}`);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
});

for (const app of released) {
  test(`landing card opens ${app.displayName}`, async ({ page }) => {
    await page.goto('./');
    await appLink(page, app).click();
    await expect(page).toHaveURL(new RegExp(`/CaLab/${app.displayName}/$`));
    await expect(page).toHaveTitle(new RegExp(app.displayName));
    // The app's bundle loaded and mounted something into #root.
    await expect(page.locator('#root > *').first()).toBeVisible();

    // The header's Back to CaLab link leads back to the landing page.
    await page.getByRole('link', { name: 'Back to CaLab' }).click();
    await expect(page).toHaveURL(/\/CaLab\/$/);
    await expect(page.getByRole('heading', { level: 1, name: /^CaLab/ })).toBeVisible();
  });
}

test('apps.json is served and lists the same apps as the landing page', async ({ page }) => {
  await page.goto('./');
  // Fetched from the page so the fixture's same-origin status check applies.
  const manifest = await page.evaluate(async () => {
    const res = await fetch('apps.json');
    return { status: res.status, type: res.headers.get('content-type'), body: await res.json() };
  });
  expect(manifest.status).toBe(200);
  expect(manifest.type).toContain('application/json');
  expect(manifest.body.manifest_version).toBe(1);
  expect(typeof manifest.body.release).toBe('string');
  expect(Number.isNaN(Date.parse(manifest.body.generated_at))).toBe(false);

  const entries: { displayName: string; path: string; status: string }[] = manifest.body.apps;
  const asideNames = new Set(aside.map((a) => a.displayName));
  const linked = entries.filter(
    (e) => e.status !== 'coming-soon' && !asideNames.has(e.displayName),
  );
  const cards = page.getByRole('link').filter({ has: page.getByRole('heading') });
  const cardHrefs = await cards.evaluateAll((els) => els.map((el) => el.getAttribute('href')));
  const cardNames = await cards.getByRole('heading').allTextContents();
  // Same released apps, in the same order as the cards.
  expect(linked.map((e) => `${e.path}/`)).toEqual(cardHrefs);
  expect(linked.map((e) => e.displayName)).toEqual(cardNames);
  expect(entries.map((e) => e.displayName).sort()).toEqual(listed.map((a) => a.displayName).sort());
});
