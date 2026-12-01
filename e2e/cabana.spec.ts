import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, expect } from './fixtures.ts';
import { exampleAnimalFiles } from '../apps/cabana/src/lib/__tests__/example-project.ts';

/** CaBaNA opens an animal project through a folder input and resolves each session's inputs. */
test('CaBaNA: the example project opens and its inputs resolve', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'cabana-example-'));
  try {
    const animal = join(root, 'mouse1');
    for (const [path, bytes] of await exampleAnimalFiles()) {
      mkdirSync(dirname(join(animal, path)), { recursive: true });
      writeFileSync(join(animal, path), bytes);
    }
    await page.addInitScript(() => {
      delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });
    await page.goto('CaBaNA/');
    await page.getByTestId('project-folder-input').setInputFiles(animal);
    await expect(page.getByTestId('project-name')).toHaveText('mouse1');
    const rows = page.getByTestId('session-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('cadecon ok');
    await expect(rows.nth(0)).toContainText('ok');
    await expect(rows.nth(1)).toContainText('cala ok');
    await expect(rows.nth(1)).toContainText('missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
