// The Share data form's fields and checks (apps/cala/docs/data-sharing.md), kept
// out of the component so they can be tested without a DOM.

import {
  SHARE_CREDIT_LAB_MAX,
  SHARE_CREDIT_NAME_MAX,
  SHARE_NOTES_MAX,
  SHARE_TITLE_MAX,
} from '@calab/community';

/** Form fields (strings as typed; converted on submit). */
export interface ShareForm {
  /** The share's title; starts as the recording's name. */
  title: string;
  indicator: string;
  species: string;
  brain_region: string;
  scope: string;
  expression: string;
  preparation: string;
  behavior: string;
  depth_um: string;
  led_power: string;
  fps: string;
  terms_accepted: boolean;
  rights_attested: boolean;
  protocol_attested: boolean;
  credit_name: string;
  credit_lab: string;
  notes: string;
}

/** What happens to a share after the upload; shown with the use disclaimer above the button. */
export const REVIEW_TEXT =
  'Your files move to the lab server, where the CaLab team reviews each share. You can delete it at any time.';

/** An empty form; `title` is the recording's name, cut to the longest title allowed. */
export function emptyForm(fps: number | null, title = ''): ShareForm {
  return {
    title: title.slice(0, SHARE_TITLE_MAX),
    indicator: '',
    species: '',
    brain_region: '',
    scope: '',
    expression: '',
    preparation: '',
    behavior: '',
    depth_um: '',
    led_power: '',
    fps: fps === null ? '' : String(fps),
    terms_accepted: false,
    rights_attested: false,
    protocol_attested: false,
    credit_name: '',
    credit_lab: '',
    notes: '',
  };
}

/** What still blocks the Share button, as words for "Still needed: ...". */
export function missingFields(form: ShareForm): string[] {
  const m: string[] = [];
  const fps = Number(form.fps);
  const depth = Number(form.depth_um);
  const title = form.title.trim();
  if (!title) m.push('a title');
  else if (title.length > SHARE_TITLE_MAX) {
    m.push(`a title of at most ${SHARE_TITLE_MAX} characters`);
  }
  if (!form.indicator.trim()) m.push('indicator');
  if (!form.species.trim()) m.push('species');
  if (!form.brain_region.trim()) m.push('brain region');
  if (!form.scope.trim()) m.push('scope');
  if (!(Number.isFinite(fps) && fps > 0 && fps <= 1000)) m.push('frame rate');
  if (form.depth_um.trim() !== '' && !(Number.isFinite(depth) && depth >= 0 && depth <= 10000)) {
    m.push('a depth of 0 to 10000 um');
  }
  if (!form.credit_name.trim()) m.push('your name (for credit)');
  else if (form.credit_name.trim().length > SHARE_CREDIT_NAME_MAX) {
    m.push(`a name of at most ${SHARE_CREDIT_NAME_MAX} characters`);
  }
  if (!form.credit_lab.trim()) m.push('your lab (for credit)');
  else if (form.credit_lab.trim().length > SHARE_CREDIT_LAB_MAX) {
    m.push(`a lab name of at most ${SHARE_CREDIT_LAB_MAX} characters`);
  }
  if (form.notes.length > SHARE_NOTES_MAX) {
    m.push(`notes of at most ${SHARE_NOTES_MAX} characters`);
  }
  if (!form.terms_accepted) m.push('agree to the sharing terms');
  if (!form.rights_attested) m.push('confirm that you are authorized to share the data');
  if (!form.protocol_attested)
    m.push('confirm the animal protocol and that there is no human data');
  return m;
}
