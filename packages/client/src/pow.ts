// NIP-13 proof of work, mined into the request event before it is signed.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { NostrSigner } from '@contextvm/sdk';
import { SHA256_SOURCE, defaultWorkers, runWorkers } from './workers.ts';

/** ContextVM request/response event kind. */
export const CTXVM_KIND = 25910;

export interface UnsignedEvent {
  pubkey?: string;
  kind: number;
  tags: string[][];
  content: string;
  created_at: number;
}

/** Number of leading zero bits of a hex string. */
export function leadingZeroBits(hex: string): number {
  let bits = 0;
  for (const ch of hex) {
    const nibble = parseInt(ch, 16);
    if (nibble === 0) {
      bits += 4;
    } else {
      bits += Math.clz32(nibble) - 28;
      break;
    }
  }
  return bits;
}

/** Leading zero bits of a hash. */
export function zeroBits(hash: Uint8Array): number {
  let bits = 0;
  for (const byte of hash) {
    bits += Math.clz32(byte) - 24;
    if (byte !== 0) break;
  }
  return bits;
}

/** What NIP-01 hashes to make an event's id. */
const serialize = (pubkey: string, ev: UnsignedEvent): string => JSON.stringify([0, pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);

/** NIP-01 event id. */
export function eventId(pubkey: string, ev: UnsignedEvent): string {
  return bytesToHex(sha256(utf8ToBytes(serialize(pubkey, ev))));
}

/** Most work this page will attempt. Beyond this a browser would run for hours. */
export const MAX_POW_BITS = 28;

/** Raised when the required work cannot be produced here. */
export class PowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PowError';
  }
}

/** Raised when the work was not finished within `maxMs`: trying again may succeed. */
export class PowTimeoutError extends PowError {
  constructor() {
    super('Proof of work took too long on this device. Try again.');
    this.name = 'PowTimeoutError';
  }
}

export interface MineOptions {
  /** On the main thread: hashes between yields to the event loop, so the page stays responsive. */
  batch?: number;
  /** Told the number of hashes tried so far, now and then. */
  onProgress?: (hashes: number) => void;
  /** Give up after this long (default 25 seconds), so a tab never mines forever. */
  maxMs?: number;
  /** Clock, in milliseconds (injectable for tests). */
  now?: () => number;
  /**
   * Web Workers to use (default: one less than the device's cores, 1 to 8).
   * 0 mines on the main thread, in batches that leave the page responsive.
   */
  workers?: number;
}

/** Up to this many bits the work is done sooner than workers would start. */
const FEW_BITS = 12;

/** Hashes between a worker's progress reports. */
const REPORT_EVERY = 50_000;

/** Digits of the counter in a nonce, after the number of its lane. */
const DIGITS = 12;

/** The nonce of try `n` in a lane. Lanes never share a nonce, and a lane's all have the same length. */
const nonceOf = (lane: number, n: number): string => `${lane + 1}${String(n).padStart(DIGITS, '0')}`;

/**
 * The code of a mining worker, as text. The event id is the SHA-256 of
 * `message`, and only the nonce's digits in it change: `last` is the offset of
 * the last one. Each try counts them up in place and hashes again from the
 * first block that changed; the content after them keeps its message schedule.
 */
export const MINE_SOURCE: string = `${SHA256_SOURCE}self.onmessage = function (event) {
  var m = event.data, length = m.message.length, last = m.last, i, j, p;
  var padded = new Uint8Array(((length + 72) >>> 6) << 6);
  padded.set(m.message);
  padded[length] = 0x80;
  new DataView(padded.buffer).setUint32(padded.length - 4, length * 8);
  var blocks = [], schedules = [], states = [IV];
  for (i = 0; i < padded.length; i += 64) {
    j = blocks.length;
    blocks.push(words(padded.subarray(i, i + 64)));
    schedules.push(new Uint32Array(64));
    states.push(new Uint32Array(8));
    expand(blocks[j], schedules[j]);
  }
  var end = blocks.length, out = states[end], lastBlock = last >>> 6, from = 0, count = 0, zeros;
  for (var n = 0; ; n++) {
    for (j = from; j <= lastBlock; j++) expand(blocks[j], schedules[j]);
    for (j = from; j < end; j++) rounds(states[j], schedules[j], states[j + 1]);
    count++;
    zeros = Math.clz32(out[0]);
    if (zeros >= m.bits) { self.postMessage({ hashes: count, found: n }); return; }
    if (count === m.every) { self.postMessage({ hashes: count }); count = 0; }
    p = last;
    while (padded[p] === 57) {
      padded[p] = 48;
      blocks[p >>> 6][(p & 63) >>> 2] -= 9 << (24 - 8 * (p & 3));
      p--;
    }
    padded[p]++;
    from = p >>> 6;
    blocks[from][(p & 63) >>> 2] += 1 << (24 - 8 * (p & 3));
  }
};
`;

/**
 * Find a `nonce` tag that gives the event id `bits` leading zero bits. Mines in
 * Web Workers where it can, else on the main thread.
 */
export async function mine(
  pubkey: string,
  ev: UnsignedEvent,
  bits: number,
  opts: MineOptions = {},
): Promise<UnsignedEvent> {
  if (bits > MAX_POW_BITS) {
    throw new PowError(`The service asks for ${bits} bits of proof of work; this app stops at ${MAX_POW_BITS}.`);
  }
  const now = opts.now ?? Date.now;
  // The transport gives up on signing after 30 seconds; stop before that.
  const maxMs = opts.maxMs ?? 25_000;
  const deadline = now() + maxMs;
  const base = ev.tags.filter((t) => t[0] !== 'nonce');
  const withNonce = (nonce: string): UnsignedEvent => ({ ...ev, tags: [...base, ['nonce', nonce, String(bits)]] });

  /** The serialized event of a lane's first try, and the offset of its nonce's last digit. */
  const template = (lane: number): { message: Uint8Array; last: number } => {
    const nonce = nonceOf(lane, 0);
    const head = JSON.stringify([0, pubkey, ev.created_at, ev.kind, [...base, ['nonce', nonce]]]).slice(0, -'"]]]'.length);
    return { message: utf8ToBytes(serialize(pubkey, withNonce(nonce))), last: utf8ToBytes(head).length - 1 };
  };

  const onMainThread = async (): Promise<UnsignedEvent> => {
    const batch = opts.batch ?? 10_000;
    const { message, last } = template(0);
    const start = sha256.create().update(message.subarray(0, last + 1 - DIGITS));
    const rest = message.subarray(last + 1 - DIGITS);
    for (let n = 0; ; n++) {
      if (zeroBits(start.clone().update(rest).digest()) >= bits) return withNonce(nonceOf(0, n));
      if ((n + 1) % batch === 0) {
        if (now() > deadline) throw new PowTimeoutError();
        opts.onProgress?.(n + 1);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      let p = DIGITS - 1;
      while (rest[p] === 57) rest[p--] = 48;
      rest[p]++;
    }
  };

  const count = opts.workers ?? defaultWorkers();
  if (bits <= FEW_BITS || count <= 0) return onMainThread();
  const stop = new AbortController();
  const messages = Array.from({ length: count }, (_, lane) => ({ ...template(lane), bits, every: REPORT_EVERY }));
  const mining = runWorkers(MINE_SOURCE, messages, {
    onProgress: opts.onProgress,
    signal: stop.signal,
    finish: (lane, n) => {
      const mined = withNonce(nonceOf(lane, n));
      if (leadingZeroBits(eventId(pubkey, mined)) < bits) throw new PowError('A worker returned work that does not check out.');
      return mined;
    },
    fallback: onMainThread,
  });
  if (!mining) return onMainThread();
  // Timers hold at most 2^31 - 1 ms; a longer one would fire at once.
  const timer = setTimeout(() => stop.abort(new PowTimeoutError()), Math.min(maxMs, 0x7fff_ffff));
  return mining.finally(() => clearTimeout(timer));
}

/**
 * Finds the work for one event: returns `ev` with a NIP-13 `nonce` tag that
 * gives its id at least `bits` leading zero bits. Kind, content and the other
 * tags must stay as they are; `created_at` may change. `mine` is the built-in
 * one; `notemineMiner` from `@deadhop/client/notemine` is another.
 */
export type Miner = (pubkey: string, ev: UnsignedEvent, bits: number, opts: MineOptions) => Promise<UnsignedEvent>;

const sameTags = (a: string[][], b: string[][]): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Throws unless `mined` is `ev` with at least `bits` of work: same kind and
 * content, the same tags apart from one `nonce` tag committing to `bits` or
 * more, and the original `created_at` or one within a minute of `nowSecs`.
 */
export function checkWork(pubkey: string, ev: UnsignedEvent, mined: UnsignedEvent, bits: number, nowSecs: number): void {
  const nonces = mined.tags.filter((t) => t[0] === 'nonce');
  const ok =
    mined.kind === ev.kind &&
    mined.content === ev.content &&
    sameTags(
      mined.tags.filter((t) => t[0] !== 'nonce'),
      ev.tags.filter((t) => t[0] !== 'nonce'),
    ) &&
    nonces.length === 1 &&
    Number(nonces[0][2]) >= bits &&
    (mined.created_at === ev.created_at || (Number.isInteger(mined.created_at) && Math.abs(mined.created_at - nowSecs) <= 60)) &&
    leadingZeroBits(eventId(pubkey, mined)) >= bits;
  if (!ok) throw new PowError('The miner returned an event without the required work.');
}

/** Only invoice creation costs work; everything else is sent as-is. */
export function needsWork(ev: UnsignedEvent): boolean {
  if (ev.kind !== CTXVM_KIND) return false;
  try {
    const msg = JSON.parse(ev.content);
    return msg?.method === 'tools/call' && msg?.params?.name === 'create_invoice';
  } catch {
    return false;
  }
}

/**
 * Wrap a signer so that invoice-creation requests carry the work the service
 * currently demands. `bits()` is read at signing time; `miner` does the work.
 */
export function powSigner(inner: NostrSigner, bits: () => number, opts: MineOptions = {}, miner: Miner = mine): NostrSigner {
  const now = opts.now ?? Date.now;
  return {
    getPublicKey: () => inner.getPublicKey(),
    nip44: inner.nip44,
    async signEvent(template) {
      const ev = template as UnsignedEvent;
      const required = bits();
      if (required <= 0 || !needsWork(ev)) return inner.signEvent(template);
      const pubkey = await inner.getPublicKey();
      const mined = await miner(pubkey, ev, required, opts);
      // Whatever mined it, never sign (and send) an event the service would refuse.
      checkWork(pubkey, ev, mined, required, Math.floor(now() / 1000));
      return inner.signEvent(mined as typeof template);
    },
  };
}
