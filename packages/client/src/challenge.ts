// Spam checks: the work on a challenge token, the puzzle pictures, and the
// answers. The service asks for these only while it sees invoice spam; see
// `ApiError.challenge` and the checkout's `challenge` and `working` phases.
import { sha256 } from '@noble/hashes/sha2.js';
import { decodeBase64 } from './base64.ts';
import { MAX_POW_BITS, PowError, zeroBits } from './pow.ts';
import { TOKEN_BYTES, type Bitmap, type PuzzleKind } from './schemas.ts';
import { SHA256_SOURCE, aborted, defaultWorkers, runWorkers } from './workers.ts';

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
 * The Web Worker's code, as text. The token is 108 bytes and the nonce 8, so the
 * message is two blocks and only the second changes: the first is compressed
 * once. Worker `i` of `step` tries nonces i, i + step, i + 2·step, ...
 * Every result is checked again with @noble/hashes before it is used.
 */
export const WORKER_SOURCE: string = `${SHA256_SOURCE}self.onmessage = function (event) {
  var m = event.data, token = m.token;
  var mid = new Uint32Array(8), w = new Uint32Array(64);
  expand(words(token.subarray(0, 64)), w);
  rounds(IV, w, mid);
  var tail = new Uint8Array(64);
  tail.set(token.subarray(64, 108));
  tail[52] = 0x80;
  tail[62] = 0x03;
  tail[63] = 0xa0;
  var block = words(tail), out = new Uint32Array(8), count = 0, zeros, i;
  for (var n = m.start; ; n += m.step) {
    block[11] = Math.floor(n / 4294967296);
    block[12] = n % 4294967296;
    expand(block, w);
    rounds(mid, w, out);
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

/** Work in `count` Web Workers, or null when they cannot be started here. */
function inWorkers(token: Uint8Array, bits: number, count: number, opts: SolveOptions): Promise<string> | null {
  const messages = Array.from({ length: count }, (_, start) => ({ token, start, step: count, bits, every: SLICE }));
  return runWorkers(WORKER_SOURCE, messages, {
    onProgress: opts.onProgress,
    signal: opts.signal,
    finish: (_, nonce) => {
      if (!workOk(token, nonce, bits)) throw new PowError('A worker returned work that does not check out.');
      return nonce.toString(16);
    },
    fallback: () => onMainThread(token, bits, opts),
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
