// Client for the recordings in `cala_donations`.
//
// Review goes through the `donation` edge function (supabase/functions/donation),
// which holds the R2 keys and the service role: the browser never writes
// `cala_donations` and only ever sees presigned GET URLs. Recordings are
// uploaded through `share` (share-service.ts), not here. Reads of
// `cala_donations` go straight to the table; RLS returns the donor's own rows,
// or every row for an admin (migration 020).

import { getDonationSupabase } from './donation-auth.ts';

export type DonationStatus =
  'uploading' | 'uploaded' | 'approved' | 'rejected' | 'ingested' | 'withdrawn';

export type DonationLicense = 'cc-by-4.0' | 'lab-use-only';

/** What the donor declares about the recording; also the row's columns. */
export interface DonationMeta {
  indicator: string;
  species: string;
  brain_region: string;
  scope: string;
  expression?: string | null;
  preparation?: string | null;
  behavior?: string | null;
  depth_um?: number | null;
  led_power?: string | null;
  fps: number;
  width: number;
  height: number;
  n_frames: number;
  bytes_per_pixel: 1 | 2;
  cala_version: string;
  dataset_hash?: string | null;
  rights_attested: boolean;
  protocol_attested: boolean;
  contact_ok: boolean;
  credit_name?: string | null;
  credit_lab?: string | null;
  notes?: string | null;
}

/** One object of a donation, with its exact size in bytes. */
export interface DonationFile {
  name: string;
  bytes: number;
}

export interface DonationRow extends DonationMeta {
  id: string;
  user_id: string;
  created_at: string;
  updated_at: string;
  status: DonationStatus;
  declared_bytes: number;
  n_chunks: number;
  files: DonationFile[];
  in_benchmark: boolean;
  benchmark_note: string | null;
  review_note: string | null;
  license: DonationLicense;
}

/** A presigned request: send it exactly as given. */
export interface PresignedRequest {
  url: string;
  headers: Record<string, string>;
  expires_in: number;
}

/** Largest chunk file (`frames-NNNN.calaraw.gz`) of a donation: the admin preview reads no more. */
export const DONATION_MAX_CHUNK_BYTES = 100 * 1024 * 1024;

export class DonationApiError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'DonationApiError';
    this.status = status;
  }
}

async function requireClient() {
  const client = await getDonationSupabase();
  if (!client) throw new DonationApiError('Sharing is not configured');
  return client;
}

/** Call one action of the `donation` edge function as the signed-in user. */
async function call<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const client = await requireClient();
  const { data, error } = await client.functions.invoke('donation', {
    body: { action, ...body },
  });
  if (error) {
    // FunctionsHttpError carries the Response; the function answers {error}.
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      let message = error.message;
      try {
        const payload = (await context.json()) as { error?: string };
        if (payload.error) message = payload.error;
      } catch {
        // not JSON: keep the SDK's message
      }
      throw new DonationApiError(message, context.status);
    }
    throw new DonationApiError(error.message);
  }
  return data as T;
}

/** The signed-in user's donations (RLS), newest first. Admins get every row. */
export async function listDonations(): Promise<DonationRow[]> {
  const client = await requireClient();
  const { data, error } = await client
    .from('cala_donations')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw new DonationApiError(error.message);
  return (data as DonationRow[]) ?? [];
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

/** A presigned GET for one file of a donation (default: the first chunk). */
export function donationPreviewUrl(donationId: string, name?: string): Promise<PresignedRequest> {
  return call<PresignedRequest>('preview_url', { donation_id: donationId, name });
}

/** Approve (files move to `approved/`) or reject (files deleted) an uploaded donation. */
export async function reviewDonation(
  donationId: string,
  decision: 'approve' | 'reject',
  note?: string,
): Promise<void> {
  await call('review', { donation_id: donationId, decision, note: note ?? null });
}

/** Mark whether a donation is in the benchmark set (admin column grant, migration 020). */
export async function setDonationBenchmark(
  donationId: string,
  inBenchmark: boolean,
  note: string | null,
): Promise<void> {
  const client = await requireClient();
  const { error } = await client
    .from('cala_donations')
    .update({ in_benchmark: inBenchmark, benchmark_note: note })
    .eq('id', donationId);
  if (error) throw new DonationApiError(error.message);
}
