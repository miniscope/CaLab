// The Donate form's fields and checks (apps/cala/docs/data-donation.md), kept
// out of the component so they can be tested without a DOM.

/** Form fields (strings as typed; converted on submit). */
export interface DonationForm {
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
  rights_attested: boolean;
  protocol_attested: boolean;
  credit_name: string;
  credit_lab: string;
  notes: string;
}

/** Who may use a shared recording: every one is CaLab only. */
export const CALAB_ONLY_TEXT =
  'Only the CaLab team uses your recording, to develop and benchmark cala. The raw data is never shared; results computed from it may appear in papers, which acknowledge your lab. You can have it deleted at any time.';

export function emptyForm(fps: number | null): DonationForm {
  return {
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
    rights_attested: false,
    protocol_attested: false,
    credit_name: '',
    credit_lab: '',
    notes: '',
  };
}

/** What still blocks the Donate button, as words for "Still needed: ...". */
export function missingFields(form: DonationForm): string[] {
  const m: string[] = [];
  const fps = Number(form.fps);
  const depth = Number(form.depth_um);
  if (!form.indicator.trim()) m.push('indicator');
  if (!form.species.trim()) m.push('species');
  if (!form.brain_region.trim()) m.push('brain region');
  if (!form.scope.trim()) m.push('scope');
  if (!(Number.isFinite(fps) && fps > 0 && fps <= 1000)) m.push('frame rate');
  if (form.depth_um.trim() !== '' && !(Number.isFinite(depth) && depth >= 0 && depth <= 10000)) {
    m.push('a depth of 0 to 10000 um');
  }
  if (!form.credit_name.trim()) m.push('your name (for credit)');
  if (!form.credit_lab.trim()) m.push('your lab (for credit)');
  if (!form.rights_attested || !form.protocol_attested) m.push('both confirmations');
  return m;
}
