import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type CreateInvoiceInput } from './api.ts';
import type { SolveOptions } from './challenge.ts';
import { NO_CHALLENGE_ACTIONS, createCheckout, type CheckoutState } from './checkout.ts';
import { PowError } from './pow.ts';
import type { Invoice } from './schemas.ts';
import { invoice } from './test-helpers.ts';
import { CHALLENGE_NONCE, CHALLENGE_TOKEN, capacityError, challenge, puzzle } from '../../shared/test/challenge.ts';

function client(sequence: Array<Invoice | Error>, created: Invoice | Error = invoice()) {
  const queue = [...sequence];
  return {
    createInvoice: vi.fn(async () => {
      if (created instanceof Error) throw created;
      return created;
    }),
    getInvoice: vi.fn(async () => {
      const next = queue.length > 1 ? queue.shift()! : queue[0];
      if (next instanceof Error) throw next;
      return next;
    }),
  };
}

async function tick(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('createCheckout', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('creates an invoice and follows it to confirmed, firing each event once', async () => {
    const c = client([invoice({ status: 'pending' }), invoice({ status: 'detected', received_sat: 50_000 }), invoice({ status: 'confirmed', received_sat: 50_000, confirmed_sat: 50_000 })]);
    const events = { onCreated: vi.fn(), onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
    let t = 100;
    const checkout = createCheckout(c, { ...events, pollMs: 1000, clock: () => t });
    const seen: CheckoutState['phase'][] = [];
    const stop = checkout.subscribe((s) => seen.push(s.phase));
    expect(seen).toEqual(['idle']);

    await checkout.create({ amount_sat: 50_000, memo: 'x' });
    expect(c.createInvoice).toHaveBeenCalledWith({ amount_sat: 50_000, memo: 'x' });
    expect(checkout.getState()).toMatchObject({ phase: 'pending', error: null });
    expect(events.onCreated).toHaveBeenCalledTimes(1);

    // A second create while one is followed is ignored.
    await checkout.create({ amount_sat: 1 });
    expect(c.createInvoice).toHaveBeenCalledTimes(1);
    await checkout.watch('f'.repeat(32));
    expect(c.getInvoice).not.toHaveBeenCalled();

    t = 105;
    await tick(1000);
    expect(checkout.getState().phase).toBe('pending');
    expect(checkout.getState().now).toBe(105);
    await tick(1000);
    expect(checkout.getState().phase).toBe('detected');
    expect(events.onDetected).toHaveBeenCalledTimes(1);
    await tick(1000);
    expect(checkout.getState().phase).toBe('confirmed');
    expect(events.onPaid).toHaveBeenCalledTimes(1);
    expect(events.onDetected).toHaveBeenCalledTimes(1);

    // Confirmed: polling stops.
    const calls = c.getInvoice.mock.calls.length;
    await tick(5000);
    expect(c.getInvoice.mock.calls.length).toBe(calls);
    expect(seen).toEqual(['idle', 'creating', 'pending', 'pending', 'detected', 'confirmed']);
    expect(events.onError).not.toHaveBeenCalled();
    stop();
    checkout.destroy();
  });

  it('keeps following an expired invoice, since a late payment can still confirm', async () => {
    const c = client([invoice({ status: 'expired' }), invoice({ status: 'expired' }), invoice({ status: 'confirmed', received_sat: 50_000, confirmed_sat: 50_000 })]);
    const onPaid = vi.fn();
    const checkout = createCheckout(c, { pollMs: 10, onPaid });
    await checkout.watch(invoice().id);
    expect(checkout.getState().phase).toBe('expired');
    await tick(10);
    expect(checkout.getState().phase).toBe('expired');
    await tick(10);
    expect(onPaid).toHaveBeenCalledTimes(1);
  });

  it('adopts an already confirmed invoice without polling', async () => {
    const c = client([invoice({ status: 'confirmed' })], invoice({ status: 'confirmed' }));
    const watched = createCheckout(c, { pollMs: 10 });
    await watched.watch(invoice().id);
    const created = createCheckout(c, { pollMs: 10 });
    await created.create({ amount_sat: 50_000 });
    await tick(100);
    expect(c.getInvoice).toHaveBeenCalledTimes(1);
    expect(created.getState().phase).toBe('confirmed');
  });

  it('reports failures: fatal without an invoice, transient with one', async () => {
    const onError = vi.fn();
    const failing = createCheckout(client([], new ApiError('unauthorized')), { onError });
    await failing.create({ amount_sat: 1 });
    expect(failing.getState()).toMatchObject({ phase: 'error', invoice: null });
    expect(failing.getState().error?.code).toBe('unauthorized');
    expect(onError).toHaveBeenCalledTimes(1);

    // After an error, a new attempt is allowed.
    const lost = createCheckout(client([new ApiError('not_found')]), { onError });
    await lost.watch('f'.repeat(32));
    expect(lost.getState().phase).toBe('error');
    await lost.watch('f'.repeat(32));
    expect(lost.getState().error?.code).toBe('not_found');

    const flaky = createCheckout(client([invoice(), new Error('socket'), invoice({ status: 'detected' })]), { pollMs: 10, onError });
    await flaky.watch(invoice().id);
    await tick(10);
    expect(flaky.getState()).toMatchObject({ phase: 'pending' });
    expect(flaky.getState().error?.code).toBe('network');
    await tick(10);
    expect(flaky.getState()).toMatchObject({ phase: 'detected', error: null });
    flaky.destroy();
  });

  it('drops answers that arrive after a reset or destroy', async () => {
    let resolveCreate: (inv: Invoice) => void = () => undefined;
    let rejectWatch: (e: Error) => void = () => undefined;
    const c = {
      createInvoice: vi.fn(() => new Promise<Invoice>((r) => (resolveCreate = r))),
      getInvoice: vi.fn(() => new Promise<Invoice>((_, reject) => (rejectWatch = reject))),
    };
    const checkout = createCheckout(c, { pollMs: 10 });
    const creating = checkout.create({ amount_sat: 50_000 });
    expect(checkout.getState().phase).toBe('creating');
    checkout.reset();
    resolveCreate(invoice());
    await creating;
    expect(checkout.getState().phase).toBe('idle');

    const watching = checkout.watch(invoice().id);
    checkout.reset();
    rejectWatch(new Error('late'));
    await watching;
    expect(checkout.getState()).toMatchObject({ phase: 'idle', error: null });

    let rejectCreate: (e: Error) => void = () => undefined;
    c.createInvoice.mockImplementationOnce(() => new Promise<Invoice>((_, r) => (rejectCreate = r)));
    const refused = checkout.create({ amount_sat: 1 });
    checkout.reset();
    rejectCreate(new Error('late'));
    await refused;
    expect(checkout.getState()).toMatchObject({ phase: 'idle', error: null });

    let resolveWatch: (inv: Invoice) => void = () => undefined;
    c.getInvoice.mockImplementationOnce(() => new Promise<Invoice>((r) => (resolveWatch = r)));
    const adopting = checkout.watch(invoice().id);
    checkout.reset();
    resolveWatch(invoice());
    await adopting;
    expect(checkout.getState()).toMatchObject({ phase: 'idle', invoice: null });

    // Polls in flight when the checkout is reset are dropped too.
    const slow = client([invoice()]);
    const followed = createCheckout(slow, { pollMs: 10 });
    await followed.watch(invoice().id);
    let pollAnswer: (inv: Invoice) => void = () => undefined;
    let pollFail: (e: Error) => void = () => undefined;
    slow.getInvoice.mockImplementationOnce(() => new Promise<Invoice>((r) => (pollAnswer = r)));
    await tick(10);
    followed.reset();
    pollAnswer(invoice({ status: 'confirmed' }));
    await tick(0);
    expect(followed.getState().phase).toBe('idle');
    await followed.watch(invoice().id);
    slow.getInvoice.mockImplementationOnce(() => new Promise<Invoice>((_, r) => (pollFail = r)));
    await tick(10);
    followed.destroy();
    pollFail(new Error('late'));
    await tick(0);
    expect(followed.getState().error).toBeNull();
    // A destroyed checkout does nothing more.
    await followed.create({ amount_sat: 1 });
    expect(slow.createInvoice).not.toHaveBeenCalled();
  });

  it('uses the wall clock and default interval when none are given', async () => {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const c = client([invoice()]);
    const checkout = createCheckout(c);
    expect(checkout.getState().now).toBe(Date.UTC(2026, 0, 1) / 1000);
    await checkout.watch(invoice().id);
    await tick(4999);
    expect(c.getInvoice).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(c.getInvoice).toHaveBeenCalledTimes(2);
    checkout.destroy();
  });
});

describe('spam checks', () => {
  /** A solver the test finishes by hand. */
  function manualSolver() {
    const jobs: Array<{ token: string; bits: number; opts: SolveOptions; resolve: (n: string) => void; reject: (e: unknown) => void }> = [];
    const solve = vi.fn(
      (token: string, bits: number, opts: SolveOptions) =>
        new Promise<string>((resolve, reject) => {
          jobs.push({ token, bits, opts, resolve, reject });
        }),
    );
    return { solve, jobs, last: () => jobs[jobs.length - 1] };
  }

  /** A service whose createInvoice answers from `answers` in turn (thrown when not an invoice). */
  function service(...answers: unknown[]) {
    const queue = [...answers];
    return {
      createInvoice: vi.fn(async (_input: CreateInvoiceInput) => {
        const next = queue.shift();
        if (next && typeof next === 'object' && 'address' in next) return next as Invoice;
        throw next;
      }),
      getInvoice: vi.fn(async () => invoice()),
    };
  }

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const input = { amount_sat: 50_000, memo: 'x' };

  it('shows the puzzle, works on it in the background, and sends the answer with that work', async () => {
    const s = manualSolver();
    const c = service(capacityError(), invoice());
    const events = { onCreated: vi.fn(), onError: vi.fn() };
    const checkout = createCheckout(c, { solve: s.solve, pollMs: 60_000, ...events });
    const seen: string[] = [];
    checkout.subscribe((st) => seen.push(st.phase));
    await checkout.create(input);
    expect(checkout.getState()).toMatchObject({ phase: 'challenge', challenge: challenge(), retry: false, error: null, invoice: null });
    expect(s.solve).toHaveBeenCalledWith(CHALLENGE_TOKEN, 8, expect.anything());
    // A checkout in a check is busy.
    await checkout.create(input);
    expect(c.createInvoice).toHaveBeenCalledTimes(1);
    // Progress in the background does not change what is shown.
    s.last().opts.onProgress!(100);
    expect(checkout.getState().workProgress).toBe(0);
    s.last().resolve('2');
    await flush();
    await checkout.answer(' ab c de ');
    expect(c.createInvoice).toHaveBeenLastCalledWith({ ...input, challenge: { token: CHALLENGE_TOKEN, nonce: '2', answer: 'ABCDE' } });
    expect(checkout.getState()).toMatchObject({ phase: 'pending', challenge: null });
    expect(seen).toEqual(['idle', 'creating', 'challenge', 'creating', 'pending']);
    expect(events.onCreated).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();
    checkout.destroy();
  });

  it('shows the work finishing when the answer comes first', async () => {
    const s = manualSolver();
    const c = service(capacityError(), invoice());
    const checkout = createCheckout(c, { solve: s.solve, pollMs: 60_000 });
    await checkout.create(input);
    s.last().opts.onProgress!(128);
    const answering = checkout.answer('abcde');
    expect(checkout.getState()).toMatchObject({ phase: 'working', route: 'puzzle' });
    expect(checkout.getState().workProgress).toBeCloseTo(1 - Math.exp(-0.5));
    s.last().opts.onProgress!(256);
    expect(checkout.getState().workProgress).toBeCloseTo(1 - Math.exp(-1));
    // Answering twice does nothing more.
    await checkout.answer('abcde');
    s.last().resolve('7');
    await answering;
    expect(c.createInvoice).toHaveBeenCalledTimes(2);
    expect(c.createInvoice).toHaveBeenLastCalledWith({ ...input, challenge: { token: CHALLENGE_TOKEN, nonce: '7', answer: 'ABCDE' } });
    expect(checkout.getState().phase).toBe('pending');
    checkout.destroy();
  });

  it('gives a new check after a wrong answer, marked as a retry', async () => {
    const s = manualSolver();
    const c = service(capacityError(), capacityError(challenge({ retry: true })), invoice());
    const checkout = createCheckout(c, { solve: s.solve, pollMs: 60_000 });
    await checkout.create(input);
    const first = s.last();
    first.resolve('2');
    await flush();
    await checkout.answer('WRONG');
    expect(checkout.getState()).toMatchObject({ phase: 'challenge', retry: true });
    expect(s.jobs).toHaveLength(2);
    // The old job reporting late changes nothing.
    first.opts.onProgress!(5);
    expect(checkout.getState().workProgress).toBe(0);
    s.last().resolve('3');
    await flush();
    await checkout.answer('abcde');
    expect(checkout.getState().phase).toBe('pending');
    checkout.destroy();
  });

  it('lets the device do the work instead, with progress, and back to the puzzle', async () => {
    const s = manualSolver();
    const c = service(capacityError(), invoice());
    const checkout = createCheckout(c, { solve: s.solve, pollMs: 60_000 });
    await checkout.create(input);
    const puzzleJob = s.last();
    const working = checkout.work();
    expect(puzzleJob.opts.signal!.aborted).toBe(true);
    expect(checkout.getState()).toMatchObject({ phase: 'working', route: 'work', workProgress: 0 });
    expect(s.last().bits).toBe(16);
    s.last().opts.onProgress!(65_536);
    expect(checkout.getState().workProgress).toBeCloseTo(1 - Math.exp(-1));

    // Back to the puzzle: the work stops, the puzzle's own work starts again.
    const workJob = s.last();
    checkout.cancel();
    expect(workJob.opts.signal!.aborted).toBe(true);
    expect(checkout.getState()).toMatchObject({ phase: 'challenge', route: null, workProgress: 0 });
    expect(s.jobs).toHaveLength(3);
    // The stopped work reporting or finishing late changes nothing.
    workJob.opts.onProgress!(1);
    workJob.resolve('9');
    await working;
    expect(checkout.getState().phase).toBe('challenge');
    expect(c.createInvoice).toHaveBeenCalledTimes(1);

    // The work route again, to the end.
    const again = checkout.work();
    s.last().resolve('2');
    await again;
    expect(c.createInvoice).toHaveBeenLastCalledWith({ ...input, challenge: { token: CHALLENGE_TOKEN, nonce: '2' } });
    expect(checkout.getState().phase).toBe('pending');
    checkout.destroy();
  });

  it('goes straight to work when there is no puzzle, and gives up after two failed rounds', async () => {
    const s = manualSolver();
    const workOnly = challenge({ puzzle: undefined });
    const c = service(capacityError(workOnly), capacityError({ ...workOnly, retry: true }), capacityError({ ...workOnly, retry: true }));
    const onError = vi.fn();
    const checkout = createCheckout(c, { solve: s.solve, onError });
    await checkout.create(input);
    expect(checkout.getState()).toMatchObject({ phase: 'working', route: 'work', challenge: workOnly });
    // No puzzle to switch to: `work()` and `answer()` do nothing here.
    await checkout.work();
    await checkout.answer('x');
    expect(s.jobs).toHaveLength(1);
    s.last().resolve('2');
    await flush();
    expect(checkout.getState()).toMatchObject({ phase: 'working', retry: true });
    s.last().resolve('2');
    await flush();
    expect(checkout.getState()).toMatchObject({ phase: 'error', challenge: null });
    expect(checkout.getState().error?.code).toBe('capacity');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(c.createInvoice).toHaveBeenCalledTimes(3);
  });

  it('asks for another check, resending the original request', async () => {
    const s = manualSolver();
    const c = service(capacityError(), capacityError(challenge({ puzzle: puzzle('odd') })), capacityError(challenge({ puzzle: puzzle('count') })));
    const checkout = createCheckout(c, { solve: s.solve });
    await checkout.another();
    expect(c.createInvoice).not.toHaveBeenCalled();
    await checkout.create(input);
    const first = s.last();
    await checkout.another();
    expect(first.opts.signal!.aborted).toBe(true);
    expect(c.createInvoice).toHaveBeenLastCalledWith(input);
    expect(checkout.getState().challenge?.puzzle?.kind).toBe('odd');
    // Also while working.
    void checkout.work();
    await checkout.another();
    expect(checkout.getState().challenge?.puzzle?.kind).toBe('count');
    checkout.destroy();

    // Puzzle only: no work route to take.
    const puzzleOnly = createCheckout(service(capacityError(challenge({ work_bits: undefined }))), { solve: s.solve });
    await puzzleOnly.create(input);
    await puzzleOnly.work();
    expect(puzzleOnly.getState()).toMatchObject({ phase: 'challenge', route: null });
  });

  it('cancels: back to the puzzle from an answer waiting for work, else back to idle', async () => {
    const s = manualSolver();
    const c = service(capacityError(), capacityError(challenge({ puzzle: undefined })), invoice());
    const checkout = createCheckout(c, { solve: s.solve, pollMs: 60_000 });
    checkout.cancel();
    expect(checkout.getState().phase).toBe('idle');
    await checkout.create(input);
    const job = s.last();
    const answering = checkout.answer('abcde');
    checkout.cancel();
    // The puzzle's work goes on.
    expect(checkout.getState()).toMatchObject({ phase: 'challenge', route: null });
    expect(job.opts.signal!.aborted).toBe(false);
    expect(s.jobs).toHaveLength(1);
    job.resolve('2');
    await answering;
    expect(c.createInvoice).toHaveBeenCalledTimes(1);
    // In `challenge`, cancel gives up.
    checkout.cancel();
    expect(checkout.getState()).toMatchObject({ phase: 'idle', challenge: null });
    expect(job.opts.signal!.aborted).toBe(true);
    // Working without a puzzle: cancel gives up too.
    await checkout.create(input);
    expect(checkout.getState().phase).toBe('working');
    const work = s.last();
    checkout.cancel();
    expect(checkout.getState().phase).toBe('idle');
    expect(work.opts.signal!.aborted).toBe(true);
    work.reject(new DOMException('stopped', 'AbortError'));
    await flush();
    expect(checkout.getState()).toMatchObject({ phase: 'idle', error: null });
  });

  it('reports work that fails, and errors other than a check', async () => {
    const s = manualSolver();
    const c = service(capacityError(), capacityError(), capacityError(), new ApiError('paused'));
    const onError = vi.fn();
    const checkout = createCheckout(c, { solve: s.solve, onError });
    await checkout.create(input);
    s.last().reject(new PowError('too slow'));
    await checkout.answer('abcde');
    expect(checkout.getState()).toMatchObject({ phase: 'error', challenge: null });
    expect(checkout.getState().error?.code).toBe('pow_failed');

    await checkout.create(input);
    const working = checkout.work();
    s.last().reject(new PowError('too slow'));
    await working;
    expect(checkout.getState().error?.code).toBe('pow_failed');

    await checkout.create(input);
    s.last().resolve('2');
    await flush();
    await checkout.answer('abcde');
    expect(checkout.getState().error?.code).toBe('paused');
    expect(onError).toHaveBeenCalledTimes(3);
  });

  it('drops work and answers that finish after a reset or destroy', async () => {
    const s = manualSolver();
    const c = service(capacityError(), capacityError(), invoice());
    const checkout = createCheckout(c, { solve: s.solve });
    await checkout.create(input);
    const job = s.last();
    const answering = checkout.answer('abcde');
    checkout.reset();
    expect(job.opts.signal!.aborted).toBe(true);
    job.reject(new DOMException('stopped', 'AbortError'));
    await answering;
    expect(checkout.getState()).toMatchObject({ phase: 'idle', error: null });

    await checkout.create(input);
    let release: (i: Invoice) => void = () => undefined;
    c.createInvoice.mockImplementationOnce(() => new Promise<Invoice>((r) => (release = r)));
    s.last().resolve('2');
    await flush();
    const sending = checkout.answer('abcde');
    checkout.destroy();
    release(invoice());
    await sending;
    expect(checkout.getState().phase).toBe('creating');
  });

  it('offers actions that do nothing, for a view without a checkout', async () => {
    await expect(NO_CHALLENGE_ACTIONS.answer('x')).resolves.toBeUndefined();
    expect(NO_CHALLENGE_ACTIONS.work).toBe(NO_CHALLENGE_ACTIONS.cancel);
  });

  it('computes the work with solveWork by default', async () => {
    const c = service(capacityError(challenge({ puzzle: undefined })), invoice());
    const checkout = createCheckout(c, { pollMs: 60_000 });
    await checkout.create(input);
    await vi.waitFor(() => expect(checkout.getState().phase).toBe('pending'));
    expect(c.createInvoice).toHaveBeenLastCalledWith({ ...input, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE } });
    checkout.destroy();
  });
});
