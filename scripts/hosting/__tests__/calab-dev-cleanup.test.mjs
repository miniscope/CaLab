// Tests of scripts/hosting/calab-dev-cleanup.sh: it removes old files the build
// does not list, and nothing outside the dev folder, whatever the folder and
// `.files` hold. Run with `npm run test:hosting`.
//
// The script needs GNU `sort -z` and `comm -z`. Where the system tools lack
// `-z` (macOS), the tests use Homebrew's `gsort`/`gcomm` (and `gfind`) if they
// are installed, and are skipped otherwise.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'calab-dev-cleanup.sh');
const DAY_MS = 24 * 60 * 60 * 1000;
/** Older than the script's default KEEP_DAYS (7). */
const OLD = new Date(Date.now() - 30 * DAY_MS);

/** Whether `tool -z` reads NUL-terminated input from stdin. */
function hasZeroFlag(tool, args) {
  const r = spawnSync(tool, ['-z', ...args], { input: 'a\0', stdio: ['pipe', 'ignore', 'ignore'] });
  return r.status === 0;
}

/** Absolute path of `tool` on PATH, or null. */
function which(tool) {
  const r = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * A PATH on which `sort` and `comm` take `-z`, or `{ skip }` with the reason
 * there is none. `shimDir` receives symlinks to the g-prefixed GNU tools when
 * the system ones lack `-z`.
 */
function gnuPath(shimDir) {
  if (hasZeroFlag('sort', []) && hasZeroFlag('comm', ['-', '/dev/null'])) {
    return { path: process.env.PATH };
  }
  const gsort = which('gsort');
  const gcomm = which('gcomm');
  if (!gsort || !gcomm) {
    return {
      skip: 'needs GNU sort and comm (-z): not on PATH, and no gsort/gcomm (brew install coreutils)',
    };
  }
  symlinkSync(gsort, join(shimDir, 'sort'));
  symlinkSync(gcomm, join(shimDir, 'comm'));
  const gfind = which('gfind');
  if (gfind) symlinkSync(gfind, join(shimDir, 'find'));
  return { path: `${shimDir}${delimiter}${process.env.PATH}` };
}

const base = mkdtempSync(join(tmpdir(), 'calab-dev-cleanup-'));
const shimDir = join(base, 'bin');
mkdirSync(shimDir);
const tools = gnuPath(shimDir);
after(() => rmSync(base, { recursive: true, force: true }));

/** Writes a regular file (and its folders) with the given content and modification time. */
function writeFile(path, { content = 'x', mtime = OLD } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  utimesSync(path, mtime, mtime);
}

/** Runs the cleanup script on `root`, with the tools on `path`. */
function cleanup(root, path = tools.path) {
  return spawnSync('bash', [SCRIPT, root], {
    encoding: 'utf8',
    env: { ...process.env, PATH: path, KEEP_DAYS: '7' },
  });
}

describe('calab-dev-cleanup.sh', { skip: tools.skip ?? false }, () => {
  // The server's layout: the dev folder beside the releases it must not touch.
  const releases = join(base, 'releases');
  const root = join(releases, 'dev');
  const outsideRelease = join(releases, 'latest', 'CaTune', 'index.html');
  const outsideAbsolute = join(base, 'elsewhere', 'secret.txt');
  // Outside files that only `.files` names.
  const outsideListed = join(releases, 'latest', 'CaDecon', 'index.html');
  const outsideListedAbsolute = join(base, 'elsewhere', 'listed.txt');

  const oldUnlisted = join(root, 'CaTune', 'assets', 'index-old.js');
  const oldListed = join(root, 'CaTune', 'assets', 'index-current.js');
  const recentUnlisted = join(root, 'CaTune', 'assets', 'index-recent.js');
  const listedPage = join(root, 'CaTune', 'index.html');
  const emptiedFolderFile = join(root, 'Retired', 'assets', 'app.js');
  // Read line by line, these two paths end in `../latest/CaTune/index.html`
  // and in the absolute path of outsideAbsolute.
  const newlineRelative = join(root, 'evil\n..', 'latest', 'CaTune', 'index.html');
  const newlineAbsolute = join(root, `abs\n${outsideAbsolute}`);
  const fileLink = join(root, 'link-to-file');
  const folderLink = join(root, 'link-to-folder');

  let result;

  before(() => {
    writeFile(outsideRelease);
    writeFile(outsideAbsolute);
    writeFile(outsideListed);
    writeFile(outsideListedAbsolute);
    for (const f of [oldUnlisted, oldListed, listedPage, emptiedFolderFile]) writeFile(f);
    writeFile(recentUnlisted, { mtime: new Date() });
    writeFile(newlineRelative);
    writeFile(newlineAbsolute);
    symlinkSync(outsideRelease, fileLink);
    lutimesSync(fileLink, OLD, OLD);
    symlinkSync(join(releases, 'latest'), folderLink);
    lutimesSync(folderLink, OLD, OLD);
    writeFile(join(root, '.files'), {
      content: [
        'CaTune/assets/index-current.js',
        'CaTune/index.html',
        '../latest/CaDecon/index.html',
        'CaTune/../../latest/CaDecon/index.html',
        outsideListedAbsolute,
        '',
      ].join('\n'),
    });
    result = cleanup(root);
  });

  test('exits 0 and reports the number of files removed', () => {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /removed 4 files older than 7 days/);
  });

  test('removes old files the build does not list, and the folders left empty', () => {
    assert.equal(existsSync(oldUnlisted), false);
    assert.equal(existsSync(emptiedFolderFile), false);
    assert.equal(existsSync(join(root, 'Retired')), false);
  });

  test('keeps listed files, recent files and .files', () => {
    assert.equal(existsSync(oldListed), true);
    assert.equal(existsSync(listedPage), true);
    assert.equal(existsSync(recentUnlisted), true);
    assert.equal(existsSync(join(root, '.files')), true);
  });

  test('a newline in a path removes that file only, nothing outside the folder', () => {
    assert.equal(existsSync(newlineRelative), false);
    assert.equal(existsSync(newlineAbsolute), false);
    assert.equal(existsSync(outsideRelease), true);
    assert.equal(existsSync(outsideAbsolute), true);
  });

  test('leaves symlinks and their targets alone', () => {
    assert.equal(lstatSync(fileLink).isSymbolicLink(), true);
    assert.equal(lstatSync(folderLink).isSymbolicLink(), true);
    assert.equal(existsSync(outsideRelease), true);
  });

  test('ignores .files lines that are absolute or have a `..` segment', () => {
    assert.match(result.stderr, /ignored 3 lines/);
    assert.equal(existsSync(outsideListed), true);
    assert.equal(existsSync(outsideListedAbsolute), true);
  });

  // A folder swapped for a symlink after find listed it would put such a path
  // on the list of files to remove. A stand-in `comm` puts two there.
  test('refuses a listed path whose folder is outside the dev folder', () => {
    const raced = join(base, 'raced', 'dev');
    const victim = join(base, 'raced', 'latest', 'index.html');
    writeFile(victim);
    writeFile(join(raced, '.files'), { content: 'index.html\n' });
    symlinkSync(join(base, 'raced', 'latest'), join(raced, 'swapped'));
    const fakeBin = join(base, 'fake-comm');
    mkdirSync(fakeBin);
    const paths = String.raw`./swapped/index.html\0./../latest/index.html\0`;
    writeFileSync(join(fakeBin, 'comm'), `#!/bin/sh\nprintf '${paths}'\n`);
    chmodSync(join(fakeBin, 'comm'), 0o755);

    const r = cleanup(raced, `${fakeBin}${delimiter}${tools.path}`);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /removed 0 files/);
    assert.equal(r.stderr.match(/left in place/g)?.length, 2, r.stderr);
    assert.equal(existsSync(victim), true);
  });

  test('removes nothing without .files', () => {
    const bare = join(base, 'no-list', 'dev');
    const file = join(bare, 'CaTune', 'assets', 'index-old.js');
    writeFile(file);
    const r = cleanup(bare);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\.files missing; nothing removed/);
    assert.equal(existsSync(file), true);
  });

  test('removes nothing when .files is a symlink', () => {
    const linked = join(base, 'linked-list', 'dev');
    const file = join(linked, 'CaTune', 'assets', 'index-old.js');
    writeFile(file);
    symlinkSync(outsideAbsolute, join(linked, '.files'));
    const r = cleanup(linked);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /\.files is a symlink; nothing removed/);
    assert.equal(existsSync(file), true);
  });
});
