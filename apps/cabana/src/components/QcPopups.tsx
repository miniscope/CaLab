import type { Component, JSX } from 'solid-js';
import { Show, createSignal } from 'solid-js';
import { Badge, Dialog, FactTile, Menu } from '@calab/ui';
import { load, opened, prepared, session } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import { flaggedChecks } from '../lib/readiness.ts';
import { markReviewed, type ReviewBox } from '../lib/review-marks.ts';
import { PositionQcView } from './PositionQcView.tsx';
import { SettingsFields } from './SettingsFields.tsx';

/** Mark one box of the open session reviewed. */
function markBox(box: ReviewBox): void {
  const p = opened();
  const s = session();
  if (p && s) markReviewed(p.folder.rootName, s.session, box);
}

/** A QC pop-up's frame: amber title bar, a summary chip, Mark reviewed, and QC limits. */
const QcFrame: Component<{
  title: string;
  box: ReviewBox;
  chip: JSX.Element;
  testid: string;
  onClose: () => void;
  children: JSX.Element;
}> = (p) => {
  const [limits, setLimits] = createSignal(false);
  return (
    <Dialog
      title={p.title}
      tone="qc"
      size="wide"
      testid={p.testid}
      chips={p.chip}
      note="Mark reviewed records that you have looked through this box; it closes the window."
      actions={
        <Menu
          label="Actions"
          alignEnd
          testid={`${p.testid}-actions`}
          items={[
            {
              label: limits() ? 'Hide QC limits' : 'QC limits',
              onSelect: () => setLimits(!limits()),
              testid: `${p.testid}-limits`,
            },
          ]}
        />
      }
      aside={
        <Show when={limits()}>
          <SettingsFields prefixes={['/qc']} testid="qc-limits" />
        </Show>
      }
      footer={
        <button
          type="button"
          class="btn-primary"
          data-testid={`${p.testid}-reviewed`}
          onClick={() => {
            markBox(p.box);
            p.onClose();
          }}
        >
          Mark reviewed
        </button>
      }
      onClose={() => p.onClose()}
    >
      {p.children}
    </Dialog>
  );
};

/** The position checks of the session in the QC frame. */
export const PositionQcPopup: Component<{ onClose: () => void }> = (p) => {
  const n = () => flaggedChecks(prepared()?.qc?.report ?? null);
  return (
    <QcFrame
      title="Position checks"
      box="behavior"
      testid="qc-position"
      onClose={() => p.onClose()}
      chip={
        <Badge tone={n() > 0 ? 'warning' : 'ok'}>
          {n() > 0 ? `${n()} flagged` : 'none flagged'}
        </Badge>
      }
    >
      <PositionQcView />
    </QcFrame>
  );
};

/**
 * Behaviour timing: how the behaviour clock maps onto the neural frames, the rates of both and
 * what the import found. Read only; the clock settings are edited in Experimental setup.
 */
export const BehaviorTimingPopup: Component<{ onClose: () => void }> = (p) => {
  const a = () => {
    const l = load();
    return l.state === 'ready' ? l.activity : null;
  };
  const clock = () => prepared()?.positionClock;
  const report = () => prepared()?.qc?.report ?? null;
  const c = () => params().preprocess.clock;
  return (
    <QcFrame
      title="Behaviour timing"
      box="behavior"
      testid="qc-timing"
      onClose={() => p.onClose()}
      chip={
        <Badge tone={clock() ? 'ok' : 'warning'}>
          {clock() ? 'clocks aligned' : 'no position clock'}
        </Badge>
      }
    >
      <div class="cabana-facts-grid">
        <FactTile
          label="Position clock"
          value={
            clock() === 'neural'
              ? 'neural frames'
              : clock() === 'camera'
                ? 'behaviour camera'
                : null
          }
          note={clock() === 'camera' ? 'mapped onto the neural frames by time' : undefined}
        />
        <FactTile label="Neural rate" value={a() ? `${a()!.fs.toFixed(2)} Hz` : null} />
        <FactTile
          label="Camera rate"
          value={report() ? `${report()!.fps_hz.toFixed(2)} Hz` : null}
          note="from the position time stamps"
        />
        <FactTile label="Clock offset" value={`${c().offset_s} s`} note="behaviour minus neural" />
        <FactTile label="Clock scale" value={String(c().scale)} />
        <FactTile
          label="Dropped camera frames"
          value={report() ? String(report()!.n_dropped ?? 0) : null}
          tone={report()?.dropped_status === 'flagged' ? 'warning' : undefined}
          note={report()?.dropped_status === 'flagged' ? 'flagged' : undefined}
        />
        <FactTile label="State sets" value={String(prepared()?.epochs.length ?? 0)} />
        <FactTile label="Event sets" value={String(prepared()?.markers.length ?? 0)} />
      </div>
    </QcFrame>
  );
};
