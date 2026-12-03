// Spam checks: the work on a challenge token, the puzzle pictures, and the
// answers. The service asks for these only while it sees invoice spam; see
// `ApiError.challenge` and the checkout's `challenge` and `working` phases.
import { sha256 } from '@noble/hashes/sha2.js';
import { decodeBase64 } from './base64.ts';
import { MAX_POW_BITS, PowError } from './pow.ts';
import { TOKEN_BYTES, type Bitmap, type PuzzleKind } from './schemas.ts';

/** Options for `solveWork`. */
export interface SolveOptions {
  /** Told the number of hashes tried so far, now and then. */
  onProgress?: (hashes: number) => void;
  /** Stops the work; the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * Web Workers to use (default: one less than the device's cores, 1 to 8).
   * 0 works on the main thread, in slices that leave the page responsive.
   */
  workers?: number;
}

/** Leading zero bits of a hash. */
function zeroBits(hash: Uint8Array): number {
  let bits = 0;
  for (const byte of hash) {
    bits += Math.clz32(byte) - 24;
    if (byte !== 0) break;
  }
  return bits;
}

/** The nonce as the service reads it: 8 bytes, big-endian. */
function nonceBytes(n: number): Uint8Array {
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setUint32(0, Math.floor(n / 0x1_0000_0000));
  view.setUint32(4, n >>> 0);
  return out;
}

/** Whether `nonce` is `bits` of work on `token` (the service's own check). */
export function workOk(token: Uint8Array, nonce: number, bits: number): boolean {
  return zeroBits(sha256.create().update(token).update(nonceBytes(nonce)).digest()) >= bits;
}

function aborted(signal: AbortSignal): unknown {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The work was stopped.', 'AbortError');
}

/** Hashes between progress reports and, on the main thread, between yields. */
const SLICE = 8192;

/** Work on the main thread: from nonce 0 up, yielding to the event loop between slices. */
async function onMainThread(token: Uint8Array, bits: number, opts: SolveOptions): Promise<string> {
  const base = sha256.create().update(token);
  for (let n = 0; ; n++) {
    if (zeroBits(base.clone().update(nonceBytes(n)).digest()) >= bits) return n.toString(16);
    if ((n + 1) % SLICE === 0) {
      opts.onProgress?.(n + 1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (opts.signal?.aborted) throw aborted(opts.signal);
    }
  }
}

/**
 * The Web Worker's code, as text: a Blob URL worker cannot import modules, so
 * it carries its own SHA-256. The token is 108 bytes and the nonce 8, so the
 * message is two blocks and only the second changes: the first is compressed
 * once. Worker `i` of `step` tries nonces i, i + step, i + 2·step, ...
 * Every result is checked again with @noble/hashes before it is used.
 */
export const WORKER_SOURCE: string = `"use strict";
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
var W = new Uint32Array(64);
function compress(state, block, out) {
  var i, x, y, s0, s1, t1, t2;
  for (i = 0; i < 16; i++) W[i] = block[i];
  for (i = 16; i < 64; i++) {
    x = W[i - 15];
    y = W[i - 2];
    s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  var a = state[0], b = state[1], c = state[2], d = state[3], e = state[4], f = state[5], g = state[6], h = state[7];
  for (i = 0; i < 64; i++) {
    s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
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
self.onmessage = function (event) {
  var m = event.data, token = m.token;
  var mid = new Uint32Array(8);
  compress(IV, words(token.subarray(0, 64)), mid);
  var tail = new Uint8Array(64);
  tail.set(token.subarray(64, 108));
  tail[52] = 0x80;
  tail[62] = 0x03;
  tail[63] = 0xa0;
  var block = words(tail), out = new Uint32Array(8), count = 0, zeros, i;
  for (var n = m.start; ; n += m.step) {
    block[11] = Math.floor(n / 4294967296);
    block[12] = n % 4294967296;
    compress(mid, block, out);
    count++;
    zeros = 0;
    for (i = 0; i < 8; i++) {
      if (out[i] !== 0) { zeros += Math.clz32(out[i]); break; }
      zeros += 32;
    }
    if (zeros >= m.bits) { self.postMessage({ hashes: count, found: n }); return; }
    if (count === m.every) { self.postMessage({ hashes: count }); count = 0; }
  }
};
`;

/** The part of a Web Worker used here. */
interface WorkerLike {
  onmessage: ((event: { data: { hashes: number; found?: number } }) => void) | null;
  onerror: ((event: { preventDefault(): void }) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

function defaultWorkers(): number {
  const cores = globalThis.navigator?.hardwareConcurrency || 2;
  return Math.max(1, Math.min(8, cores - 1));
}

/** Work in `count` Web Workers, or null when they cannot be started here. */
function inWorkers(token: Uint8Array, bits: number, count: number, opts: SolveOptions): Promise<string> | null {
  const Worker = (globalThis as { Worker?: new (url: string) => WorkerLike }).Worker;
  if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL.createObjectURL !== 'function') return null;
  let url = '';
  const workers: WorkerLike[] = [];
  try {
    url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    for (let i = 0; i < count; i++) workers.push(new Worker(url));
  } catch {
    // A Content-Security-Policy without `worker-src blob:`, for one.
    for (const w of workers) w.terminate();
    if (url) URL.revokeObjectURL(url);
    return null;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let total = 0;
    const signal = opts.signal;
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
        opts.onProgress?.(total);
        if (data.found === undefined) return;
        stop();
        if (workOk(token, data.found, bits)) resolve(data.found.toString(16));
        else reject(new PowError('A worker returned work that does not check out.'));
      };
      // A worker that cannot load (a policy that blocks it, for one): do the work here instead.
      w.onerror = (event) => {
        if (settled) return;
        event.preventDefault();
        stop();
        onMainThread(token, bits, opts).then(resolve, reject);
      };
      w.postMessage({ token, start: i, step: count, bits, every: SLICE });
    });
  });
}

/**
 * Find a nonce that makes SHA-256(token bytes ‖ nonce as 8 big-endian bytes)
 * start with `bits` zero bits, as the service checks it. Resolves with the
 * nonce in lowercase hex, as `create_invoice`'s `challenge.nonce` takes it.
 * Runs in Web Workers where it can, else on the main thread. Refuses more
 * than 28 bits (hours of work in a browser).
 */
export async function solveWork(token: string, bits: number, opts: SolveOptions = {}): Promise<string> {
  if (!Number.isInteger(bits) || bits < 0 || bits > MAX_POW_BITS) {
    throw new PowError(`The service asks for ${bits} bits of work; this app stops at ${MAX_POW_BITS}.`);
  }
  const bytes = decodeBase64(token, true);
  if (bytes?.length !== TOKEN_BYTES) throw new PowError('The challenge token is malformed.');
  if (opts.signal?.aborted) throw aborted(opts.signal);
  const count = opts.workers ?? defaultWorkers();
  return (count > 0 && inWorkers(bytes, bits, count, opts)) || onMainThread(bytes, bits, opts);
}

/** The grey level (0 to 3) of every pixel of `bitmap`, row by row. */
export function decodeBitmap(bitmap: Bitmap): Uint8Array {
  const bytes = decodeBase64(bitmap.px, false);
  const size = bitmap.w * bitmap.h;
  if (bytes?.length !== Math.ceil(size / 4)) throw new Error('The picture does not match its size.');
  const levels = new Uint8Array(size);
  for (let i = 0; i < size; i++) levels[i] = (bytes[i >> 2] >> (6 - 2 * (i & 3))) & 3;
  return levels;
}

/** Colours for grey levels 0 (background), 1 (noise), 2 (secondary ink) and 3 (ink). */
export type Palette = [string, string, string, string];

/** Default palette, used where `--deadhop-check-0` to `-3` are not set. */
export const CHECK_PALETTE: Palette = ['#ffffff', '#c4c9cc', '#6b7378', '#16191b'];

/** The part of an element `checkPalette` uses (any `HTMLElement` has it). */
export interface StyledLike {
  style: { color: string };
}

/** The part of a canvas `paintBitmap` uses (an `HTMLCanvasElement` has it). */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: '2d'): CanvasContextLike | null;
}

/** The part of a 2D context `paintBitmap` uses. */
export interface CanvasContextLike {
  fillStyle: unknown;
  createImageData(width: number, height: number): { data: Uint8ClampedArray };
  putImageData(image: { data: Uint8ClampedArray }, x: number, y: number): void;
}

type Rgba = [number, number, number, number];

/** `#rrggbb`, `rgb()` or `rgba()` (as canvases and computed styles write colours) as RGBA bytes. */
function parseColour(text: string): Rgba | null {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text);
  if (hex) return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16), 255];
  const fn = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(text);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 255 : Math.round(Number(fn[4]) * 255)];
  return null;
}

/**
 * A CSS colour as RGBA bytes, letting the canvas parse it. A colour it cannot
 * parse gives `fallback` (a `#rrggbb` default), never black: a picture in one
 * colour could not be solved.
 */
function rgba(ctx: CanvasContextLike, colour: string, fallback: string): Rgba {
  ctx.fillStyle = fallback;
  ctx.fillStyle = colour;
  return parseColour(String(ctx.fillStyle)) ?? (parseColour(fallback) as Rgba);
}

/**
 * Paint `bitmap` onto `canvas` at its own size (scale it with CSS), one colour
 * of `palette` per grey level. Pixels only: no markup, images or URLs.
 */
export function paintBitmap(canvas: CanvasLike, bitmap: Bitmap, palette: Palette): void {
  const levels = decodeBitmap(bitmap);
  canvas.width = bitmap.w;
  canvas.height = bitmap.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const colours = palette.map((c, i) => rgba(ctx, c, CHECK_PALETTE[i]));
  const image = ctx.createImageData(bitmap.w, bitmap.h);
  levels.forEach((level, i) => image.data.set(colours[level], i * 4));
  ctx.putImageData(image, 0, 0);
}

/**
 * The palette for a picture in `element` (its canvas): the CSS custom
 * properties `--deadhop-check-0` to `--deadhop-check-3`, or `CHECK_PALETTE` for
 * any not set. Each is resolved as the browser resolves a `color` there, so
 * `light-dark()` and other colour functions arrive as plain `rgb()`.
 */
export function checkPalette(element: StyledLike): Palette {
  // Reached through globalThis so the package type-checks without the DOM library (JSR).
  const view = globalThis as unknown as { getComputedStyle(e: StyledLike): { color: string } };
  const before = element.style.color;
  const palette = CHECK_PALETTE.map((fallback, i) => {
    element.style.color = `var(--deadhop-check-${i}, ${fallback})`;
    return view.getComputedStyle(element).color || fallback;
  });
  element.style.color = before;
  return palette as Palette;
}

/** Steps in a full turn of an `upright` puzzle. */
export const TURN_STEPS = 24;

/**
 * An answer as the service compares it: `characters` without whitespace and
 * in capitals; `upright` as steps 0 to 23; `count` as a plain number; `odd` as
 * two tile numbers (from 0), ascending: `2,10`. At most 16 characters.
 */
export function normaliseAnswer(kind: PuzzleKind, raw: string): string {
  const text = raw.trim();
  let out: string;
  if (kind === 'characters') {
    out = raw.replace(/\s+/g, '').toUpperCase();
  } else if (kind === 'odd') {
    const tiles = text.split(/[\s,]+/).filter((t) => /^\d+$/.test(t));
    out = [...new Set(tiles.map(Number))].sort((a, b) => a - b).join(',');
  } else if (/^-?\d+$/.test(text)) {
    const n = Number(text);
    out = String(kind === 'upright' ? ((n % TURN_STEPS) + TURN_STEPS) % TURN_STEPS : n);
  } else {
    out = text;
  }
  return out.slice(0, 16);
}
