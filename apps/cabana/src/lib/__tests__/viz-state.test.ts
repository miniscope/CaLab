import { beforeEach, describe, expect, it } from 'vitest';
import { REVIEW_BOXES, clearReviewed, markReviewed, reviewed } from '../review-marks.ts';
import { expandedBox, popup, setExpandedBox, setPopup } from '../viz-popups.ts';
import { focusCell, lenS, picked, resetWindow, setLenS, setStart, start } from '../viz-window.ts';

describe('review marks of the four boxes', () => {
  beforeEach(() => clearReviewed('p', 's'));

  it('counts each box once, up to four', () => {
    expect(REVIEW_BOXES).toEqual(['footprints', 'neural', 'arena', 'behavior']);
    markReviewed('p', 's', 'arena');
    markReviewed('p', 's', 'arena');
    expect(reviewed('p', 's')).toEqual(['arena']);
    for (const b of REVIEW_BOXES) markReviewed('p', 's', b);
    expect(reviewed('p', 's')).toHaveLength(4);
  });
});

describe('the expanded view', () => {
  beforeEach(() => {
    resetWindow();
    setExpandedBox(null);
    setPopup(null);
  });

  it('keeps the picked cell and the window while a box is expanded and after it closes', () => {
    focusCell(7);
    setLenS(30);
    setStart(12);
    setExpandedBox('neural');
    expect(expandedBox()).toBe('neural');
    expect(picked()[0]).toBe(7);
    setExpandedBox(null);
    expect([picked()[0], lenS(), start()]).toEqual([7, 30, 12]);
  });

  it('opens a check pop-up without leaving the expanded box', () => {
    setExpandedBox('arena');
    setPopup('qc');
    expect([expandedBox(), popup()]).toEqual(['arena', 'qc']);
  });
});
