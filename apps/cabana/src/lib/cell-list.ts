/**
 * The cell list of the Results window's Summary column: one row per cell of a run, as text for a
 * sortable table. Numbers are written so that the table sorts them as numbers; a value that is
 * not defined is empty (sorted last). Display only: every value is read from the results.
 */
import type { DataColumn } from '@calab/ui';
import type { PlaceResults } from './place-results.ts';
import type { AurocResults } from './auroc-results.ts';
import type { PethResults } from './peth-results.ts';

/** A cell list: its columns and rows. */
export interface CellList {
  columns: DataColumn[];
  rows: string[][];
}

/** `v` to 3 significant digits; empty when it is not finite. */
export const num = (v: number): string =>
  Number.isFinite(v) ? String(Number(v.toPrecision(3))) : '';

/**
 * Place cells: the call, information with its corrected p-value, its value minus the null mean
 * and the events used, then stability and the field test with their corrected p-values.
 */
export function placeCellList(r: PlaceResults, cellIds: ArrayLike<number>): CellList {
  return {
    columns: [
      { label: 'Cell', numeric: true },
      { label: 'Place cell' },
      { label: 'Information (bits)', numeric: true },
      { label: 'Information p adj', numeric: true },
      { label: 'Information − null mean (bits)', numeric: true },
      { label: 'Events used', numeric: true },
      { label: 'Stability', numeric: true },
      { label: 'Stability p adj', numeric: true },
      { label: 'Field ratio', numeric: true },
      { label: 'Field p adj', numeric: true },
    ],
    rows: Array.from(r.information, (_, c) => [
      String(cellIds[c]),
      r.isPlace[c] ? 'yes' : 'no',
      num(r.information[c]),
      num(r.informationPAdj[c]),
      num(r.informationBiasCorrected[c]),
      Number.isFinite(r.nEventsUsed[c]) ? String(r.nEventsUsed[c]) : '',
      num(r.stability[c]),
      num(r.stabilityPAdj[c]),
      num(r.fieldRatio[c]),
      num(r.fieldPAdj[c]),
    ]),
  };
}

const CALL: Record<number, string> = { 1: 'higher', [-1]: 'lower', 0: 'neither' };

/**
 * auROC: per cell, its comparison with the smallest corrected p-value (the first on a tie or
 * when none is defined), that comparison's auROC, corrected p-value, call and corrected magnitude.
 */
export function aurocCellList(r: AurocResults, cellIds: ArrayLike<number>): CellList {
  const rows: string[][] = [];
  for (let c = 0; c < cellIds.length; c++) {
    let best = 0;
    r.comparisons.forEach((k, j) => {
      const b = r.comparisons[best].pAdj[c];
      if (Number.isFinite(k.pAdj[c]) && !(k.pAdj[c] >= b)) best = j;
    });
    const k = r.comparisons[best];
    rows.push(
      k
        ? [
            String(cellIds[c]),
            k.name,
            num(k.auroc[c]),
            num(k.pAdj[c]),
            CALL[k.selective[c]] ?? '',
            num(k.correctedMagnitude[c]),
          ]
        : [String(cellIds[c]), '', '', '', '', ''],
    );
  }
  return {
    columns: [
      { label: 'Cell', numeric: true },
      { label: 'Comparison' },
      { label: 'auROC', numeric: true },
      { label: 'p adj', numeric: true },
      { label: 'Call' },
      { label: 'Corrected magnitude', numeric: true },
    ],
    rows,
  };
}

/** PETH: the call by direction, the response, its corrected p-value and the latency. */
export function pethCellList(r: PethResults, cellIds: ArrayLike<number>): CellList {
  return {
    columns: [
      { label: 'Cell', numeric: true },
      { label: 'Call' },
      { label: 'Response', numeric: true },
      { label: 'p adj', numeric: true },
      { label: 'Latency (s)', numeric: true },
    ],
    rows: Array.from(r.response, (v, c) => [
      String(cellIds[c]),
      r.responsive[c] ? (v > 0 ? 'excited' : 'inhibited') : 'not responsive',
      num(v),
      num(r.responsePAdj[c]),
      num(r.latencyS[c]),
    ]),
  };
}
