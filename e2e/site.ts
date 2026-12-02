/** Port of the static server's first origin (`E2E_PORT` overrides it). */
export const PORT = Number(process.env.E2E_PORT ?? 4173);

/**
 * How many origins the static server serves, on consecutive ports from PORT. A test worker of a
 * browser whose storage is shared between contexts gets one of its own (see e2e/fixtures.ts), so
 * this caps the workers such a browser can run.
 */
export const ORIGINS = 16;
