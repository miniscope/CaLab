/** Generating a built-in example in a worker, so the page stays responsive while it is made. */
import type { ExampleOptions } from './example-project.ts';
import type { ExampleReply } from '../../workers/example-worker.ts';

/** The files of the example made with `options`, by path below the animal folder. */
export function generateExample(
  options: ExampleOptions,
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const worker = new Worker(new URL('../../workers/example-worker.ts', import.meta.url), {
    type: 'module',
  });
  return new Promise<Map<string, Uint8Array<ArrayBuffer>>>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<ExampleReply>) => {
      if (e.data.ok) resolve(new Map(e.data.files));
      else reject(new Error(e.data.error));
    };
    worker.onerror = (e) => reject(new Error(e.message || 'The example could not be generated.'));
    worker.postMessage(options);
  }).finally(() => worker.terminate());
}
