import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createRoot } from 'solid-js';
import { ConfirmHost } from '@calab/ui';
import {
  SHARE_PROTOCOL_TEXT,
  SHARE_RIGHTS_TEXT,
  SHARE_TERMS_AGREE_TEXT,
  SHARE_TERMS_VERSION,
} from '@calab/community';
import { NewShare } from '../components/NewShare.tsx';
import { SECTION_LABEL } from '../lib/share-form.ts';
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
    store = createStorageStore(ME.id);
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

/** Pick a preset of a PresetField, or "Other…" and type it. */
function preset(label: string, value: string): void {
  const select = q<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const known = [...select.options].some((o) => o.value === value);
  select.value = known ? value : '__other__';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  if (!known) type(`input[aria-label="${label} (other)"]`, value);
}

/** The required Raw imaging fields (Raw imaging must be checked). */
function fillRaw(): void {
  type('[data-testid="field-fps"]', '30');
  preset('Indicator', 'GCaMP6f');
  preset('Species', 'mouse');
  preset('Brain region', 'CA1');
  preset('Scope', 'UCLA Miniscope v4');
}

function fillCreditAndConsent(): void {
  type('[data-testid="field-credit_name"]', ' Jane Doe ');
  type('[data-testid="field-credit_lab"]', 'Doe Lab');
  click('[data-testid="check-terms_accepted"]');
  click('[data-testid="check-rights_attested"]');
  click('[data-testid="check-protocol_attested"]');
}

function fillForm(): void {
  click('[data-testid="section-raw"]');
  fillRaw();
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
    expect(disclaimer.textContent).toContain('stays inside the CaLab team');
    expect(disclaimer.textContent).toContain(
      'never shared outside the team without your permission',
    );
    expect(disclaimer.nextElementSibling!.querySelector('[data-testid="submit-share"]')).not.toBe(
      null,
    );
    expect(q('[data-testid="check-rights_attested"]')!.parentElement!.textContent).toContain(
      SHARE_RIGHTS_TEXT,
    );
    // The agree box, with the terms folded right under it.
    const agree = q('[data-testid="check-terms_accepted"]')!.closest('label')!;
    expect(agree.textContent).toContain(SHARE_TERMS_AGREE_TEXT);
    expect(agree.nextElementSibling!.getAttribute('data-testid')).toBe('share-terms');
    expect(q('[data-testid="wanted"]')!.textContent).toContain('Raw calcium imaging, unprocessed');
    expect(document.body.textContent?.toLowerCase()).not.toContain('donat');
  });

  it('names every checkbox by its label text, not by its value', async () => {
    await mount();
    /** The accessible name (aria-label wins over the wrapping label). */
    const nameOf = (testid: string) =>
      q<HTMLInputElement>(`[data-testid="${testid}"]`)!.getAttribute('aria-label');
    expect(nameOf('section-raw')).toBe(SECTION_LABEL.raw);
    expect(nameOf('section-behavior')).toBe(SECTION_LABEL.behavior);
    expect(nameOf('section-analyzed')).toBe(SECTION_LABEL.analyzed);
    expect(nameOf('check-terms_accepted')).toBe(`${SHARE_TERMS_AGREE_TEXT} *`);
    expect(nameOf('check-rights_attested')).toBe(`${SHARE_RIGHTS_TEXT} *`);
    expect(nameOf('check-protocol_attested')).toBe(`${SHARE_PROTOCOL_TEXT} *`);
    expect(nameOf('check-contact_ok')).toBe(
      'The CaLab team may email me with questions about this share',
    );
    expect(q('[data-testid="section-raw"]')!.getAttribute('aria-describedby')).toBeTruthy();
    // Each box sits inside its label, so a click on the text toggles it, and has a name.
    for (const box of qa<HTMLInputElement>('input[type="checkbox"]')) {
      expect(box.closest('label')!.textContent).toContain(box.getAttribute('aria-label'));
    }
  });

  it('keeps the button disabled until credit is filled and the three boxes are ticked', async () => {
    await mount();
    const button = () => q<HTMLButtonElement>('[data-testid="submit-share"]')!;
    expect(button().disabled).toBe(true);
    type('[data-testid="field-credit_name"]', 'Jane Doe');
    type('[data-testid="field-credit_lab"]', '   ');
    click('[data-testid="check-terms_accepted"]');
    click('[data-testid="check-rights_attested"]');
    click('[data-testid="check-protocol_attested"]');
    expect(button().disabled).toBe(true);
    expect(q('[data-testid="submit-hint"]')).not.toBeNull();
    type('[data-testid="field-credit_lab"]', 'Doe Lab');
    expect(button().disabled).toBe(false);
    expect(q('[data-testid="submit-hint"]')).toBeNull();
    click('[data-testid="check-protocol_attested"]');
    expect(button().disabled).toBe(true);
    click('[data-testid="check-protocol_attested"]');
    click('[data-testid="check-terms_accepted"]');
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
      app: 'general',
      title: 'Open field day 1',
      notes: null,
      meta: {
        data_types: ['raw', 'behavior'],
        fps: 30,
        indicator: 'GCaMP6f',
        species: 'mouse',
        brain_region: 'CA1',
        scope: 'UCLA Miniscope v4',
      },
      benchmark_ok: true,
      terms_accepted: true,
      rights_attested: true,
      protocol_attested: true,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
      contact_ok: true,
      terms_version: SHARE_TERMS_VERSION,
      kinds: ['raw-imaging', 'behavior'],
      files: [
        { name: '0.avi', bytes: 3, sha256: 'f'.repeat(64), kind: 'raw-imaging' },
        { name: 'pose_DLC.csv', bytes: 2, sha256: 'f'.repeat(64), kind: 'behavior' },
      ],
    });
    expect(q('[data-testid="upload-done"]')).not.toBeNull();
    expect(localStorage.getItem(UPLOAD_RECORD_KEY)).toBeNull();
  });

  it('asks for the Raw imaging fields only while Raw imaging is checked', async () => {
    await mount();
    pick(new File(['abc'], '0.avi'));
    type('[data-testid="field-title"]', 'Session');
    fillCreditAndConsent();
    click('[data-testid="section-raw"]');
    submit();
    await flush();
    const missing = () => q('[data-testid="form-missing"]')?.textContent ?? '';
    expect(missing()).toContain(
      'the frame rate; the indicator; the species; the brain region; the scope',
    );
    expect(mocks.createShare).not.toHaveBeenCalled();
    // Optional fields are there and not required.
    expect(q('[data-testid="field-pixel_size_um"]')).not.toBeNull();
    expect(q('[data-testid="field-depth_um"]')).not.toBeNull();
    expect(q('select[aria-label="Preparation"]')!.getAttribute('aria-required')).toBeNull();
    expect(q('select[aria-label="Indicator"]')!.getAttribute('aria-required')).toBe('true');
    // Behavior instead of Raw imaging: nothing of Raw imaging is asked.
    click('[data-testid="section-raw"]');
    click('[data-testid="section-behavior"]');
    expect(missing()).toBe('');
  });

  it('fills the frame rate from a Miniscope metaData.json, never over a typed one', async () => {
    await mount();
    click('[data-testid="section-raw"]');
    const meta = (fps: string) =>
      new File(
        [JSON.stringify({ deviceType: 'Miniscope_V4_BNO', frameRate: fps })],
        'metaData.json',
      );
    pick(new File(['abc'], '0.avi'), meta('20FPS'));
    await flush();
    expect(q<HTMLInputElement>('[data-testid="field-fps"]')!.value).toBe('20');
    expect(q('[data-testid="fps-from"]')!.textContent).toContain('metaData.json');

    // Typed by the user: a later metaData.json leaves it alone.
    type('[data-testid="field-fps"]', '25');
    expect(q('[data-testid="fps-from"]')).toBeNull();
    pick(meta('30FPS'));
    await flush();
    expect(q<HTMLInputElement>('[data-testid="field-fps"]')!.value).toBe('25');
  });

  it('has the contact box ticked by default, and it can be unticked', async () => {
    await mount();
    const box = q<HTMLInputElement>('[data-testid="check-contact_ok"]')!;
    expect(box.checked).toBe(true);
    box.click();
    expect(box.checked).toBe(false);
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
