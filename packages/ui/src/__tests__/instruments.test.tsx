import { describe, it, expect } from 'vitest';
import { Meter } from '../Meter.tsx';
import { Legend } from '../Legend.tsx';
import { Badge } from '../Badge.tsx';
import { StatusNote } from '../StatusNote.tsx';
import { Icon, ICON_NAMES } from '../Icon.tsx';
import { MetricTile } from '../MetricTile.tsx';
import { OKABE_ITO } from '../palette.ts';
import { OKABE_ITO as CHART_OKABE_ITO } from '../chart/series-utils.ts';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(fn: () => JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
  return host;
}

const q = <T extends Element = HTMLElement>(host: Element, sel: string) =>
  host.querySelector<T>(sel)!;

describe('Legend', () => {
  it('renders each swatch as its mark and the label in the text ink', () => {
    const host = mount(() => (
      <Legend
        label="Work by kind"
        items={[
          { label: 'Find cells', color: 'var(--stage-discover)' },
          { label: 'Settle', color: 'var(--stage-settle)', hatched: true },
          { label: 'Target', color: 'var(--ink-1)', mark: 'line', dashed: true, value: '30 fps' },
        ]}
      />
    ));
    const items = Array.from(host.querySelectorAll('.legend__item'));
    expect(items.map((i) => i.querySelector('.legend__label')!.textContent)).toEqual([
      'Find cells',
      'Settle',
      'Target',
    ]);
    expect(items[1].querySelector('.legend__mark--hatched')).not.toBeNull();
    expect(items[2].querySelector('.legend__mark--line.legend__mark--dashed')).not.toBeNull();
    expect(items[2].querySelector('.legend__value')!.textContent).toBe('30 fps');
    expect(q(host, 'ul').getAttribute('aria-label')).toBe('Work by kind');
  });
});

describe('Badge', () => {
  it('always gives a status tone its icon', () => {
    const host = mount(() => (
      <>
        <Badge tone="ok">pass</Badge>
        <Badge tone="warning">check</Badge>
        <Badge tone="critical">fail</Badge>
      </>
    ));
    const icons = Array.from(host.querySelectorAll('.badge')).map((b) =>
      Array.from(b.querySelector('.icon')!.classList).find((c) => c.startsWith('icon--'))!,
    );
    expect(icons).toEqual(['icon--check', 'icon--warning', 'icon--cross']);
  });

  it('gives a stage tone a hue dot and no icon, neutral neither', () => {
    const host = mount(() => (
      <>
        <Badge tone="discover">running</Badge>
        <Badge>v7</Badge>
      </>
    ));
    const [stage, neutral] = Array.from(host.querySelectorAll('.badge'));
    expect(stage.querySelector('.badge__dot')).not.toBeNull();
    expect(stage.querySelector('.icon')).toBeNull();
    expect(neutral.querySelector('.badge__dot, .icon')).toBeNull();
    expect(neutral.textContent).toBe('v7');
  });
});

describe('StatusNote', () => {
  it('pairs the status tint with its icon and the text, warning by default', () => {
    const host = mount(() => (
      <>
        <StatusNote testid="w">Frame count differs from the timestamps.</StatusNote>
        <StatusNote tone="critical" role="alert">
          Failed.
        </StatusNote>
      </>
    ));
    const [warn, crit] = Array.from(host.querySelectorAll('.status-note'));
    expect(warn.classList.contains('status-note--warning')).toBe(true);
    expect(warn.querySelector('.icon--warning')).not.toBeNull();
    expect(warn.getAttribute('data-testid')).toBe('w');
    expect(warn.hasAttribute('role')).toBe(false);
    expect(warn.textContent).toBe('Frame count differs from the timestamps.');
    expect(crit.querySelector('.icon--cross')).not.toBeNull();
    expect(crit.getAttribute('role')).toBe('alert');
  });
});

describe('Icon', () => {
  it('is decorative without a label and an image with one', () => {
    const host = mount(() => (
      <>
        <Icon name="pause" />
        <Icon name="gpu" label="GPU" size={14} />
      </>
    ));
    const [a, b] = Array.from(host.querySelectorAll('svg'));
    expect(a.getAttribute('aria-hidden')).toBe('true');
    expect(a.hasAttribute('role')).toBe(false);
    expect(b.getAttribute('role')).toBe('img');
    expect(b.getAttribute('aria-label')).toBe('GPU');
    expect(b.getAttribute('width')).toBe('14');
  });

  it('draws every glyph of the set', () => {
    const host = mount(() => (
      <>
        {ICON_NAMES.map((n) => (
          <Icon name={n} />
        ))}
      </>
    ));
    for (const svg of Array.from(host.querySelectorAll('svg'))) {
      expect(svg.querySelectorAll('path').length).toBeGreaterThan(0);
    }
    expect(ICON_NAMES).toEqual(
      expect.arrayContaining([
        'pause',
        'play',
        'stop',
        'restart',
        'fit',
        'check',
        'cross',
        'info',
        'gpu',
      ]),
    );
  });
});

describe('MetricTile extensions', () => {
  it('renders the same DOM as before when status and meter are absent', () => {
    const plain = mount(() => <MetricTile title="Cells" value="298" testid="t" />).innerHTML;
    dispose?.();
    document.body.replaceChildren();
    const withUndefined = mount(() => (
      <MetricTile title="Cells" value="298" testid="t" status={undefined} meter={undefined} />
    )).innerHTML;
    expect(withUndefined).toBe(plain);
    expect(plain).toBe(
      '<div class="metric-tile" data-testid="t"><div class="metric-tile__head">' +
        '<span class="metric-tile__title">Cells</span><span class="metric-tile__value">298</span>' +
        '</div></div>',
    );
  });

  it('shows a labelled status dot and a meter slot', () => {
    const host = mount(() => (
      <MetricTile
        title="Cells"
        value="298"
        status={{ tone: 'warning', label: 'still changing' }}
        meter={<Meter value={6.5} min={0} max={9} label="Workers busy" />}
      />
    ));
    const dot = q(host, '.metric-tile__status');
    expect(dot.classList.contains('metric-tile__status--warning')).toBe(true);
    expect(dot.getAttribute('aria-label')).toBe('still changing');
    expect(q(host, '.metric-tile__meter [role="meter"]')).not.toBeNull();
  });
});

describe('Okabe-Ito', () => {
  it('has one definition, re-exported by the chart module', () => {
    expect(CHART_OKABE_ITO).toBe(OKABE_ITO);
  });
});

describe('HelpTip', () => {
  it('opens on click, closes on Escape and on a press outside', async () => {
    const { HelpTip } = await import('../HelpTip.tsx');
    const host = mount(() => (
      <div>
        <HelpTip label="About the squares" testid="tip">
          <p>Each square is one worker.</p>
        </HelpTip>
        <span class="outside">x</span>
      </div>
    ));
    const btn = q<HTMLButtonElement>(host, '[data-testid="tip"]');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    btn.click();
    expect(q(host, '.help-tip__pop').textContent).toContain('one worker');
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('.help-tip__pop')).toBeNull();
    btn.click();
    q(host, '.outside').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(host.querySelector('.help-tip__pop')).toBeNull();
  });

  it('info variant shows "i", opens on hover and focus, pins on click', async () => {
    const { HelpTip } = await import('../HelpTip.tsx');
    const host = mount(() => (
      <HelpTip label="About x" variant="info" testid="tip">
        <p>Note.</p>
      </HelpTip>
    ));
    const btn = q<HTMLButtonElement>(host, '[data-testid="tip"]');
    expect(btn.textContent).toBe('i');
    btn.dispatchEvent(new Event('pointerenter'));
    expect(q(host, '.help-tip__pop').textContent).toContain('Note.');
    btn.dispatchEvent(new Event('pointerleave'));
    expect(host.querySelector('.help-tip__pop')).toBeNull();
    btn.dispatchEvent(new Event('focus'));
    expect(host.querySelector('.help-tip__pop')).not.toBeNull();
    btn.dispatchEvent(new Event('blur'));
    expect(host.querySelector('.help-tip__pop')).toBeNull();
    btn.click();
    btn.dispatchEvent(new Event('pointerleave'));
    expect(host.querySelector('.help-tip__pop')).not.toBeNull();
  });
});
