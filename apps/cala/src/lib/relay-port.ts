/**
 * Worker-to-worker links relayed through the page, for browsers where a
 * `MessageChannel` between workers copies transferred buffers (Firefox), while
 * a worker's own `postMessage` to the page hands them over as in every browser.
 * Measurements: tools/cala-eval/results/2026-12-02-firefox-stage-messages.md.
 *
 * The page makes a relay channel instead of a `MessageChannel`
 * (`RelayRouter.channel`) and posts its two ends to the workers like ports. In
 * the worker, this module (imported before the worker sets its `onmessage`)
 * turns each end into a `RelayPort`, which the worker uses as it would a
 * `MessagePort`: `postMessage` goes out through the worker's own
 * `postMessage`, the page forwards it to the other worker, and it arrives as
 * the port's `onmessage`. Buffers are transferred on every hop.
 */

/**
 * Whether this browser's `MessageChannel` between workers copies transferred buffers: Firefox
 * (Gecko; measured in Firefox 153 and Nightly 159). Chrome and Safari hand them over, as every
 * browser does for a worker's own `postMessage`.
 */
export function channelsCopy(userAgent: string): boolean {
  return /\bGecko\/\d/.test(userAgent) && /\bFirefox\//.test(userAgent);
}

/** The wire form of a relay end inside a message (where a `MessagePort` would be). */
export interface RelayEnd {
  __relayPort: number;
}

/** The page's end of a worker link: a `MessagePort`, or a relay end (`RelayRouter.channel`). */
export type PortLike = MessagePort | RelayEnd;

/**
 * A link end as a request's port field. The wire types say `MessagePort` because that is what
 * the worker's handler gets: a relay end becomes a `RelayPort` before it runs (`installInWorker`).
 */
export const wirePort = (p: PortLike): MessagePort => p as MessagePort;

/** Close a link end the page holds (a relay end has nothing to close). */
export function closePort(p: PortLike): void {
  if (!isRelayEnd(p)) p.close?.();
}

/** A relayed message on the wire: `__relay` names the end it is for (or comes from). */
interface RelayWire {
  __relay: number;
  data: unknown;
}

const isRelayWire = (d: unknown): d is RelayWire =>
  typeof d === 'object' && d !== null && typeof (d as RelayWire).__relay === 'number';
export const isRelayEnd = (d: unknown): d is RelayEnd =>
  typeof d === 'object' && d !== null && typeof (d as RelayEnd).__relayPort === 'number';

/** Every buffer and port in `data` (a message's transfer list on the page's forwarding hop). */
export function transferablesIn(
  data: unknown,
  out = new Set<Transferable>(),
  depth = 0,
): Transferable[] {
  if (depth > 6 || data === null || typeof data !== 'object') return [...out];
  if (data instanceof ArrayBuffer) out.add(data);
  else if (ArrayBuffer.isView(data)) {
    if (data.buffer instanceof ArrayBuffer) out.add(data.buffer);
  } else if (typeof MessagePort !== 'undefined' && data instanceof MessagePort) out.add(data);
  else if (Array.isArray(data)) for (const v of data) transferablesIn(v, out, depth + 1);
  else for (const v of Object.values(data)) transferablesIn(v, out, depth + 1);
  return [...out];
}

/** Only the real `MessagePort`s of a transfer list (relay ends are plain objects, not transferable). */
export function realPorts(list: unknown[]): Transferable[] {
  return list.filter(
    (p): p is Transferable => typeof MessagePort !== 'undefined' && p instanceof MessagePort,
  );
}

// ---- page side ----

interface RelayTarget {
  postMessage(msg: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message', fn: (e: MessageEvent) => void): void;
}

/** The page's forwarder: which worker and end each relay end's messages go to. */
export class RelayRouter {
  private next = 1;
  private readonly route = new Map<number, { to: RelayTarget; end: number }>();
  private readonly attached = new WeakSet<RelayTarget>();

  /**
   * Start forwarding `w`'s relayed messages. Call before the worker's own
   * `onmessage` is set, so this listener runs first and keeps relay traffic from it.
   */
  attach(w: RelayTarget): void {
    if (this.attached.has(w)) return;
    this.attached.add(w);
    w.addEventListener('message', (e: MessageEvent) => {
      if (!isRelayWire(e.data)) return;
      e.stopImmediatePropagation();
      const r = this.route.get(e.data.__relay);
      if (!r) return;
      r.to.postMessage(
        { __relay: r.end, data: e.data.data } satisfies RelayWire,
        transferablesIn(e.data.data),
      );
    });
  }

  /**
   * Stop forwarding every link of `w` (a worker being terminated), both ways: messages sent to
   * it would be lost, and the routes would pile up with each restart.
   */
  release(w: RelayTarget): void {
    for (const [end, r] of [...this.route]) {
      if (r.to !== w) continue;
      this.route.delete(end);
      this.route.delete(r.end);
    }
  }

  /** A relayed link between workers `a` and `b`: `port1` belongs in `a`, `port2` in `b`. */
  channel(a: RelayTarget, b: RelayTarget): { port1: RelayEnd; port2: RelayEnd } {
    this.attach(a);
    this.attach(b);
    const ea = this.next++;
    const eb = this.next++;
    this.route.set(ea, { to: b, end: eb });
    this.route.set(eb, { to: a, end: ea });
    return { port1: { __relayPort: ea }, port2: { __relayPort: eb } };
  }
}

// ---- worker side ----

/** One end of a relayed link in a worker: used like a `MessagePort`. */
export class RelayPort {
  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor(
    private readonly end: number,
    private readonly scope: { postMessage(msg: unknown, transfer: Transferable[]): void },
  ) {}
  postMessage(data: unknown, transfer: Transferable[] = []): void {
    this.scope.postMessage({ __relay: this.end, data } satisfies RelayWire, transfer);
  }
  start(): void {}
  close(): void {
    this.onmessage = null;
    workerEnds.delete(this.end);
  }
}

const workerEnds = new Map<number, RelayPort>();

/**
 * In a worker: deliver relayed messages to their `RelayPort`, and turn relay
 * ends inside other messages into `RelayPort`s before the worker's handler
 * sees them. Only top-level fields of a message are looked at: a relay end
 * nested deeper (or in an array) would reach the handler as a plain object.
 * Runs on import; the worker module imports this before it sets `onmessage`.
 */
export function installInWorker(
  scope = globalThis as unknown as {
    addEventListener?: (type: 'message', fn: (e: MessageEvent) => void) => void;
    postMessage(msg: unknown, transfer: Transferable[]): void;
    document?: unknown;
  },
): void {
  if (typeof scope.addEventListener !== 'function' || scope.document !== undefined) return;
  scope.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as unknown;
    if (isRelayWire(d)) {
      e.stopImmediatePropagation();
      workerEnds.get(d.__relay)?.onmessage?.({ data: d.data } as MessageEvent);
      return;
    }
    if (typeof d !== 'object' || d === null) return;
    for (const [k, v] of Object.entries(d)) {
      if (!isRelayEnd(v)) continue;
      const port = new RelayPort(v.__relayPort, scope);
      workerEnds.set(v.__relayPort, port);
      (d as Record<string, unknown>)[k] = port;
    }
  });
}

installInWorker();
