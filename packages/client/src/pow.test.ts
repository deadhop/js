import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEventHash, verifyEvent } from 'nostr-tools';
import { PrivateKeySigner } from '@contextvm/sdk';
import { CTXVM_KIND, MAX_POW_BITS, MINE_SOURCE, PowError, PowTimeoutError, checkWork, eventId, leadingZeroBits, mine, needsWork, powSigner, type Miner, type UnsignedEvent } from './pow.ts';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { PUBKEY } from './test-helpers.ts';

const createCall = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_invoice' } });

function template(content = createCall, kind = CTXVM_KIND): UnsignedEvent {
  return { kind, tags: [['p', PUBKEY]], content, created_at: 1_700_000_000 };
}

/** A Web Worker that runs `MINE_SOURCE` in this thread, asynchronously. */
class FakeWorker {
  static made: FakeWorker[] = [];
  static mode: 'mine' | 'blocked' | 'lie' | 'hang' = 'mine';
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
  terminated = false;
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage(data: unknown) {
    setTimeout(() => {
      if (this.terminated || FakeWorker.mode === 'hang') return;
      if (FakeWorker.mode === 'blocked') this.onerror!({ preventDefault: () => undefined });
      else if (FakeWorker.mode === 'lie') this.onmessage!({ data: { hashes: 1, found: 0 } });
      else runWorker(data, (m) => this.onmessage!({ data: m }));
    });
  }
  terminate() {
    this.terminated = true;
  }
}

/** Run the worker's own source text with a stand-in for its global scope. */
function runWorker(data: unknown, postMessage: (m: { hashes: number; found?: number }) => void) {
  const scope: { onmessage?: (e: { data: unknown }) => void; postMessage: typeof postMessage } = { postMessage };
  new Function('self', MINE_SOURCE)(scope);
  scope.onmessage!({ data });
}

function useWorkers(mode: typeof FakeWorker.mode = 'mine') {
  FakeWorker.made = [];
  FakeWorker.mode = mode;
  vi.stubGlobal('Worker', FakeWorker);
}

afterEach(() => vi.unstubAllGlobals());

describe('leadingZeroBits', () => {
  it('counts bits across nibbles', () => {
    expect(leadingZeroBits('ffff')).toBe(0);
    expect(leadingZeroBits('7fff')).toBe(1);
    expect(leadingZeroBits('1fff')).toBe(3);
    expect(leadingZeroBits('0fff')).toBe(4);
    expect(leadingZeroBits('002f')).toBe(10);
    expect(leadingZeroBits('0000')).toBe(16);
  });
});

describe('eventId', () => {
  it('matches the reference NIP-01 implementation', () => {
    const ev = template('say "hi" \n ünïcode');
    expect(eventId(PUBKEY, ev)).toBe(getEventHash({ ...ev, pubkey: PUBKEY }));
  });
});

describe('mine', () => {
  it('finds a nonce and commits to the target', async () => {
    const mined = await mine(PUBKEY, template(), 8);
    expect(leadingZeroBits(eventId(PUBKEY, mined))).toBeGreaterThanOrEqual(8);
    const nonce = mined.tags.at(-1)!;
    expect(nonce[0]).toBe('nonce');
    expect(nonce[2]).toBe('8');
    expect(mined.tags[0]).toEqual(['p', PUBKEY]);
    expect(mined.content).toBe(createCall);
  });

  it('replaces a stale nonce tag and reports progress while yielding', async () => {
    const onProgress = vi.fn();
    const stale = { ...template(), tags: [['nonce', '5', '2'], ['p', PUBKEY]] };
    const mined = await mine(PUBKEY, stale, 10, { batch: 16, onProgress });
    expect(mined.tags.filter((t) => t[0] === 'nonce')).toHaveLength(1);
    expect(leadingZeroBits(eventId(PUBKEY, mined))).toBeGreaterThanOrEqual(10);
    expect(onProgress).toHaveBeenCalled();
    expect(onProgress.mock.calls[0][0]).toBe(16);
  });

  it('refuses absurd difficulty instead of hanging the tab', async () => {
    await expect(mine(PUBKEY, template(), MAX_POW_BITS + 1)).rejects.toBeInstanceOf(PowError);
    await expect(mine(PUBKEY, template(), 64)).rejects.toThrow('this app stops at 28');
  });

  it('gives up after its time limit', async () => {
    let t = 0;
    const slow = mine(PUBKEY, template(), MAX_POW_BITS, { batch: 4, maxMs: 10, now: () => (t += 6) });
    await expect(slow).rejects.toThrow('took too long');
    await expect(slow).rejects.toBeInstanceOf(PowError);
    await expect(slow).rejects.toMatchObject({ name: 'PowTimeoutError' });
  });

  it('yields without a progress callback', async () => {
    const mined = await mine(PUBKEY, template(), 6, { batch: 1 });
    expect(leadingZeroBits(eventId(PUBKEY, mined))).toBeGreaterThanOrEqual(6);
  });
});

describe('the mining worker', () => {
  /** The event as the worker gets it, with `nonce` in it. */
  const message = (nonce: string, content: string) => utf8ToBytes(JSON.stringify([0, PUBKEY, 1_700_000_000, CTXVM_KIND, [['nonce', nonce, '6']], content]));

  it('hashes what NIP-01 hashes, wherever the nonce and the padding fall', () => {
    // 64 lengths before the nonce and after it: every alignment to a block,
    // the nonce across two blocks and the padding in a block of its own.
    for (let shift = 0; shift < 64; shift++) {
      const pubkey = PUBKEY + 'x'.repeat(shift);
      const content = `ünï ₿ ${'y'.repeat(shift)}`;
      // Starts just below a carry through ten digits.
      const first = 1_999_999_999_990;
      const event = (n: number) => ({ kind: CTXVM_KIND, tags: [['nonce', String(first + n), '6']], content, created_at: 1_700_000_000 });
      const bytes = utf8ToBytes(JSON.stringify([0, pubkey, 1_700_000_000, CTXVM_KIND, event(0).tags, content]));
      const last = JSON.stringify([0, pubkey, 1_700_000_000, CTXVM_KIND, [['nonce', String(first)]]]).length - 5;
      let expected = 0;
      while (leadingZeroBits(eventId(pubkey, event(expected))) < 6) expected++;
      const posted: Array<{ hashes: number; found?: number }> = [];
      runWorker({ message: bytes, last, bits: 6, every: 1_000_000 }, (m) => posted.push(m));
      expect(posted, String(shift)).toEqual([{ hashes: expected + 1, found: expected }]);
    }
  });

  it('reports progress every so many hashes', () => {
    const posted: Array<{ hashes: number; found?: number }> = [];
    const bytes = message('1000', 'x');
    runWorker({ message: bytes, last: bytes.length - ',"6"]],"x"]'.length - 2, bits: 8, every: 3 }, (m) => posted.push(m));
    expect(posted.length).toBeGreaterThan(1);
    expect(posted.slice(0, -1).every((m) => m.hashes === 3 && m.found === undefined)).toBe(true);
    expect(posted.at(-1)!.found).toBe(posted.reduce((sum, m) => sum + m.hashes, 0) - 1);
  });
});

describe('mine in Web Workers', () => {
  it('is the default, one worker per spare core, each with nonces of its own', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
    useWorkers();
    const onProgress = vi.fn();
    const ev = { ...template('a memo with ₿ and "quotes"'), tags: [['nonce', '5', '2'], ['p', PUBKEY]] };
    const mined = await mine(PUBKEY, ev, 13, { onProgress });
    expect(() => checkWork(PUBKEY, ev, mined, 13, ev.created_at)).not.toThrow();
    expect(FakeWorker.made).toHaveLength(3);
    expect(FakeWorker.made.every((w) => w.terminated)).toBe(true);
    expect(onProgress).toHaveBeenCalled();
  });

  it('uses the workers it is told to, and none for a little work', async () => {
    useWorkers();
    await mine(PUBKEY, template(), 13, { workers: 2 });
    expect(FakeWorker.made).toHaveLength(2);
    useWorkers();
    await mine(PUBKEY, template(), 13, { workers: 0 });
    await mine(PUBKEY, template(), 12, { workers: 2 });
    expect(FakeWorker.made).toHaveLength(0);
  });

  it('mines on the main thread when a policy blocks the workers', async () => {
    useWorkers('blocked');
    const mined = await mine(PUBKEY, template(), 13, { workers: 2 });
    expect(leadingZeroBits(eventId(PUBKEY, mined))).toBeGreaterThanOrEqual(13);
    expect(FakeWorker.made).toHaveLength(2);
  });

  it('gives up after its time limit and stops the workers', async () => {
    useWorkers('hang');
    await expect(mine(PUBKEY, template(), 20, { workers: 2, maxMs: 5 })).rejects.toBeInstanceOf(PowTimeoutError);
    expect(FakeWorker.made.every((w) => w.terminated)).toBe(true);
  });

  it('never returns work that does not check out', async () => {
    useWorkers('lie');
    await expect(mine(PUBKEY, template(), 28, { workers: 1 })).rejects.toThrow('does not check out');
  });
});

describe('needsWork', () => {
  it('is true only for create_invoice tool calls', () => {
    expect(needsWork(template())).toBe(true);
    expect(needsWork(template(createCall, 1))).toBe(false);
    expect(needsWork(template(JSON.stringify({ method: 'tools/call', params: { name: 'get_invoice' } })))).toBe(false);
    expect(needsWork(template(JSON.stringify({ method: 'tools/list' })))).toBe(false);
    expect(needsWork(template(JSON.stringify({ method: 'tools/call' })))).toBe(false);
    expect(needsWork(template('null'))).toBe(false);
    expect(needsWork(template('not json'))).toBe(false);
  });
});

describe('powSigner', () => {
  it('mines invoice requests and leaves everything else untouched', async () => {
    const inner = new PrivateKeySigner();
    let bits = 8;
    const signer = powSigner(inner, () => bits);
    expect(await signer.getPublicKey()).toBe(await inner.getPublicKey());
    expect(signer.nip44).toBe(inner.nip44);

    const signed = await signer.signEvent(template() as never);
    expect(verifyEvent(signed)).toBe(true);
    expect(leadingZeroBits(signed.id)).toBeGreaterThanOrEqual(8);
    expect(signed.tags.some((t) => t[0] === 'nonce' && t[2] === '8')).toBe(true);

    const other = await signer.signEvent(template(JSON.stringify({ method: 'tools/list' })) as never);
    expect(verifyEvent(other)).toBe(true);
    expect(other.tags.some((t) => t[0] === 'nonce')).toBe(false);

    bits = 0;
    const free = await signer.signEvent(template() as never);
    expect(free.tags.some((t) => t[0] === 'nonce')).toBe(false);
  });
});

describe('checkWork', () => {
  const NOW = 1_700_000_000;
  it('accepts real work, with the original or a fresh created_at', async () => {
    const mined = await mine(PUBKEY, template(), 8);
    expect(() => checkWork(PUBKEY, template(), mined, 8, NOW)).not.toThrow();
    expect(() => checkWork(PUBKEY, template(), mined, 8, NOW + 3600)).not.toThrow();
    const later = await mine(PUBKEY, { ...template(), created_at: NOW + 30 }, 8);
    expect(() => checkWork(PUBKEY, template(), later, 8, NOW)).not.toThrow();
  });

  it('refuses anything the service would refuse, or that changes the request', async () => {
    const ev = template();
    const mined = await mine(PUBKEY, ev, 8);
    const bad: UnsignedEvent[] = [
      { ...mined, kind: 1 },
      { ...mined, content: '{}' },
      { ...mined, tags: mined.tags.filter((t) => t[0] !== 'p') },
      { ...mined, tags: [...mined.tags, ['p', 'f'.repeat(64)]] },
      { ...mined, tags: mined.tags.filter((t) => t[0] !== 'nonce') },
      { ...mined, tags: [...mined.tags, ['nonce', '1', '8']] },
      { ...mined, tags: mined.tags.map((t) => (t[0] === 'nonce' ? [t[0], t[1], '7'] : t)) },
      { ...mined, tags: mined.tags.map((t) => (t[0] === 'nonce' ? [t[0], t[1]] : t)) },
      { ...mined, created_at: NOW + 61 },
      { ...mined, created_at: NOW + 0.5 },
    ];
    for (const b of bad) expect(() => checkWork(PUBKEY, ev, b, 8, NOW), JSON.stringify(b)).toThrow(PowError);
    // Not enough leading zeros for 30 bits, even though the tag claims it.
    const claims = { ...mined, tags: mined.tags.map((t) => (t[0] === 'nonce' ? [t[0], t[1], '30'] : t)) };
    expect(() => checkWork(PUBKEY, ev, claims, 30, NOW)).toThrow('without the required work');
  });
});

describe('powSigner with another miner', () => {
  it('uses the given miner and passes it the options', async () => {
    const inner = new PrivateKeySigner();
    const opts = { batch: 7 };
    const miner = vi.fn<Miner>((pubkey, ev, bits, o) => mine(pubkey, ev, bits, o));
    const signer = powSigner(inner, () => 8, opts, miner);
    const signed = await signer.signEvent(template() as never);
    expect(verifyEvent(signed)).toBe(true);
    expect(miner).toHaveBeenCalledWith(await inner.getPublicKey(), expect.objectContaining({ kind: CTXVM_KIND }), 8, opts);
  });

  it('never signs what a broken miner returns', async () => {
    const inner = new PrivateKeySigner();
    const sign = vi.spyOn(inner, 'signEvent');
    const signer = powSigner(inner, () => 8, { now: () => 1_700_000_000_000 }, async (_pk, ev) => ev);
    await expect(signer.signEvent(template() as never)).rejects.toBeInstanceOf(PowError);
    expect(sign).not.toHaveBeenCalled();
  });
});
