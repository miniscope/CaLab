/**
 * Generates a built-in example project off the main thread: one request (`ExampleOptions`), one
 * reply with every file (buffers transferred) or the error.
 */
import { errMsg } from '@calab/core';
import { exampleAnimalFiles, type ExampleOptions } from '../lib/examples/example-project.ts';

/** The worker's reply. */
export type ExampleReply =
  { ok: true; files: [string, Uint8Array<ArrayBuffer>][] } | { ok: false; error: string };

const scope = globalThis as unknown as {
  postMessage(msg: ExampleReply, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ExampleOptions>) => void) | null;
};

scope.onmessage = async (e) => {
  try {
    const files = [...(await exampleAnimalFiles(e.data))];
    const reply: ExampleReply = { ok: true, files };
    scope.postMessage(
      reply,
      files.map(([, b]) => b.buffer),
    );
  } catch (err) {
    const reply: ExampleReply = { ok: false, error: errMsg(err) };
    scope.postMessage(reply);
  }
};
