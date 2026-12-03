import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from './base64.ts';
import {
  CHECK_PALETTE,
  WORKER_SOURCE,
  checkPalette,
  decodeBitmap,
  normaliseAnswer,
  paintBitmap,
  solveWork,
  workOk,
  type CanvasContextLike,
} from './challenge.ts';
import { PowError } from './pow.ts';
import { CHALLENGE_NONCE, CHALLENGE_TOKEN, bitmap } from '../../shared/test/challenge.ts';

const TOKEN = decodeBase64(CHALLENGE_TOKEN, true)!;

/** Run the worker's own source text with a stand-in for its global scope. */
function runWorker(data: Record<string, unknown>): Array<{ hashes: number; found?: number }> {
  const posted: Array<{ hashes: number; found?: number }> = [];
  const scope: { onmessage?: (e: { data: unknown }) => void; postMessage: (m: { hashes: number; found?: number }) => void } = {
    postMessage: (m) => posted.push(m),
  };
  new Function('self', WORKER_SOURCE)(scope);
  scope.onmessage!({ data: { token: TOKEN, every: 1_000_000, ...data } });
  return posted;
}

/** A Web Worker that runs `WORKER_SOURCE` in this thread, asynchronously. */
class FakeWorker {
  static made: FakeWorker[] = [];
  static failing = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
  terminated = false;
  scope: { onmessage?: (e: { data: unknown }) => void; postMessage: (m: unknown) => void };
  constructor(readonly url: string) {
    FakeWorker.made.push(this);
    this.scope = { postMessage: (m) => setTimeout(() => this.onmessage?.({ data: m })) };
    new Function('self', WORKER_SOURCE)(this.scope);
  }
  postMessage(data: unknown) {
    setTimeout(() => {
      if (FakeWorker.failing) this.onerror?.({ preventDefault: vi.fn() });
      else this.scope.onmessage!({ data });
    });
  }
  terminate() {
    this.terminated = true;
  }
}

function useWorkers() {
  FakeWorker.made = [];
  FakeWorker.failing = false;
  vi.stubGlobal('Worker', FakeWorker);
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:work');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  return { create, revoke };
}

afterEach(() => vi.unstubAllGlobals());

describe('the worker source', () => {
  it('finds the same work as SHA-256 over token and nonce, in its own lane', () => {
    for (const [start, step, bits] of [
      [0, 1, 16],
      [0, 1, 6],
      [1, 3, 10],
      [5, 7, 12],
    ]) {
      const posted = runWorker({ start, step, bits });
      const found = posted.at(-1)!.found!;
      expect(workOk(TOKEN, found, bits), `${start}/${step}/${bits}`).toBe(true);
      expect((found - start) % step).toBe(0);
      for (let n = start; n < found; n += step) expect(workOk(TOKEN, n, bits)).toBe(false);
    }
    expect(runWorker({ start: 0, step: 1, bits: 16 }).at(-1)).toEqual({ hashes: 3, found: Number.parseInt(CHALLENGE_NONCE, 16) });
  });

  it('reports progress every so many hashes', () => {
    const posted = runWorker({ start: 0, step: 1, bits: 12, every: 2 });
    expect(posted.slice(0, -1).every((m) => m.hashes === 2 && m.found === undefined)).toBe(true);
    // Nonces past 2^32 go in the high word.
    const high = runWorker({ start: 2 ** 32, step: 1, bits: 4 }).at(-1)!.found!;
    expect(workOk(TOKEN, high, 4)).toBe(true);
    expect(high).toBeGreaterThanOrEqual(2 ** 32);
  });
});

describe('solveWork', () => {
  it('works on the main thread when asked, or when there are no workers', async () => {
    expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 0 })).toBe(CHALLENGE_NONCE);
    expect(await solveWork(CHALLENGE_TOKEN, 0)).toBe('0');
    const progress: number[] = [];
    const nonce = await solveWork(CHALLENGE_TOKEN, 14, { workers: 0, onProgress: (h) => progress.push(h) });
    expect(workOk(TOKEN, Number.parseInt(nonce, 16), 14)).toBe(true);
    expect(nonce).toMatch(/^[0-9a-f]{1,16}$/);
    // Past several slices, without a signal: the first 19-bit nonce is 38189.
    const slices: number[] = [];
    expect(await solveWork(CHALLENGE_TOKEN, 19, { workers: 0, onProgress: (h) => slices.push(h) })).toBe('952d');
    expect(slices).toEqual([8192, 16384, 24576, 32768]);
    expect(await solveWork(CHALLENGE_TOKEN, 19, { workers: 0 })).toBe('952d');
  });

  it('reports progress and can be stopped between slices', async () => {
    const stop = new AbortController();
    const progress: number[] = [];
    // 28 bits never finishes in a test: stop after the first slice.
    const work = solveWork(CHALLENGE_TOKEN, 28, { workers: 0, signal: stop.signal, onProgress: (h) => (progress.push(h), stop.abort()) });
    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
    expect(progress).toEqual([8192]);
    const why = new AbortController();
    why.abort('left the page');
    await expect(solveWork(CHALLENGE_TOKEN, 8, { signal: why.signal })).rejects.toMatchObject({ name: 'AbortError', message: 'The work was stopped.' });
  });

  it('refuses impossible work and malformed tokens', async () => {
    for (const bits of [29, -1, 1.5]) await expect(solveWork(CHALLENGE_TOKEN, bits)).rejects.toBeInstanceOf(PowError);
    await expect(solveWork('abc', 8)).rejects.toThrow('malformed');
    await expect(solveWork(`${CHALLENGE_TOKEN}AAAA`, 8)).rejects.toThrow('malformed');
  });

  it('works in Web Workers, each in its own lane, and checks their answer', async () => {
    const { create, revoke } = useWorkers();
    const progress: number[] = [];
    const nonce = await solveWork(CHALLENGE_TOKEN, 16, { workers: 3, onProgress: (h) => progress.push(h) });
    expect(workOk(TOKEN, Number.parseInt(nonce, 16), 16)).toBe(true);
    expect(FakeWorker.made).toHaveLength(3);
    expect(FakeWorker.made.every((w) => w.terminated && w.url === 'blob:work')).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:work');
    expect(progress.length).toBeGreaterThan(0);

    // Messages after the answer are ignored.
    FakeWorker.made[0].onmessage!({ data: { hashes: 5, found: 1 } });

    // A worker that lies is caught.
    FakeWorker.made = [];
    const lying = solveWork(CHALLENGE_TOKEN, 16, { workers: 1 });
    FakeWorker.made[0].scope.onmessage = () => FakeWorker.made[0].onmessage!({ data: { hashes: 1, found: 0 } });
    await expect(lying).rejects.toThrow('does not check out');
  });

  it('uses as many workers as the device has cores, less one, from 1 to 8', async () => {
    useWorkers();
    for (const [cores, expected] of [
      [4, 3],
      [32, 8],
      [0, 1],
    ]) {
      FakeWorker.made = [];
      vi.stubGlobal('navigator', { hardwareConcurrency: cores });
      await solveWork(CHALLENGE_TOKEN, 4);
      expect(FakeWorker.made).toHaveLength(expected);
    }
    FakeWorker.made = [];
    vi.stubGlobal('navigator', undefined);
    await solveWork(CHALLENGE_TOKEN, 4);
    expect(FakeWorker.made).toHaveLength(1);
  });

  it('stops the workers when aborted', async () => {
    useWorkers();
    const stop = new AbortController();
    const work = solveWork(CHALLENGE_TOKEN, 28, { workers: 2, signal: stop.signal });
    stop.abort();
    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeWorker.made.every((w) => w.terminated)).toBe(true);
  });

  it('falls back to the main thread when workers cannot start or load', async () => {
    const { create, revoke } = useWorkers();
    FakeWorker.failing = true;
    expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 2 })).toBe(CHALLENGE_NONCE);
    expect(revoke).toHaveBeenCalled();

    // The constructor throws (a Content-Security-Policy, say).
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('blocked');
        }
      },
    );
    revoke.mockClear();
    expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 2 })).toBe(CHALLENGE_NONCE);
    expect(revoke).toHaveBeenCalledWith('blob:work');

    // Even the second worker failing terminates the first.
    let made = 0;
    const terminate = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        terminate = terminate;
        constructor() {
          if (++made > 1) throw new Error('blocked');
        }
      },
    );
    expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 2 })).toBe(CHALLENGE_NONCE);
    expect(terminate).toHaveBeenCalledTimes(1);

    // No Blob URLs at all.
    create.mockImplementation(() => {
      throw new Error('no blobs');
    });
    revoke.mockClear();
    expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 2 })).toBe(CHALLENGE_NONCE);
    expect(revoke).not.toHaveBeenCalled();

    // A second error after falling back is ignored.
    useWorkers();
    FakeWorker.failing = true;
    const work = solveWork(CHALLENGE_TOKEN, 16, { workers: 1 });
    await vi.waitFor(() => expect(FakeWorker.made[0]?.terminated).toBe(true));
    FakeWorker.made[0].onerror!({ preventDefault: vi.fn() });
    expect(await work).toBe(CHALLENGE_NONCE);
  });

  it('does not try workers where Blob or object URLs are missing', async () => {
    useWorkers();
    vi.stubGlobal('Blob', undefined);
    expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 2 })).toBe(CHALLENGE_NONCE);
    vi.unstubAllGlobals();
    vi.stubGlobal('Worker', FakeWorker);
    const createObjectURL = URL.createObjectURL;
    // @ts-expect-error: a runtime without object URLs
    URL.createObjectURL = undefined;
    try {
      FakeWorker.made = [];
      expect(await solveWork(CHALLENGE_TOKEN, 16, { workers: 2 })).toBe(CHALLENGE_NONCE);
      expect(FakeWorker.made).toHaveLength(0);
    } finally {
      URL.createObjectURL = createObjectURL;
    }
  });
});

describe('pictures', () => {
  it('decodes 2 bits a pixel, first pixel in the high bits, rows unpadded', () => {
    // 17 × 16: rows do not end on a byte boundary.
    const b = bitmap(17, 16);
    const levels = decodeBitmap(b);
    expect(levels).toHaveLength(17 * 16);
    expect(levels[0]).toBe(3);
    expect(levels[17 + 1]).toBe(2);
    expect(levels[17 + 2]).toBe(0);
    expect(decodeBitmap({ w: 16, h: 16, depth: 2, px: btoa(String.fromCharCode(0b11100100, ...new Array(63).fill(0))) }).slice(0, 4)).toEqual(
      new Uint8Array([3, 2, 1, 0]),
    );
    expect(() => decodeBitmap({ ...b, w: 18 })).toThrow('does not match');
    expect(() => decodeBitmap({ ...b, px: '!' })).toThrow('does not match');
  });

  function context(): CanvasContextLike & { put: ReturnType<typeof vi.fn>; image: { data: Uint8ClampedArray } | null } {
    // Parses colours the way a canvas does: hex stays, anything else as given.
    const ctx = {
      fillStyle: '' as unknown,
      image: null as { data: Uint8ClampedArray } | null,
      put: vi.fn(),
      createImageData(w: number, h: number) {
        ctx.image = { data: new Uint8ClampedArray(w * h * 4) };
        return ctx.image;
      },
      putImageData(image: { data: Uint8ClampedArray }, x: number, y: number) {
        ctx.put(image, x, y);
      },
    };
    return ctx;
  }

  it('paints each grey level in its palette colour', () => {
    const ctx = context();
    const canvas = { width: 0, height: 0, getContext: vi.fn(() => ctx) };
    paintBitmap(canvas, bitmap(16, 16), ['#ffffff', 'rgba(1, 2, 3, 0.5)', 'rgb(4,5,6)', 'oklch(0 0 0)']);
    expect(canvas).toMatchObject({ width: 16, height: 16 });
    expect(canvas.getContext).toHaveBeenCalledWith('2d');
    expect(ctx.put).toHaveBeenCalledWith(ctx.image, 0, 0);
    const px = (i: number) => [...ctx.image!.data.slice(i * 4, i * 4 + 4)];
    expect(px(0)).toEqual([0x16, 0x19, 0x1b, 255]); // ink: a colour this canvas cannot parse falls back to the default ink
    expect(px(17)).toEqual([4, 5, 6, 255]); // secondary ink on the diagonal
    expect(px(18)).toEqual([255, 255, 255, 255]); // background
    expect(px(20)).toEqual([1, 2, 3, 128]); // noise
  });

  it('paints nothing without a 2D context', () => {
    const canvas = { width: 0, height: 0, getContext: () => null };
    paintBitmap(canvas, bitmap(), CHECK_PALETTE);
    expect(canvas.width).toBe(16);
  });

  it('resolves the palette from CSS custom properties, as computed colours', () => {
    const el = { style: { color: 'red' } } as unknown as HTMLElement;
    const seen: string[] = [];
    // Resolved like a browser: level 0 is set (to light-dark(), resolved to rgb), 1 resolves to nothing.
    const resolved: Record<string, string> = {
      '--deadhop-check-0': 'rgb(14, 18, 20)',
      '--deadhop-check-1': '',
      '--deadhop-check-2': 'rgb(107, 115, 120)',
      '--deadhop-check-3': 'rgb(22, 25, 27)',
    };
    vi.stubGlobal(
      'getComputedStyle',
      vi.fn((target: HTMLElement) => {
        seen.push(target.style.color);
        return { color: resolved[/var\((--deadhop-check-\d)/.exec(target.style.color)![1]] };
      }),
    );
    expect(checkPalette(el)).toEqual(['rgb(14, 18, 20)', CHECK_PALETTE[1], 'rgb(107, 115, 120)', 'rgb(22, 25, 27)']);
    expect(seen[0]).toBe('var(--deadhop-check-0, #ffffff)');
    // The element's own colour is left as it was.
    expect(el.style.color).toBe('red');
  });
});

describe('normaliseAnswer', () => {
  it('words each kind of answer as the service compares it', () => {
    expect(normaliseAnswer('characters', ' ab c\td4 ')).toBe('ABCD4');
    expect(normaliseAnswer('upright', ' 5 ')).toBe('5');
    expect(normaliseAnswer('upright', '-3')).toBe('21');
    expect(normaliseAnswer('upright', '49')).toBe('1');
    expect(normaliseAnswer('count', ' 007 ')).toBe('7');
    expect(normaliseAnswer('count', 'seven')).toBe('seven');
    expect(normaliseAnswer('odd', '10, 2')).toBe('2,10');
    expect(normaliseAnswer('odd', '3 3 x 1')).toBe('1,3');
    expect(normaliseAnswer('characters', 'x'.repeat(40))).toHaveLength(16);
  });
});
