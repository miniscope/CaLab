/** Port of the static server's main origin (`E2E_PORT` overrides it). */
export const PORT = Number(process.env.E2E_PORT ?? 4173);

/**
 * The static server also serves the site on ORIGINS ports from WORKER_PORT: a test worker of a
 * browser whose storage is shared between contexts gets one of its own (see e2e/fixtures.ts), so
 * ORIGINS caps the workers such a browser can run. The range sits clear of the ports specs start
 * servers on (cala's example recording on 4179, live streams from 8790).
 */
export const WORKER_PORT = PORT + 100;
export const ORIGINS = 16;

/** Every port the static server listens on. */
export const SERVED_PORTS = [PORT, ...Array.from({ length: ORIGINS }, (_, i) => WORKER_PORT + i)];
