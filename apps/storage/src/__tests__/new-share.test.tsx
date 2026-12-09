import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createRoot } from 'solid-js';
import { ConfirmHost } from '@calab/ui';
import { NewShare } from '../components/NewShare.tsx';
import { createStorageStore } from '../lib/storage-store.ts';
import { createUploadJob, UPLOAD_RECORD_KEY, type UploadJob } from '../lib/upload-job.ts';
import { calls, flush, ME, mocks, resetMocks } from './mock-community.ts';

vi.mock('@calab/community', async (orig) => ({
  ...(await orig<object>()),
  ...(await import('./mock-community.ts')).mocks,
}));
vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

let dispose: (() => void) | undefined;
let job: UploadJob;

beforeEach(() => {
  resetMocks();
  localStorage.clear();
  mocks.sha256File.mockImplementation(
    async (f: File, o?: { onProgress?: (d: number, t: number) => void }) => {
      calls.push(`hash ${f.name}`);
      o?.onProgress?.(f.size, f.size);
      return 'f'.repeat(64);
    },
  );
  mocks.createShare.mockImplementation(async () => {
    calls.push('create');
    return 'share-1';
  });
  mocks.uploadShareFile.mockImplementation(
    async (_id: string, f: File, o?: { onProgress?: (s: number, t: number) => void }) => {
      calls.push(`upload ${f.name}`);
      o?.onProgress?.(f.size, f.size);
    },
  );
  mocks.finishShare.mockImplementation(async () => {
    calls.push('finish');
    return 'uploaded';
  });
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

async function mount(): Promise<HTMLElement> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let store!: ReturnType<typeof createStorageStore>;
  dispose = render(() => {
    store = createStorageStore();
    job = createUploadJob({ userId: () => ME.id });
    return (
      <>
        <NewShare store={store} job={job} onDone={() => {}} />
        <ConfirmHost />
      </>
    );
  }, root);
  await store.refresh();
  await flush();
  return root;
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = <T extends Element = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];

function pick(...files: File[]): void {
  const input = q<HTMLInputElement>('[data-testid="file-input"]')!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function type(sel: string, value: string): void {
  const el = q<HTMLInputElement | HTMLSelectElement>(sel)!;
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

const click = (sel: string) => q<HTMLInputElement>(sel)!.click();

function fillCreditAndConsent(): void {
  type('[data-testid="field-credit_name"]', ' Jane Doe ');
  type('[data-testid="field-credit_lab"]', 'Doe Lab');
  click('[data-testid="check-rights_attested"]');
  click('[data-testid="check-protocol_attested"]');
}

function fillForm(): void {
  click('[data-testid="section-raw"]');
  click('[data-testid="section-behavior"]');
  type('[data-testid="field-title"]', 'Open field day 1');
  fillCreditAndConsent();
}

const submit = () =>
  q<HTMLFormElement>('[data-testid="share-form"]')!.dispatchEvent(
    new Event('submit', { bubbles: true, cancelable: true }),
  );

describe('New share form', () => {
  it('guesses kinds and offers only the kinds that accept each file', async () => {
    await mount();
    pick(new File(['x'], '0.avi'), new File(['y'], 'pose_DLC.csv'), new File(['z'], 'a.exe'));
    const selects = qa<HTMLSelectElement>('[data-testid="kind-select"]');
    expect(selects).toHaveLength(2);
    expect(selects.map((s) => s.value)).toEqual(['raw-imaging', 'behavior']);
    expect([...selects[0].options].map((o) => o.value)).toEqual(['raw-imaging', 'behavior']);
    expect([...selects[1].options].map((o) => o.value)).toEqual(['behavior', 'traces', 'results']);
    expect(q('[data-testid="file-problems"]')!.textContent).toContain(
      'a.exe: not an accepted file type',
    );
    // Change a kind.
    selects[1].value = 'traces';
    selects[1].dispatchEvent(new Event('change', { bubbles: true }));
    expect(qa<HTMLSelectElement>('[data-testid="kind-select"]')[1].value).toBe('traces');
  });

  it('says what is missing and sends nothing', async () => {
    await mount();
    submit();
    await flush();
    expect(q('[data-testid="form-missing"]')!.textContent).toContain('add files');
    expect(q('[data-testid="form-missing"]')!.textContent).toContain('say what you are sharing');
    expect(q('[data-testid="form-missing"]')!.textContent).toContain('your name');
    expect(q<HTMLButtonElement>('[data-testid="submit-share"]')!.disabled).toBe(true);
    expect(mocks.sha256File).not.toHaveBeenCalled();
    expect(mocks.createShare).not.toHaveBeenCalled();
  });

  it('has no app choice and no benchmark box; the use disclaimer sits right above the button', async () => {
    await mount();
    expect(q('[data-testid="field-app"]')).toBeNull();
    expect(q('[data-testid="check-benchmark_ok"]')).toBeNull();
    const disclaimer = q('[data-testid="use-disclaimer"]')!;
    expect(disclaimer.textContent).toContain('used only inside the CaLab team');
    expect(disclaimer.textContent).toContain('never published or shared with anyone outside CaLab');
    expect(disclaimer.nextElementSibling!.querySelector('[data-testid="submit-share"]')).not.toBe(
      null,
    );
    expect(q('[data-testid="check-rights_attested"]')!.parentElement!.textContent).toContain(
      'I am authorized to share this data.',
    );
    expect(q('[data-testid="wanted"]')!.textContent).toContain('Raw calcium imaging, unprocessed');
    expect(document.body.textContent?.toLowerCase()).not.toContain('donat');
  });

  it('keeps the button disabled until credit is filled and both boxes are ticked', async () => {
    await mount();
    const button = () => q<HTMLButtonElement>('[data-testid="submit-share"]')!;
    expect(button().disabled).toBe(true);
    type('[data-testid="field-credit_name"]', 'Jane Doe');
    type('[data-testid="field-credit_lab"]', '   ');
    click('[data-testid="check-rights_attested"]');
    click('[data-testid="check-protocol_attested"]');
    expect(button().disabled).toBe(true);
    expect(q('[data-testid="submit-hint"]')).not.toBeNull();
    type('[data-testid="field-credit_lab"]', 'Doe Lab');
    expect(button().disabled).toBe(false);
    expect(q('[data-testid="submit-hint"]')).toBeNull();
    click('[data-testid="check-protocol_attested"]');
    expect(button().disabled).toBe(true);
  });

  it("reveals each section's fields and offers only the kinds of the checked sections", async () => {
    await mount();
    expect(q('[data-testid="section-behavior-fields"]')).toBeNull();
    pick(new File(['x'], '0.avi'), new File(['y'], 'traces.npz'), new File(['z'], 'notes.pdf'));
    click('[data-testid="section-behavior"]');
    expect(q('[data-testid="section-behavior-fields"]')!.textContent).toContain('Task details');
    const selects = qa<HTMLSelectElement>('[data-testid="kind-select"]');
    // 0.avi as behavior video; traces.npz fits no checked section; notes go with any share.
    expect(selects.map((s) => s.value)).toEqual(['behavior', 'other']);
    expect([...selects[0].options].map((o) => o.value)).toEqual(['behavior']);
    expect(q('[data-testid="file-problems"]')!.textContent).toContain(
      'traces.npz: fits only Traces or Results',
    );
    click('[data-testid="section-analyzed"]');
    expect(q('[data-testid="file-problems"]')).toBeNull();
    expect(q('[data-testid="section-analyzed-fields"]')!.textContent).toContain('Settings used');
    // Unchecking brings the guessed kind back.
    click('[data-testid="section-behavior"]');
    click('[data-testid="section-raw"]');
    expect(qa<HTMLSelectElement>('[data-testid="kind-select"]')[0].value).toBe('raw-imaging');
  });

  it('hashes every file, creates the share, uploads each file, then finishes', async () => {
    await mount();
    pick(new File(['abc'], '0.avi'), new File(['de'], 'pose_DLC.csv'));
    fillForm();
    type('[data-testid="field-fps"]', '30');
    submit();
    await flush(10);
    expect(calls).toEqual([
      'hash 0.avi',
      'hash pose_DLC.csv',
      'create',
      'upload 0.avi',
      'upload pose_DLC.csv',
      'finish',
    ]);
    expect(mocks.createShare).toHaveBeenCalledWith({
      lab_id: null,
      app: 'general',
      title: 'Open field day 1',
      notes: null,
      meta: { data_types: ['raw', 'behavior'], fps: 30 },
      benchmark_ok: true,
      rights_attested: true,
      protocol_attested: true,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
      contact_ok: false,
      kinds: ['raw-imaging', 'behavior'],
      files: [
        { name: '0.avi', bytes: 3, sha256: 'f'.repeat(64), kind: 'raw-imaging' },
        { name: 'pose_DLC.csv', bytes: 2, sha256: 'f'.repeat(64), kind: 'behavior' },
      ],
    });
    expect(q('[data-testid="upload-done"]')).not.toBeNull();
    expect(localStorage.getItem(UPLOAD_RECORD_KEY)).toBeNull();
  });

  it('shows a refused create and creates nothing to upload', async () => {
    mocks.createShare.mockRejectedValueOnce(new Error('you already have 3 shares awaiting review'));
    await mount();
    pick(new File(['abc'], '0.avi'));
    fillForm();
    submit();
    await flush(10);
    expect(q('[data-testid="upload-error"]')!.textContent).toContain('3 shares awaiting review');
    expect(mocks.uploadShareFile).not.toHaveBeenCalled();
    expect(mocks.finishShare).not.toHaveBeenCalled();
  });
});

describe('upload job', () => {
  it('pauses, keeps the share for a reload, and resumes with the files picked again', async () => {
    let release!: () => void;
    mocks.uploadShareFile.mockImplementation(
      (_id: string, f: File, o: { signal: AbortSignal }) =>
        new Promise<void>((resolve, reject) => {
          calls.push(`upload ${f.name}`);
          if (f.name === '0.avi') return resolve();
          release = resolve;
          o.signal.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError')));
        }),
    );
    await mount();
    const a = new File(['abc'], '0.avi');
    const b = new File(['de'], '1.avi');
    pick(a, b);
    fillForm();
    submit();
    await flush(10);
    expect(job.phase()).toBe('uploading');
    const saved = JSON.parse(localStorage.getItem(UPLOAD_RECORD_KEY)!);
    expect(saved.share_id).toBe('share-1');
    expect(saved.done).toEqual(['0.avi']);

    q<HTMLButtonElement>('[data-testid="pause"]')!.click();
    await flush();
    expect(job.phase()).toBe('paused');

    // A reload: a new job finds the saved share and resumes it with the picked files.
    const resumed = createRoot(() => createUploadJob({ userId: () => ME.id }));
    expect(resumed.pending()?.title).toBe('Open field day 1');
    expect(await resumed.resumeSaved([{ file: a, path: '0.avi' }])).toEqual(['1.avi']);
    calls.length = 0;
    const done = resumed.resumeSaved([
      { file: a, path: '0.avi' },
      { file: b, path: '1.avi' },
    ]);
    await flush();
    release();
    expect(await done).toEqual([]);
    expect(calls).toEqual(['upload 1.avi', 'finish']);
    expect(resumed.phase()).toBe('done');
    expect(localStorage.getItem(UPLOAD_RECORD_KEY)).toBeNull();
  });
});
