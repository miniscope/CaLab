/**
 * Which pop-up or expanded box Data visualization has open. Kept here, not in the page, so a
 * box's Actions menu can open the position checks or preprocessing and the page can show them.
 * View state only: cleared when the page closes.
 */
import { createSignal } from 'solid-js';
import type { ReviewBox } from './review-marks.ts';

export type Popup = 'qc' | 'prep' | 'timing' | 'behavior' | 'setup' | 'changes' | null;

const [popup, setPopup] = createSignal<Popup>(null);
/** The box shown in the large view, or null while the grid is on screen. */
const [expandedBox, setExpandedBox] = createSignal<ReviewBox | null>(null);

export { popup, setPopup, expandedBox, setExpandedBox };
