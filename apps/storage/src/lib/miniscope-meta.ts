// Reading the frame rate out of a UCLA Miniscope DAQ `metaData.json`, so the
// New share form can fill it in. The DAQ writes it per device (e.g.
// {"deviceType": "Miniscope_V4_BNO", "frameRate": "30FPS", ...}); the
// session-level file nests devices ({"miniscopes": {"My V4": {...}}}). Keys
// are matched case-insensitively, ignoring `_`, `-` and spaces.

/** Keys that hold the frame rate, normalized (lower case, letters and digits only). */
const FPS_KEYS = new Set(['framerate', 'fps', 'framespersecond']);
/** "30", "30.0", "30FPS", "30 fps", "20 Hz". */
const FPS_TEXT = /^\s*(\d+(?:\.\d+)?)\s*(?:fps|hz)?\s*$/i;
/** Highest plausible frame rate (the form allows up to 1000 Hz). */
const FPS_MAX = 1000;

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A frame rate from a JSON value (a number or text like "30FPS"), or null. */
export function parseFps(value: unknown): number | null {
  let n: number | null = null;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string') {
    const m = FPS_TEXT.exec(value);
    if (m) n = Number(m[1]);
  }
  return n !== null && Number.isFinite(n) && n > 0 && n <= FPS_MAX ? n : null;
}

/**
 * The frame rate in a Miniscope `metaData.json` (its text), or null if it is
 * not JSON or holds no usable frame rate. Searches breadth first, so a
 * top-level value wins over one nested under a device.
 */
export function fpsFromMiniscopeMeta(text: string): number | null {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  const queue: unknown[] = [root];
  while (queue.length > 0) {
    const node = queue.shift();
    if (node === null || typeof node !== 'object') continue;
    const entries = Array.isArray(node)
      ? node.map((v, i) => [String(i), v] as const)
      : Object.entries(node as Record<string, unknown>);
    for (const [key, value] of entries) {
      if (FPS_KEYS.has(normalizeKey(key))) {
        const fps = parseFps(value);
        if (fps !== null) return fps;
      }
    }
    for (const [, value] of entries) queue.push(value);
  }
  return null;
}

/** True for the file name the Miniscope DAQ gives its metadata (any case). */
export const isMiniscopeMeta = (name: string): boolean => name.toLowerCase() === 'metadata.json';
