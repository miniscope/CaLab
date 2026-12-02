import { describe, expect, it } from 'vitest';
import {
  fileText,
  importBehavior,
  readBehavior,
  readIndexFile,
  readProjectFile,
  readRunFile,
  emptyIndex,
  type ProjectFile,
} from '@calab/project';
// MemDir is a test fixture of @calab/project, not part of its public exports.
import { MemDir } from '../../../../../packages/project/src/__tests__/mem-dir.ts';
import {
  findCandidates,
  openQuestions,
  importSummary,
  runImport,
  unanswered,
  writeBehaviorImport,
  type Answers,
} from '../behavior-import.ts';
import { exampleFolder } from './example-folder.ts';
import {
  BEHAV_CAM,
  BEHAVIOR_RUN_A,
  exampleAnimalFiles,
  exampleProject,
  SESSION_A,
  SESSION_B,
} from '../examples/example-project.ts';
import { sha256Hex, ZipArchive } from '@calab/io';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const none: Answers = { position_units: null, event_clock: null, camera_timestamps: null };

describe('behaviour import from CSV files', () => {
  it('recognises the files of session B by their headers and asks the open questions', async () => {
    const found = await findCandidates(await exampleFolder(), SESSION_B);
    const formats = Object.fromEntries(found.map((c) => [c.path.split('/').pop(), c.format]));
    expect(formats).toMatchObject({
      'behavior_timestamps.csv': 'miniscope-timestamps',
      'position.csv': 'position-csv',
      'zone_annotations.csv': 'epochs-csv',
    });
    const chosen = found.filter((c) => c.format);
    const q = openQuestions(chosen);
    expect(q).toMatchObject({ positionUnits: true, eventClock: true, cameraTimestamps: null });
    expect(unanswered(q, none)).toHaveLength(2);
    expect(unanswered(q, { ...none, position_units: 'cm', event_clock: 'camera' })).toEqual([]);
  });

  it('imports with the answers and refuses without them', async () => {
    const chosen = (await findCandidates(await exampleFolder(), SESSION_B)).filter((c) => c.format);
    const refused = await runImport(chosen, none, SESSION_B, null, NOW);
    expect(refused.ok).toBe(false);
    const ok = await runImport(
      chosen,
      { ...none, position_units: 'cm', event_clock: 'camera' },
      SESSION_B,
      null,
      NOW,
    );
    expect(ok.ok && ok.value.behavior.doc.position?.x_cm).toBe('position.x_cm');
    expect(ok.ok && importSummary(ok.value.behavior)).toMatch(
      /^\d+ position samples \(cm\), 1 epoch sets, 0 marker sets\.$/,
    );
  });
});

describe("the example project's imported behaviour", () => {
  it("is what the importer writes from session A's files", async () => {
    const files = await exampleAnimalFiles();
    const names = ['behavior_timestamps.csv', 'position.csv', 'zone_annotations.csv', 'tones.csv'];
    const inputs = await Promise.all(
      names.map(async (n) => {
        const bytes = files.get(`${SESSION_A}/${n}`)!;
        return {
          path: `${SESSION_A}/${n}`,
          text: new TextDecoder().decode(bytes),
          bytes: bytes.length,
          sha256: await sha256Hex(bytes),
        };
      }),
    );
    const { behavior } = await importBehavior(inputs, {
      session: SESSION_A,
      stream: `${SESSION_A}/${BEHAV_CAM}`,
      created: new Date('2026-12-01T12:30:00.000Z'),
      positionUnits: 'px',
      eventClock: 'camera',
      exclusiveEpochs: ['zone_annotations'],
    });
    const base = `calab-project/runs/${BEHAVIOR_RUN_A}/${SESSION_A}`;
    const text = new TextDecoder().decode(files.get(`${base}/calab-behavior.json`));
    expect(JSON.parse(text)).toEqual(behavior.doc);
    expect(files.get(`${base}/calab-behavior.npz`)).toEqual(behavior.npz);
  });
});

describe('writing an import', () => {
  async function imported() {
    const chosen = (await findCandidates(await exampleFolder(), SESSION_B)).filter((c) => c.format);
    const answers: Answers = {
      position_units: 'cm',
      event_clock: 'camera',
      camera_timestamps: null,
    };
    const r = await runImport(chosen, answers, SESSION_B, null, NOW);
    if (!r.ok) throw new Error(r.error);
    return { value: r.value, answers };
  }
  const input = async (project: ProjectFile = exampleProject()) => {
    const { value, answers } = await imported();
    return {
      project,
      index: emptyIndex(NOW),
      imported: value,
      choices: answers,
      started: NOW.toISOString(),
      appVersion: 'test',
    };
  };

  it('writes the artifact, run file, registered files and index into a writable folder', async () => {
    const dir = new MemDir('calab-project');
    const out = await writeBehaviorImport(
      { kind: 'folder', dir, label: 'mouse1' },
      await input(),
      NOW,
    );
    const runDir = dir.dirs.get('runs')?.dirs.get(out.run.run.id);
    expect(runDir).toBeDefined();
    const sessionDir = runDir!.dirs
      .get(SESSION_B.split('/')[0])!
      .dirs.get(SESSION_B.split('/')[1])!;
    const artifact = sessionDir.files.get('calab-behavior.json');
    expect(sessionDir.bytes.has('calab-behavior.npz')).toBe(true);
    const read = await readBehavior(artifact!, async (f) => sessionDir.bytes.get(f)!.slice());
    expect(read.ok).toBe(true);
    const run = readRunFile(runDir!.files.get('calab-run.json') as string);
    expect(run.ok && run.value.run.app).toBe('behavior');
    expect(run.ok && run.value.config.requested).toMatchObject({
      position_units: 'cm',
      event_clock: 'camera',
    });
    const project = readProjectFile(dir.files.get('calab-project.json') as string);
    const files = project.ok
      ? (project.value.sessions.find((s) => s.id === SESSION_B)?.files ?? [])
      : [];
    expect(files.map((f) => f.role).sort()).toEqual([
      'behavior-epochs',
      'behavior-position',
      'behavior-timestamps',
    ]);
    const index = readIndexFile(dir.files.get('calab-index.json') as string);
    expect(index.ok && index.value.runs.map((r) => r.id)).toEqual([out.run.run.id]);
  });

  it('delivers the same tree as one zip when the folder is read-only', async () => {
    let delivered: { name: string; blob: Blob } | null = null;
    const out = await writeBehaviorImport(
      { kind: 'zip', deliver: (name, blob) => (delivered = { name, blob }) },
      await input(),
      NOW,
    );
    expect(delivered).not.toBeNull();
    const zip = await ZipArchive.open((delivered as unknown as { blob: Blob }).blob);
    const base = `calab-project/${out.folder}/${SESSION_B}`;
    expect(zip.has(`${base}/calab-behavior.json`) && zip.has(`${base}/calab-behavior.npz`)).toBe(
      true,
    );
    expect(out.project.sessions.find((s) => s.id === SESSION_B)?.files.length).toBe(3);
    expect(fileText('index', out.index)).toContain(out.run.run.id);
  });

  it('never reuses a run folder: a second import in the same second gets a new id', async () => {
    const dir = new MemDir('calab-project');
    const first = await writeBehaviorImport(
      { kind: 'folder', dir, label: 'm' },
      await input(),
      NOW,
    );
    const second = await writeBehaviorImport(
      { kind: 'folder', dir, label: 'm' },
      { ...(await input(first.project)), index: first.index },
      NOW,
    );
    expect(second.run.run.id).not.toBe(first.run.run.id);
  });
});
