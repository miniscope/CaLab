/// <reference types="@webgpu/types" />
import { vi } from 'vitest';

/** A buffer of the fake device: its bytes, and whether it was destroyed. */
export interface FakeBuffer {
  size: number;
  usage: number;
  data: Uint8Array;
  destroyed: boolean;
}

/** Faults the fake device injects. */
export interface FakeFaults {
  /** Every `createBindGroup` is a validation error (the bind group is invalid). */
  invalidBindGroup?: boolean;
  /** A rejection for this `mapAsync` (null: it resolves). `n` counts the device's maps from 1. */
  mapError?: (buffer: FakeBuffer, n: number) => Error | null;
  /** After `lose`, `mapAsync` resolves (with whatever the buffer holds) instead of rejecting. */
  lostMapsResolve?: boolean;
  /** Every `mapAsync` takes this long (a slow readback). */
  mapDelayMs?: number;
}

/** The fake device's controls, after `installFakeGpu`. */
export interface FakeGpu {
  faults: FakeFaults;
  /** Resolve `device.lost`; every later `mapAsync` rejects (see `lostMapsResolve`). */
  lose(message: string): void;
  /** Errors no scope caught (WebGPU logs these to the console). */
  uncaptured: string[];
}

/**
 * Install a fake `navigator.gpu` (and the `GPU*` constants Node lacks) for
 * the code that asks for a WebGPU device. The fake has no shaders: compute
 * passes do nothing, so a buffer the GPU would fill stays zero, as on a real
 * device whose passes failed validation. Queue writes and buffer copies are
 * real; error scopes catch the faults the way WebGPU does (an invalid object
 * is no exception: the error goes to the innermost scope of its kind).
 * Undo with `vi.unstubAllGlobals()`.
 */
export function installFakeGpu(faults: FakeFaults = {}): FakeGpu {
  const scopes: { filter: GPUErrorFilter; error: string | null }[] = [];
  const uncaptured: string[] = [];
  let lostReason: string | null = null;
  let resolveLost: (info: GPUDeviceLostInfo) => void = () => {};
  const lost = new Promise<GPUDeviceLostInfo>((r) => (resolveLost = r));
  let maps = 0;
  const ctl: FakeGpu = {
    faults,
    uncaptured,
    lose(message) {
      lostReason = message;
      resolveLost({ reason: 'unknown', message } as GPUDeviceLostInfo);
    },
  };

  const report = (filter: GPUErrorFilter, message: string): void => {
    const scope = scopes.findLast((s) => s.filter === filter);
    if (!scope) uncaptured.push(message);
    else scope.error ??= message;
  };

  const buffer = (size: number, usage: number) => {
    const b: FakeBuffer & Record<string, unknown> = {
      size,
      usage,
      data: new Uint8Array(size),
      destroyed: false,
      destroy() {
        b.destroyed = true;
      },
      async mapAsync() {
        maps++;
        const delay = ctl.faults.mapDelayMs;
        if (delay) await new Promise((r) => setTimeout(r, delay));
        if (lostReason !== null && !ctl.faults.lostMapsResolve)
          throw new Error(`mapAsync: ${lostReason}`);
        if (b.destroyed) throw new Error('mapAsync: the buffer was destroyed');
        const e = ctl.faults.mapError?.(b, maps);
        if (e) throw e;
      },
      getMappedRange: (offset = 0, bytes = size - offset) =>
        b.data.slice(offset, offset + bytes).buffer,
      unmap() {},
    };
    return b;
  };

  const copies: [FakeBuffer, number, FakeBuffer, number, number][] = [];
  const pass = {
    setPipeline() {},
    setBindGroup() {},
    dispatchWorkgroups() {},
    end() {},
  };
  const device = {
    limits: {},
    lost,
    queue: {
      writeBuffer(
        b: FakeBuffer,
        offset: number,
        data: ArrayBuffer | ArrayBufferView,
        dataOffset = 0,
        bytes?: number,
      ) {
        const src =
          data instanceof ArrayBuffer
            ? new Uint8Array(data, dataOffset, bytes)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        b.data.set(src, offset);
      },
      submit() {
        for (const [s, so, d, dof, n] of copies.splice(0))
          d.data.set(s.data.subarray(so, so + n), dof);
      },
    },
    pushErrorScope(filter: GPUErrorFilter) {
      scopes.push({ filter, error: null });
    },
    async popErrorScope() {
      const s = scopes.pop();
      if (!s) throw new Error('popErrorScope: no scope');
      return s.error === null ? null : ({ message: s.error } as GPUError);
    },
    createBuffer: (d: GPUBufferDescriptor) => buffer(d.size, d.usage),
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => {
      if (ctl.faults.invalidBindGroup) report('validation', 'createBindGroup: invalid entry');
      return {};
    },
    createCommandEncoder: () => ({
      beginComputePass: () => pass,
      copyBufferToBuffer(s: FakeBuffer, so: number, d: FakeBuffer, dof: number, n: number) {
        copies.push([s, so, d, dof, n]);
      },
      finish: () => ({}),
    }),
    destroy() {},
  };
  const adapter = {
    limits: { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30 },
    requestDevice: async () => device,
  };
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => adapter } });
  vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
  vi.stubGlobal('GPUBufferUsage', {
    MAP_READ: 0x1,
    COPY_SRC: 0x4,
    COPY_DST: 0x8,
    UNIFORM: 0x40,
    STORAGE: 0x80,
  });
  return ctl;
}
