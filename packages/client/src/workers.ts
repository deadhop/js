// Hashing in Web Workers, shared by the proof of work on a request (pow.ts) and
// the work on a spam check's token (challenge.ts).

/**
 * SHA-256 as text, for the start of a worker's source: a Blob URL worker cannot
 * import modules, so it carries its own. `expand` makes a block's message
 * schedule, `rounds` runs it on a state, so a schedule that does not change is
 * made only once. Whatever a worker finds is checked again with @noble/hashes.
 */
export const SHA256_SOURCE: string = `"use strict";
var K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
var IV = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
function expand(block, w) {
  var i, x, y, s0, s1;
  for (i = 0; i < 16; i++) w[i] = block[i];
  for (i = 16; i < 64; i++) {
    x = w[i - 15];
    y = w[i - 2];
    s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }
}
function rounds(state, w, out) {
  var i, s0, s1, t1, t2;
  var a = state[0], b = state[1], c = state[2], d = state[3], e = state[4], f = state[5], g = state[6], h = state[7];
  for (i = 0; i < 64; i++) {
    s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
    s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  out[0] = state[0] + a; out[1] = state[1] + b; out[2] = state[2] + c; out[3] = state[3] + d;
  out[4] = state[4] + e; out[5] = state[5] + f; out[6] = state[6] + g; out[7] = state[7] + h;
}
function words(bytes) {
  var w = new Uint32Array(16);
  for (var i = 0; i < 16; i++) w[i] = (bytes[i * 4] << 24) | (bytes[i * 4 + 1] << 16) | (bytes[i * 4 + 2] << 8) | bytes[i * 4 + 3];
  return w;
}
`;

/** What a worker reports: hashes since its last message and, at the end, its find. */
export interface WorkerReport {
  hashes: number;
  found?: number;
}

/** The part of a Web Worker used here. */
interface WorkerLike {
  onmessage: ((event: { data: WorkerReport }) => void) | null;
  onerror: ((event: { preventDefault(): void }) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

/** One less than the device's cores, from 1 to 8. */
export function defaultWorkers(): number {
  const cores = globalThis.navigator?.hardwareConcurrency || 2;
  return Math.max(1, Math.min(8, cores - 1));
}

/** Why `signal` was aborted, always as an error. */
export function aborted(signal: AbortSignal): unknown {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The work was stopped.', 'AbortError');
}

/** What `runWorkers` needs besides the workers' code and messages. */
export interface WorkerJob<T> {
  /** Told the number of hashes tried so far, by all workers. */
  onProgress?: (hashes: number) => void;
  /** Stops the workers; the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Turns worker `index`'s find into the result, or throws when it is wrong. */
  finish: (index: number, found: number) => T;
  /** Does the work elsewhere when a worker fails to load (a policy that blocks it, for one). */
  fallback: () => Promise<T>;
}

/**
 * Run `source` in one Web Worker per message and take the first find. Null when
 * workers cannot be started here.
 */
export function runWorkers<T>(source: string, messages: unknown[], job: WorkerJob<T>): Promise<T> | null {
  // Reached through globalThis so the package type-checks without the DOM library (JSR).
  const Worker = (globalThis as { Worker?: new (url: string) => WorkerLike }).Worker;
  if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL.createObjectURL !== 'function') return null;
  let url = '';
  const workers: WorkerLike[] = [];
  try {
    url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    for (let i = 0; i < messages.length; i++) workers.push(new Worker(url));
  } catch {
    // A Content-Security-Policy without `worker-src blob:`, for one.
    for (const w of workers) w.terminate();
    if (url) URL.revokeObjectURL(url);
    return null;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let total = 0;
    const signal = job.signal;
    const stop = () => {
      settled = true;
      for (const w of workers) w.terminate();
      URL.revokeObjectURL(url);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      stop();
      reject(aborted(signal as AbortSignal));
    };
    signal?.addEventListener('abort', onAbort);
    workers.forEach((w, i) => {
      w.onmessage = ({ data }) => {
        if (settled) return;
        total += data.hashes;
        job.onProgress?.(total);
        if (data.found === undefined) return;
        stop();
        try {
          resolve(job.finish(i, data.found));
        } catch (e) {
          reject(e);
        }
      };
      w.onerror = (event) => {
        if (settled) return;
        event.preventDefault();
        stop();
        job.fallback().then(resolve, reject);
      };
      w.postMessage(messages[i]);
    });
  });
}
