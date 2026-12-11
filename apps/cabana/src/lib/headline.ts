/**
 * The one-sentence result of a run, read from its record alone (so a saved run's headline needs
 * no results file). Pure: no I/O, no signals.
 */

/** The record fields the headlines read; every analysis's record has the first three. */
export interface HeadlineRecord {
  analysis: string;
  cells: number;
  n_shuffles: number;
  place_cells?: number;
  selective_cells?: number;
  comparisons?: readonly unknown[];
  responsive_cells?: number;
  n_events?: number;
  enough_events?: boolean;
  events?: { source: string; set: string; value: string | null };
}

const SOURCE_TEXT: Record<string, string> = {
  markers: 'markers',
  epoch_onsets: 'epoch onsets',
  epoch_offsets: 'epoch offsets',
  label_onsets: 'label onsets',
  label_offsets: 'label offsets',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The run's result as one sentence: what was found, out of how many cells. */
export function headline(r: HeadlineRecord): string {
  switch (r.analysis) {
    case 'place':
      return `${r.place_cells ?? 0} of ${plural(r.cells, 'cell')} are place cells.`;
    case 'auroc': {
      const k = r.comparisons?.length ?? 0;
      return `${r.selective_cells ?? 0} of ${plural(r.cells, 'cell')} differ between behaviors in at least one of ${plural(k, 'comparison')}.`;
    }
    case 'peth': {
      const e = r.events;
      const what = e
        ? `${e.value ?? e.set} (${SOURCE_TEXT[e.source] ?? e.source})`
        : 'the time markers';
      if (r.enough_events === false)
        return `Too few time markers of ${what} were kept to test: no p-values.`;
      return `${r.responsive_cells ?? 0} of ${plural(r.cells, 'cell')} respond to ${what}, over ${plural(r.n_events ?? 0, 'time marker')}.`;
    }
    default:
      return '';
  }
}

/** The run's type as its chip says it: `Full analysis · 1,000 shuffles` or `Quick look · 50 shuffles`. */
export function runTypeText(nShuffles: number, quickLook: boolean): string {
  return `${quickLook ? 'Quick look' : 'Full analysis'} · ${nShuffles.toLocaleString('en-US')} shuffles`;
}
