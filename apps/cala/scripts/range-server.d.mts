import type { Server } from 'node:http';

/** One request the server saw. */
export interface RangeServerRequest {
  method?: string;
  path?: string;
  /** The Range header, or null when none was sent. */
  range: string | null;
}

/** Serve `folders` (later ones shadow earlier ones) on `port` of 127.0.0.1, with Range and CORS. */
export function startRangeServer(
  folders: string[],
  port: number,
  onRequest?: (r: RangeServerRequest) => void,
): Promise<Server>;
