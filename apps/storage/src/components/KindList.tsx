import { For, Show, type JSX } from 'solid-js';
import { SHARE_KINDS, SHARE_KIND_EXTENSIONS, SHARE_KIND_NAMES } from '@calab/community';
import { KIND_LABEL } from '../lib/format.ts';

/** How the companion files of a Miniscope recording are usually spelled. */
const NAME_SPELLING: Record<string, string> = {
  'timestamps.csv': 'timeStamps.csv',
  'metadata.json': 'metaData.json',
};

const KIND_HINT: Record<(typeof SHARE_KINDS)[number], string> = {
  'raw-imaging': 'recordings as they came off the scope',
  behavior:
    'tracking, pose, labels or trial events (e.g. DeepLabCut, SLEAP, MoSeq, BORIS), behavior video',
  traces: 'extracted traces',
  results: 'analysis results and CaLab exports',
  other: 'notes and protocols',
};

/** The file kinds a share accepts, with their file types. */
export function KindList(): JSX.Element {
  return (
    <dl class="storage-kinds" data-testid="kind-list">
      <For each={SHARE_KINDS}>
        {(kind) => (
          <>
            <dt>
              {KIND_LABEL[kind]} <span class="storage-muted">({KIND_HINT[kind]})</span>
            </dt>
            <dd>
              <code>{SHARE_KIND_EXTENSIONS[kind].join(' ')}</code>
              <Show when={SHARE_KIND_NAMES[kind]}>
                {(names) => (
                  <>
                    {' '}
                    and{' '}
                    <code>
                      {names()
                        .map((n) => NAME_SPELLING[n] ?? n)
                        .join(' ')}
                    </code>
                  </>
                )}
              </Show>
            </dd>
          </>
        )}
      </For>
    </dl>
  );
}
