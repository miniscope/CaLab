import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect } from './fixtures.ts';
import { buildAvi, cellMovie } from '../apps/cala/src/__tests__/synth-avi.ts';

/**
 * Press Run on the setup page: opening a folder shows its sessions and the settings, and Run
 * opens the run page, which starts at once.
 */
export async function startRun(page: Page): Promise<void> {
  await page.getByTestId('run-start').click();
}

/** Show a diagnostics tab of the right-hand column: they sit in the tab row's More menu. */
export async function openMoreTab(page: Page, name: string): Promise<void> {
  await page.getByTestId('tab-more').click();
  await page.getByTestId('tab-more-menu').getByRole('menuitemradio', { name }).click();
}

/** The .npz export of the run (the run rail's Export menu), as downloaded bytes. */
export async function exportNpz(page: Page): Promise<Buffer> {
  // A second export finds the menu still open: a click on its summary would close it.
  const menu = page.getByTestId('export-menu');
  if (!(await menu.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await menu.locator('summary').click();
  }
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-npz').click(),
  ]);
  return readFileSync((await download.path())!);
}

/**
 * The `meta_json` entry of an export, as text. The archive stores every entry
 * uncompressed (`ZipStreamWriter`, method 0) and the entry is a 1-D uint8 .npy
 * of the JSON's UTF-8 bytes, so it is found by name and read past its header.
 */
export function metaText(npz: Buffer): string {
  const name = npz.indexOf('meta_json.npy');
  expect(name).toBeGreaterThan(-1);
  const magic = npz.indexOf('\x93NUMPY', name, 'latin1');
  expect(magic).toBeGreaterThan(name);
  const headerLen = npz.readUInt16LE(magic + 8);
  const header = npz.toString('latin1', magic + 10, magic + 10 + headerLen);
  const length = Number(/'shape': \((\d+),\)/.exec(header)?.[1]);
  const start = magic + 10 + headerLen;
  return npz.toString('utf8', start, start + length);
}

/** Whether the archive has an entry named `name` (a local file header carries it). */
export function hasEntry(npz: Buffer, name: string): boolean {
  return npz.indexOf(name) > -1;
}

/** The entries of a zip whose entries are stored (`ZipStreamWriter`, method 0). */
export function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    expect(buf.readUInt16LE(p + 10)).toBe(0);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out.set(name, buf.subarray(start, start + size));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Write a zip's entries (`unzip`) under `into`. */
export function extract(entries: Map<string, Buffer>, into: string): void {
  for (const [name, bytes] of entries) {
    const path = join(into, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
}

/** Without the File System Access API: each run is a zip download. */
export async function noFileSystemAccess(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as { showDirectoryPicker?: unknown; showSaveFilePicker?: unknown };
    delete w.showDirectoryPicker;
    delete w.showSaveFilePicker;
  });
}

/**
 * An animal folder `root/<day>/09_00_00/My_V4_Miniscope` per day of `days`: the 96 x 96 cell
 * movie of `frames` frames at 20 fps, with its timeStamps.csv (50 ms apart, 3 ms late from frame
 * 100 on) and the session's start time (day i at 09:00 UTC on 10 Nov 2026 + i).
 */
export function writeAnimal(root: string, days: readonly string[], frames: number): void {
  const movie = cellMovie(96, 96, frames);
  const avi = buildAvi({ width: 96, height: 96, frames, payload: (f) => movie.payload(f) });
  days.forEach((d, i) => {
    const time = join(root, d, '09_00_00');
    const scope = join(time, 'My_V4_Miniscope');
    mkdirSync(scope, { recursive: true });
    writeFileSync(join(scope, '0.avi'), avi);
    writeFileSync(join(scope, 'metaData.json'), `{"frameRate":"20FPS","framesPerFile":${frames}}`);
    const rows = Array.from({ length: frames }, (_, f) => `${f},${f * 50 + (f >= 100 ? 3 : 0)},0`);
    writeFileSync(
      join(scope, 'timeStamps.csv'),
      `Frame Number,Time Stamp (ms),Buffer Index\n${rows.join('\n')}\n`,
    );
    writeFileSync(
      join(time, 'metaData.json'),
      JSON.stringify({ recordingStartTime: { msecSinceEpoch: Date.UTC(2026, 10, 10 + i, 9) } }),
    );
  });
}
