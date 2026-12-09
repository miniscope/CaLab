import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import {
  SHARE_RIGHTS_TEXT,
  SHARE_TERMS_AGREE_TEXT,
  SHARE_TERMS_TITLE,
  type Share,
  type ShareLimits,
} from '@calab/community';
import { MyShares, ShareFormView, STATUS_LABEL } from '../components/SharePanel.tsx';
import { myCalaShares, type ShareUiStore } from '../lib/share-store.ts';
import type { FrameSourceInfo } from '../lib/frame-source.ts';

// uPlot (pulled in through @calab/ui) needs a real browser (matchMedia).
vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

const GiB = 1024 ** 3;

const info = {
  width: 64,
  height: 48,
  frameCount: 30,
  bitDepth: 8,
  fps: 20,
  fpsSource: 'metadata',
  files: [],
} as unknown as FrameSourceInfo;

function limits(over: Partial<ShareLimits> = {}): ShareLimits {
  return {
    max_share_bytes: 500 * GiB,
    open_max: 3,
    open_used: 1,
    user: { limit: 500 * GiB, used: 2 * GiB },
    global_free: 3000 * GiB,
    global_cap: 3000 * GiB,
    global_used: 0,
    ...over,
  };
}

function row(over: Partial<Share>): Share {
  return {
    id: 's1',
    user_id: 'u1',
    uploader_email: 'jane@example.org',
    app: 'cala',
    kinds: ['raw-imaging'],
    title: 'rec-1',
    notes: null,
    meta: { indicator: 'GCaMP6f', brain_region: 'CA1', scope: 'UCLA Miniscope v4' },
    files: [],
    declared_bytes: 2 * GiB,
    benchmark_ok: false,
    rights_attested: true,
    protocol_attested: true,
    terms_version: '2026-12-v1',
    terms_accepted: null,
    credit_name: null,
    credit_lab: null,
    contact_ok: true,
    status: 'uploaded',
    review_note: null,
    backup_removed: false,
    created_at: '2026-12-08T10:00:00Z',
    updated_at: '2026-12-08T10:00:00Z',
    uploaded_at: null,
    reviewed_at: null,
    backed_up_at: null,
    deleted_at: null,
    ...over,
  };
}

function store(over: Partial<Record<keyof ShareUiStore, unknown>> = {}): ShareUiStore {
  return {
    active: () => false,
    start: vi.fn(),
    phase: () => ({ kind: 'idle' }),
    rate: () => null,
    limits: () => limits(),
    shares: () => [],
    listState: () => ({ loading: false, error: null }),
    refresh: vi.fn(),
    remove: vi.fn(),
    ...over,
  } as unknown as ShareUiStore;
}

function mount(share: ShareUiStore = store()) {
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(
    () => (
      <ShareFormView
        info={info}
        source={{ entries: [] }}
        label="rec-1"
        version="test"
        share={share}
        onClose={() => {}}
      />
    ),
    host,
  );
  return { host, dispose };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Share data form', () => {
  it('shows the use disclaimer above the button, asks no benchmark opt-in, and blocks submit', () => {
    const { host, dispose } = mount();
    expect(host.querySelectorAll('input[type="radio"]').length).toBe(0);
    const disclaimer = host.querySelector('[data-testid="share-disclaimer"]')!;
    expect(disclaimer.textContent).toMatch(/never shared outside the team without your permission/);
    expect(disclaimer.nextElementSibling!.querySelector('[data-testid="share-submit"]')).not.toBe(
      null,
    );
    expect(host.querySelector('[data-testid="share-benchmark"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="share-rights"]')!.parentElement!.textContent,
    ).toContain(SHARE_RIGHTS_TEXT);
    // The agree box, with the terms folded right under it (no trip to the Storage page).
    const agree = host.querySelector('[data-testid="share-terms-accepted"]')!.closest('label')!;
    expect(agree.textContent).toContain(SHARE_TERMS_AGREE_TEXT);
    const terms = agree.nextElementSibling as HTMLDetailsElement;
    expect(terms.tagName).toBe('DETAILS');
    expect(terms.open).toBe(false);
    expect(terms.querySelector('summary')!.textContent).toBe(`Read the ${SHARE_TERMS_TITLE}`);
    expect(terms.querySelectorAll('ol > li')).toHaveLength(7);
    const submit = host.querySelector<HTMLButtonElement>('[data-testid="share-submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(host.textContent).not.toMatch(/DANDI|donat/i);
    dispose();
  });

  it("defaults the title to the recording and shows the user's storage", () => {
    const { host, dispose } = mount();
    const title = host.querySelector<HTMLInputElement>('input[maxlength="200"]')!;
    expect(title.value).toBe('rec-1');
    expect(host.querySelector('select[aria-label="Space"]')).toBeNull();
    const usage = host.querySelector('[data-testid="share-usage"]')!.textContent;
    expect(usage).toMatch(/Your storage: 2\.0 GB of 500\.0 GB/);
    expect(usage).toMatch(/Shares awaiting review: 1 of 3/);
    expect(host.textContent).not.toMatch(/\bspace\b/i);
    dispose();
  });

  it('refuses early when the limits say no', () => {
    const { host, dispose } = mount(store({ limits: () => limits({ open_used: 3 }) }));
    expect(host.querySelector('[data-testid="share-blocked"]')!.textContent).toMatch(
      /3 shares uploading or awaiting review/,
    );
    expect(host.querySelector<HTMLButtonElement>('[data-testid="share-submit"]')!.disabled).toBe(
      true,
    );
    dispose();
  });

  it('has no 10 GB cap', () => {
    const { host, dispose } = mount();
    expect(host.textContent).not.toContain('10 GB');
    expect(host.querySelector('[data-testid="share-blocked"]')).toBeNull();
    dispose();
  });

  it('no longer asks for the animal and session', () => {
    const { host, dispose } = mount();
    expect(host.textContent).not.toContain('Animal ID');
    expect(host.querySelector('input[type="date"]')).toBeNull();
    expect(host.querySelector('select[aria-label="Strain / genotype"]')).toBeNull();
    dispose();
  });

  it('offers presets in dropdowns for every descriptive field, with Other…', () => {
    const { host, dispose } = mount();
    const select = (label: string) =>
      host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    for (const label of [
      'Indicator',
      'Species',
      'Brain region',
      'Expression',
      'Preparation',
      'Behavior',
      'Scope',
    ]) {
      const s = select(label);
      expect(s, label).not.toBeNull();
      // "choose", at least one preset, "Other…"
      expect(s.options.length, label).toBeGreaterThan(2);
      expect(s.options[s.options.length - 1].textContent, label).toBe('Other…');
    }
    expect([...select('Scope').options].map((o) => o.value)).toContain('UCLA Miniscope v4');
    expect([...select('Species').options].map((o) => o.value)).toContain('mouse');
    dispose();
  });

  it('a preset fills the field; Other… opens a text box for a custom value', () => {
    const { host, dispose } = mount();
    const scope = host.querySelector<HTMLSelectElement>('select[aria-label="Scope"]')!;
    scope.value = 'UCLA Miniscope v4';
    scope.dispatchEvent(new Event('change'));
    expect(host.textContent).not.toContain('Still needed: indicator, species, brain region, scope');
    expect(host.querySelector('input[aria-label="Scope (other)"]')).toBeNull();

    scope.value = '__other__';
    scope.dispatchEvent(new Event('change'));
    const custom = host.querySelector<HTMLInputElement>('input[aria-label="Scope (other)"]')!;
    expect(custom).not.toBeNull();
    custom.value = 'my own scope';
    custom.dispatchEvent(new Event('input'));
    expect(scope.value).toBe('__other__');
    expect(custom.value).toBe('my own scope');
    dispose();
  });
});

describe('My shared recordings', () => {
  function mountList(share: ShareUiStore) {
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(() => <MyShares share={share} />, host);
    return { host, dispose };
  }

  it("shows only the signed-in user's cala shares", () => {
    const all = [
      row({ id: 'mine' }),
      row({ id: 'someone-else', user_id: 'u2' }),
      row({ id: 'other-app', app: 'cabana' }),
    ];
    expect(myCalaShares(all, 'u1').map((s) => s.id)).toEqual(['mine']);
    expect(myCalaShares(all, null)).toEqual([]);
  });

  it('labels every status', () => {
    expect(STATUS_LABEL).toEqual({
      uploading: 'uploading',
      uploaded: 'awaiting review',
      approved: 'approved',
      backed_up: 'backed up',
      rejected: 'rejected',
      deleted: 'deleted',
    });
  });

  it('lists shares with their status, hides deleted ones, and links to the Storage page', () => {
    const shares = [
      row({ id: 'a', status: 'uploaded' }),
      row({ id: 'b', status: 'backed_up', title: 'rec-2' }),
      row({ id: 'c', status: 'deleted', title: 'rec-3' }),
    ];
    const { host, dispose } = mountList(store({ shares: () => shares }));
    const items = host.querySelectorAll('[data-testid="my-share"]');
    expect(items).toHaveLength(2);
    expect(
      [...host.querySelectorAll('[data-testid="my-share-status"]')].map((e) => e.textContent),
    ).toEqual(['awaiting review', 'backed up']);
    expect(items[0].textContent).toContain('rec-1');
    expect(items[0].textContent).toContain('GCaMP6f, CA1, UCLA Miniscope v4');
    expect(host.textContent).toContain('Show deleted (1)');
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="storage-link"]')!;
    expect(link.textContent).toBe('Manage all your shares on the Storage page');
    expect(link.getAttribute('href')).toMatch(/Storage\/$/);
    expect(host.textContent).not.toMatch(/withdraw|donat/i);
    dispose();
  });

  it('Cancel upload asks first, then deletes an unfinished share', () => {
    const remove = vi.fn();
    const confirm = vi.spyOn(window, 'confirm');
    const { host, dispose } = mountList(
      store({ shares: () => [row({ id: 'a', status: 'uploading' })], remove }),
    );
    const button = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Cancel upload',
    )!;

    confirm.mockReturnValueOnce(false);
    button.click();
    expect(remove).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    button.click();
    expect(remove).toHaveBeenCalledWith('a');
    dispose();
  });

  it('offers no delete for a finished share, nor for the upload this tab runs', () => {
    const shares = [
      row({ id: 'a', status: 'uploaded' }),
      row({ id: 'b', status: 'approved' }),
      row({ id: 'c', status: 'backed_up' }),
      row({ id: 'd', status: 'rejected' }),
      row({ id: 'live', status: 'uploading' }),
    ];
    const { host, dispose } = mountList(
      store({
        shares: () => shares,
        phase: () => ({ kind: 'uploading', shareId: 'live' }),
      }),
    );
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).not.toContain('Delete');
    expect(labels).not.toContain('Cancel upload');
    expect(host.querySelector('[data-testid="delete-note"]')!.textContent).toContain(
      'To delete a finished share, contact the CaLab team.',
    );
    dispose();
  });
});
