// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  channelsCopy,
  closePort,
  installInWorker,
  realPorts,
  RelayPort,
  RelayRouter,
  transferablesIn,
} from '../lib/relay-port.ts';

class DataEvent extends Event {
  constructor(readonly data: unknown) {
    super('message');
  }
}

type Listener = (e: MessageEvent) => void;

/**
 * A worker as both sides see it: `target` is the page's `Worker`, `scope` the
 * worker's global. `own` and `pageOwn` are the messages the worker's and the
 * page's own handlers (added after the relay's listeners) receive; `sent` is
 * every page -> worker message with its transfer list.
 */
function fakeWorker() {
  const page = new EventTarget();
  const inside = new EventTarget();
  const sent: { msg: unknown; transfer: Transferable[] }[] = [];
  const own: unknown[] = [];
  const pageOwn: unknown[] = [];
  const target = {
    postMessage(msg: unknown, transfer: Transferable[] = []) {
      sent.push({ msg, transfer });
      inside.dispatchEvent(new DataEvent(msg));
    },
    addEventListener: (_: 'message', fn: Listener) =>
      page.addEventListener('message', fn as unknown as EventListener),
  };
  const scope = {
    addEventListener: (_: 'message', fn: Listener) =>
      inside.addEventListener('message', fn as unknown as EventListener),
    postMessage(msg: unknown) {
      page.dispatchEvent(new DataEvent(msg));
    },
  };
  return {
    target,
    scope,
    sent,
    own,
    pageOwn,
    /** The worker's and the page's own handlers, set after the relay is installed and attached. */
    listen() {
      inside.addEventListener('message', (e) => own.push((e as DataEvent).data));
      page.addEventListener('message', (e) => pageOwn.push((e as DataEvent).data));
    },
  };
}

/** Two workers linked by a relay channel: each gets its end in a `link` message. */
function linked() {
  const a = fakeWorker();
  const b = fakeWorker();
  installInWorker(a.scope);
  installInWorker(b.scope);
  const router = new RelayRouter();
  const ch = router.channel(a.target, b.target);
  a.listen();
  b.listen();
  a.target.postMessage({ type: 'link', port: ch.port1 });
  b.target.postMessage({ type: 'link', port: ch.port2 });
  const portA = (a.own[0] as { port: RelayPort }).port;
  const portB = (b.own[0] as { port: RelayPort }).port;
  return { a, b, portA, portB };
}

describe('relay ports', () => {
  it('turns the ends into RelayPorts before the worker sees the message', () => {
    const { portA, portB } = linked();
    expect(portA).toBeInstanceOf(RelayPort);
    expect(portB).toBeInstanceOf(RelayPort);
  });

  it('delivers both ways through the page, transferring the buffers on the forwarding hop', () => {
    const { a, b, portA, portB } = linked();
    const atB: unknown[] = [];
    const atA: unknown[] = [];
    portB.onmessage = (e) => atB.push(e.data);
    portA.onmessage = (e) => atA.push(e.data);
    const buf = new Float32Array([1, 2, 3]);
    portA.postMessage({ type: 'job', buf }, [buf.buffer]);
    expect(atB).toEqual([{ type: 'job', buf }]);
    expect(b.sent.at(-1)!.transfer).toEqual([buf.buffer]);
    portB.postMessage({ type: 'free' });
    expect(atA).toEqual([{ type: 'free' }]);
    // Relay traffic reaches neither the page's nor the workers' own handlers.
    expect(a.pageOwn).toEqual([]);
    expect(b.pageOwn).toEqual([]);
    expect(a.own).toHaveLength(1);
    expect(b.own).toHaveLength(1);
  });

  it('leaves other messages to the page and the worker', () => {
    const { a } = linked();
    a.scope.postMessage({ type: 'progress' });
    a.target.postMessage({ type: 'start' });
    expect(a.pageOwn).toEqual([{ type: 'progress' }]);
    expect(a.own.at(-1)).toEqual({ type: 'start' });
  });

  it("release drops a terminated worker's links both ways", () => {
    const a = fakeWorker();
    const b = fakeWorker();
    installInWorker(a.scope);
    installInWorker(b.scope);
    const router = new RelayRouter();
    const ch = router.channel(a.target, b.target);
    a.listen();
    b.listen();
    a.target.postMessage({ type: 'link', port: ch.port1 });
    b.target.postMessage({ type: 'link', port: ch.port2 });
    const portA = (a.own[0] as { port: RelayPort }).port;
    const portB = (b.own[0] as { port: RelayPort }).port;
    const atA: unknown[] = [];
    const atB: unknown[] = [];
    portA.onmessage = (e) => atA.push(e.data);
    portB.onmessage = (e) => atB.push(e.data);
    router.release(b.target);
    portA.postMessage({ type: 'job' });
    portB.postMessage({ type: 'free' });
    expect(atB).toEqual([]);
    expect(atA).toEqual([]);
  });

  it('a closed port receives nothing more', () => {
    const { portA, portB } = linked();
    const atB: unknown[] = [];
    portB.onmessage = (e) => atB.push(e.data);
    portB.close();
    portA.postMessage({ type: 'job' });
    expect(atB).toEqual([]);
  });
});

describe('relay helpers', () => {
  it('channelsCopy: Firefox only', () => {
    expect(
      channelsCopy(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:153.0) Gecko/20100101 Firefox/153.0',
      ),
    ).toBe(true);
    expect(
      channelsCopy(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      ),
    ).toBe(false);
    expect(
      channelsCopy(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
      ),
    ).toBe(false);
  });

  it('transferablesIn finds nested buffers and ports, once each', () => {
    const a = new Float32Array(4);
    const b = new ArrayBuffer(8);
    const { port1 } = new MessageChannel();
    const list = transferablesIn({ job: { a, again: a, list: [b, port1] }, n: 3 });
    expect(list).toEqual([a.buffer, b, port1]);
    port1.close();
  });

  it('closePort closes a MessagePort and leaves a relay end alone', () => {
    const { port1 } = new MessageChannel();
    const close = vi.spyOn(port1, 'close');
    closePort(port1);
    expect(close).toHaveBeenCalledOnce();
    expect(() => closePort({ __relayPort: 1 })).not.toThrow();
  });

  it('realPorts keeps MessagePorts and drops relay ends', () => {
    const { port1 } = new MessageChannel();
    expect(realPorts([port1, { __relayPort: 1 }, new ArrayBuffer(1)])).toEqual([port1]);
    port1.close();
  });
});
