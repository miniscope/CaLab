import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkFile,
  fileText,
  readDoc,
  readIndexFile,
  readProjectFile,
  readRunFile,
  readText,
  type FileDocs,
} from '../files.ts';
import { cohortIssues } from '../cohort.ts';
import { FILE_KINDS, FORMATS, type FileKind } from '../formats.ts';
import { emptyIndex, rebuildIndex } from '../run-index.ts';
import { describeErrors, validate } from '../json-schema.ts';
import {
  calaRun,
  cadeconRun,
  cellMatchFile,
  cohortFile,
  configFile,
  DAY1,
  DAY2,
  sessionRun,
  T0,
  threeSessionProject,
} from './fixtures.ts';

const pkg = join(__dirname, '..', '..');

describe('every file kind round-trips', () => {
  const docs: { [K in FileKind]: FileDocs[K][] } = {
    project: [threeSessionProject()],
    run: [
      calaRun('r1_cala', [DAY1, DAY2], '2026-11-28T09:14:03.000Z'),
      cadeconRun('r2_cadecon', 'r1_cala', DAY1),
      sessionRun('r3_cabana', 'r2_cadecon', DAY1),
    ],
    index: [
      rebuildIndex(
        [
          { folder: 'runs/r1_cala', run: calaRun('r1_cala', [DAY1], '2026-11-28T09:14:03.000Z') },
          { folder: 'runs/r3_cabana', run: sessionRun('r3_cabana', 'r2_cadecon', DAY1) },
        ],
        [],
        T0,
      ),
    ],
    config: [configFile()],
    'cell-match': [cellMatchFile()],
    cohort: [cohortFile()],
  };

  it.each(FILE_KINDS)('%s', (kind) => {
    expect(docs[kind].length).toBeGreaterThan(0);
    for (const doc of docs[kind]) {
      expect(checkFile(kind, doc)).toEqual([]);
      expect(readText(kind, fileText(kind, doc))).toEqual({ ok: true, value: doc });
    }
  });

  it('the JSON examples of the README', () => {
    const md = readFileSync(join(pkg, 'README.md'), 'utf8');
    const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      const kind = FILE_KINDS.find((k) => FORMATS[k] === b.format)!;
      const r = readDoc(kind, b);
      expect(r.ok ? [] : r.error).toEqual([]);
    }
    expect(cohortIssues(blocks.find((b) => b.format === 'calab-cohort'))).toEqual([]);
  });

  it('keeps keys it does not know', () => {
    const p = { ...threeSessionProject(), extra: { note: 'kept' } };
    const r = readDoc('project', JSON.parse(JSON.stringify(p)));
    expect(r.ok && (r.value as unknown as typeof p).extra).toEqual({ note: 'kept' });
  });

  it('accepts comments in a hand-edited project file', () => {
    const text = `// mouse 1\n${fileText('project', threeSessionProject())}`;
    expect(readText('project', text).ok).toBe(true);
  });
});

describe('refusals', () => {
  it("refuses any version but this build's, older or newer, and never migrates", () => {
    for (const kind of FILE_KINDS) {
      const older = readDoc(kind, { format: FORMATS[kind], version: 1 });
      expect(!older.ok && older.reason).toBe('older');
      expect(!older.ok && older.error).toContain('reads version 2 only');
      const newer = readDoc(kind, { format: FORMATS[kind], version: 3 });
      expect(!newer.ok && newer.reason).toBe('newer');
    }
  });

  it('refuses another format, bad JSON and a broken file', () => {
    const other = readProjectFile(
      fileText('run', calaRun('r', [DAY1], '2026-11-28T09:14:03.000Z')),
    );
    expect(!other.ok && other.reason).toBe('other-format');
    const oldCala = readRunFile(JSON.stringify({ format: 'cala-run', schema_version: 1 }));
    expect(!oldCala.ok && oldCala.reason).toBe('other-format');
    const json = readIndexFile('{ not json');
    expect(!json.ok && json.reason).toBe('json');
    const noVersion = readIndexFile(JSON.stringify({ format: 'calab-index' }));
    expect(!noVersion.ok && noVersion.reason).toBe('invalid');
    expect(readDoc('index', [1, 2]).ok).toBe(false);
    const broken = {
      ...threeSessionProject(),
      plan: {
        id: null,
        steps: [{ id: 'a', app: 'cala', kind: 3, streams: [], status: 'pending', runs: [] }],
      },
    };
    const r = readDoc('project', broken);
    expect(!r.ok && r.reason).toBe('invalid');
    expect(!r.ok && r.error).toContain('/plan/steps/0/kind must be string');
    expect(!r.ok && r.error).toContain('/plan/steps/0/streams must have at least 1 items');
    const role = threeSessionProject();
    role.sessions[0].streams[0] = { ...role.sessions[0].streams[0], role: 'webcam' as never };
    expect(readDoc('project', role).ok).toBe(false);
    const link = cadeconRun('r', 'c', DAY1);
    link.links[0] = { ...link.links[0], role: 'spikes' as never };
    expect(readDoc('run', link).ok).toBe(false);
  });

  it('refuses a result or a current pick whose scope, stream and sessions disagree', () => {
    const run = sessionRun('r_cabana', 'r_cadecon', DAY1);
    expect(readDoc('run', run).ok).toBe(true);
    const bad: [string, string | null, string[]][] = [
      ['stream', null, []],
      ['stream', DAY1, [DAY1]],
      ['session', null, []],
      ['session', null, [DAY1, DAY2]],
      ['session', DAY1, [DAY1]],
      ['sessions', null, [DAY1]],
      ['project', null, [DAY1]],
      ['project', DAY1, []],
    ];
    for (const [scope, stream, sessions] of bad) {
      const r = structuredClone(run);
      r.results[0] = { ...r.results[0], scope: scope as never, stream, sessions };
      const got = readDoc('run', r);
      expect(!got.ok && got.error, `${scope} ${stream} ${sessions.join(',')}`).toContain(
        `/results/0 scope ${scope} needs`,
      );
      expect(() => fileText('run', r)).toThrow(/Refusing to write/);
    }
    const p = threeSessionProject();
    p.current = [{ app: 'cala', scope: 'session', stream: null, sessions: [], run: 'r' }];
    const got = readDoc('project', p);
    expect(!got.ok && got.error).toContain('/current/0 scope session needs');
    const idx = rebuildIndex([{ folder: 'runs/r_cabana', run }], [], T0);
    idx.results[0] = { ...idx.results[0], sessions: [] };
    expect(checkFile('index', idx)[0].pointer).toBe('/results/0');
  });

  it('never writes a document that breaks its schema', () => {
    const bad = { ...threeSessionProject(), sessions: 'none' } as never;
    expect(() => fileText('project', bad)).toThrow(/Refusing to write calab-project.json/);
    const pairs = { ...cellMatchFile(), pairs: [[1]] } as never;
    expect(() => fileText('cell-match', pairs)).toThrow(/calab-cell-match file/);
  });
});

describe('schemas', () => {
  it('validate the nullable, map and tuple shapes', () => {
    const run = calaRun('r', [DAY1], '2026-11-28T09:14:03.000Z');
    expect(checkFile('run', run)).toEqual([]);
    const errs = checkFile('run', {
      ...run,
      results: [{ ...run.results[0], frame_range: [1], cells: 1.5 }],
      config: { ...run.config, sources: { '/a': 3 } },
    });
    const text = describeErrors(errs);
    expect(text).toContain('/results/0/frame_range must have at least 2 items');
    expect(text).toContain('/results/0/cells must be integer or null, not number');
    expect(text).toContain('/config/sources/~1a must be string, not integer');
    expect(describeErrors(errs, 1)).toMatch(/and \d+ more$/);
    expect(checkFile('index', { ...emptyIndex(T0), version: 1 })[0].message).toBe('must be 2');
  });

  it('throw on a keyword outside the subset, or a $ref that does not resolve', () => {
    expect(() => validate({ pattern: 'x' }, 'a')).toThrow(/not supported/);
    expect(() => validate({ $ref: '#/$defs/Nope' }, 'a')).toThrow(/unresolved/);
    expect(validate({ const: 'a' }, 'b')[0].message).toBe('must be "a"');
    expect(validate({ type: 'array', maxItems: 1 }, [1, 2])[0].message).toBe(
      'must have at most 1 items',
    );
  });

  it('match the checked-in TS types (npm run gen:types)', () => {
    const fresh = execFileSync('node', [join(pkg, 'scripts/gen-types.mjs'), '--stdout'], {
      encoding: 'utf8',
    });
    expect(fresh).toBe(readFileSync(join(pkg, 'src/generated/files.d.ts'), 'utf8'));
  });

  it('describe every key the TS types list, required where the type requires it', () => {
    // The generated file is the schema's TS image: a required schema key is a required TS key.
    const dts = readFileSync(join(pkg, 'src/generated/files.d.ts'), 'utf8');
    for (const name of Object.values(FORMATS)) {
      const schema = JSON.parse(readFileSync(join(pkg, `src/schema/${name}.schema.json`), 'utf8'));
      expect(dts).toContain(`export interface ${schema.title} {`);
      for (const key of schema.required) expect(dts).toMatch(new RegExp(`\\n  ${key}: `));
    }
  });
});
