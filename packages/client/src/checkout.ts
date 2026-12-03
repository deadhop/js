// Headless checkout: create (or adopt) an invoice and follow it until it is
// paid. Framework components are thin views over this state machine.
//
// `subscribe` follows the Svelte store contract (called at once with the current
// state, returns an unsubscribe function), so the same object works as a Svelte
// store, with React's useSyncExternalStore and with Solid's `from`.
import { ApiError, toApiError, type CreateInvoiceInput } from './api.ts';
import { normaliseAnswer, solveWork, type SolveOptions } from './challenge.ts';
import type { Deadhop } from './deadhop.ts';
import type { Challenge, ChallengePuzzle, Invoice } from './schemas.ts';

/**
 * - `idle`: nothing started yet
 * - `creating`: asking the service for an invoice (includes proof of work, which can take seconds)
 * - `loading`: fetching an existing invoice for the first time
 * - `challenge`: the service asks for a spam check first (see `challenge`):
 *   answer the puzzle with `answer()`, or let the device do the work with `work()`
 * - `working`: the device is computing the check's work (see `workProgress`)
 * - `pending`, `detected`, `confirmed`, `expired`: the invoice's status
 * - `error`: no invoice could be created or loaded (see `error`)
 */
export type CheckoutPhase = 'idle' | 'creating' | 'loading' | 'challenge' | 'working' | 'pending' | 'detected' | 'confirmed' | 'expired' | 'error';

/** Everything a view needs to render a checkout. */
export interface CheckoutState {
  phase: CheckoutPhase;
  invoice: Invoice | null;
  /** Latest problem. With an invoice present it is transient: polling continues. */
  error: ApiError | null;
  /** Unix seconds at the latest update, for countdowns. */
  now: number;
  /** The spam check to pass, in phases `challenge` and `working`; null otherwise. */
  challenge?: Challenge | null;
  /** In `working`: how much of the work is likely done, 0 to 1. */
  workProgress?: number;
  /** In `challenge`: the previous answer was wrong (or came too late), and this is a new check. */
  retry?: boolean;
  /**
   * In `working`: `work` when the device does the whole check (the work
   * route), `puzzle` when an answer waits for the little work it needs.
   */
  route?: 'work' | 'puzzle' | null;
}

/** Computes the work of a spam check: `solveWork`, or a stand-in. */
export type Solver = (token: string, bits: number, opts: SolveOptions) => Promise<string>;

/** Callbacks fired once each, when the checkout first reaches that point. */
export interface CheckoutEvents {
  /** An invoice exists (created here or adopted by id). */
  onCreated?: (invoice: Invoice) => void;
  /**
   * A payment of the full amount is visible but not yet confirmed. Do not hand
   * over goods on this: an unconfirmed payment can still disappear.
   */
  onDetected?: (invoice: Invoice) => void;
  /**
   * The full amount is confirmed. This runs in the payer's browser, which they
   * control: fulfil orders only after your backend has checked the invoice with
   * `getInvoice(id)` itself.
   */
  onPaid?: (invoice: Invoice) => void;
  onError?: (error: ApiError) => void;
}

/** Options for `createCheckout`. */
export interface CheckoutOptions extends CheckoutEvents {
  /** How often to ask for news, in milliseconds (default 5000). */
  pollMs?: number;
  /** Clock in Unix seconds (injectable for tests). */
  clock?: () => number;
  /** Computes spam-check work (default: `solveWork`, in Web Workers where it can). */
  solve?: Solver;
}

/** A running checkout. */
export interface Checkout {
  getState(): CheckoutState;
  subscribe(listener: (state: CheckoutState) => void): () => void;
  /** Create an invoice and follow it. Ignored while one is being created or followed. */
  create(input: CreateInvoiceInput): Promise<void>;
  /** Follow an invoice that already exists (for example, created by your backend). */
  watch(id: string): Promise<void>;
  /**
   * Spam check: send `value` as the answer to the puzzle (in phase
   * `challenge`). The service then shows the invoice, or a new check after a
   * wrong answer (`retry`).
   */
  answer(value: string): Promise<void>;
  /** Spam check: let the device do the work instead of the puzzle (in phase `challenge`). */
  work(): Promise<void>;
  /** Spam check: ask for a new one, another picture (in `challenge` or `working`). */
  another(): Promise<void>;
  /**
   * Spam check: stop the work in progress and go back to the puzzle. Without a
   * puzzle to go back to, or in phase `challenge`, give up: back to `idle`.
   */
  cancel(): void;
  /** Stop polling and forget the invoice, back to `idle`. */
  reset(): void;
  /** Stop polling for good (call when the view goes away). */
  destroy(): void;
}

/** The actions of a checkout a spam-check view needs. */
export type ChallengeActions = Pick<Checkout, 'answer' | 'work' | 'another' | 'cancel'>;

const nothing = async (): Promise<void> => undefined;

/** Actions that do nothing, for a spam-check view shown without a checkout. */
export const NO_CHALLENGE_ACTIONS: ChallengeActions = { answer: nothing, work: nothing, another: nothing, cancel: nothing };

/** Default polling interval. */
export const POLL_MS = 5000;

/** Work-only checks solved in a row before giving up with `capacity`. */
const MAX_AUTO_WORK = 2;

/** No spam check. */
const NO_CHECK = { challenge: null, workProgress: 0, retry: false, route: null } as const;

/** Likely share of the work done after `hashes` tries at `bits`. */
function share(hashes: number, bits: number): number {
  return 1 - Math.exp(-hashes / 2 ** bits);
}

/** Background work for a puzzle's answer, started as soon as the puzzle arrives. */
interface PuzzleWork {
  stop: AbortController;
  nonce: string | null;
  progress: number;
  done: Promise<string>;
}

/** Create a checkout for `client`. Nothing happens until `create` or `watch`. */
export function createCheckout(client: Pick<Deadhop, 'createInvoice' | 'getInvoice'>, options: CheckoutOptions = {}): Checkout {
  const clock = options.clock ?? (() => Math.floor(Date.now() / 1000));
  const pollMs = options.pollMs ?? POLL_MS;
  const solve = options.solve ?? solveWork;
  const listeners = new Set<(state: CheckoutState) => void>();
  let state: CheckoutState = { phase: 'idle', invoice: null, error: null, now: clock(), ...NO_CHECK };
  let timer: ReturnType<typeof setInterval> | undefined;
  // Bumped on reset/destroy so answers to older requests are dropped.
  let generation = 0;
  let destroyed = false;
  const fired = new Set<string>();
  // The request a spam check is for, resent with the answer.
  let original: CreateInvoiceInput = { amount_sat: 0 };
  let puzzleWork: PuzzleWork | null = null;
  let routeWork: AbortController | null = null;
  let autoWork = 0;

  function set(next: Partial<CheckoutState>) {
    state = { ...state, ...next, now: clock() };
    for (const l of listeners) l(state);
  }

  function once(name: string, fn: (() => void) | undefined) {
    if (fn && !fired.has(name)) {
      fired.add(name);
      fn();
    }
  }

  function stopPolling() {
    clearInterval(timer);
    timer = undefined;
  }

  function show(invoice: Invoice) {
    set({ phase: invoice.status, invoice, error: null, ...NO_CHECK });
    once('created', () => options.onCreated?.(invoice));
    if (invoice.status === 'detected' || invoice.status === 'confirmed') once('detected', () => options.onDetected?.(invoice));
    if (invoice.status === 'confirmed') {
      once('paid', () => options.onPaid?.(invoice));
      // A confirmed invoice never changes again.
      stopPolling();
    }
  }

  function fail(e: unknown) {
    const error = toApiError(e);
    set(state.invoice ? { error } : { phase: 'error', error, ...NO_CHECK });
    options.onError?.(error);
  }

  // Keep polling expired invoices too: the service still watches them for a
  // while, so a late payment can still arrive and confirm.
  function follow(id: string, run: number) {
    stopPolling();
    timer = setInterval(() => {
      client.getInvoice(id).then(
        (inv) => run === generation && show(inv),
        (e: unknown) => run === generation && fail(e),
      );
    }, pollMs);
  }

  function busy(): boolean {
    return destroyed || ['creating', 'loading', 'challenge', 'working'].includes(state.phase) || state.invoice !== null;
  }

  function stopWork() {
    puzzleWork?.stop.abort();
    puzzleWork = null;
    routeWork?.abort();
    routeWork = null;
  }

  function startPuzzleWork(c: Challenge, puzzle: ChallengePuzzle) {
    const stop = new AbortController();
    const job: PuzzleWork = { stop, nonce: null, progress: 0, done: Promise.resolve('') };
    job.done = solve(c.token, puzzle.work_bits, {
      signal: stop.signal,
      onProgress: (hashes) => {
        job.progress = share(hashes, puzzle.work_bits);
        if (puzzleWork === job && state.phase === 'working') set({ workProgress: job.progress });
      },
    }).then((nonce) => (job.nonce = nonce));
    // Failures are reported when the answer needs the work, not before.
    job.done.catch(() => undefined);
    puzzleWork = job;
  }

  // The work route: the device computes the whole check, then sends it.
  async function startWork(c: Challenge, bits: number, run: number) {
    stopWork();
    const stop = new AbortController();
    routeWork = stop;
    set({ phase: 'working', error: null, challenge: c, retry: c.retry, route: 'work', workProgress: 0 });
    let nonce: string;
    try {
      nonce = await solve(c.token, bits, { signal: stop.signal, onProgress: (hashes) => routeWork === stop && set({ workProgress: share(hashes, bits) }) });
    } catch (e) {
      if (routeWork === stop) fail(e);
      return;
    }
    if (routeWork !== stop) return;
    routeWork = null;
    await send({ ...original, challenge: { token: c.token, nonce } }, run);
  }

  function challenged(c: Challenge, run: number) {
    stopWork();
    if (c.puzzle) {
      set({ phase: 'challenge', invoice: null, error: null, ...NO_CHECK, challenge: c, retry: c.retry });
      startPuzzleWork(c, c.puzzle);
    } else if (autoWork++ < MAX_AUTO_WORK) {
      // Nothing to ask the person: straight to work.
      void startWork(c, c.work_bits as number, run);
    } else {
      fail(new ApiError('capacity'));
    }
  }

  // Ask for an invoice; a spam check in the answer starts the check.
  async function send(input: CreateInvoiceInput, run: number) {
    set({ phase: 'creating', error: null, ...NO_CHECK });
    try {
      const invoice = await client.createInvoice(input);
      if (run !== generation) return;
      show(invoice);
      if (invoice.status !== 'confirmed') follow(invoice.id, run);
    } catch (e) {
      if (run !== generation) return;
      const error = toApiError(e);
      if (error.challenge) challenged(error.challenge, run);
      else fail(error);
    }
  }

  function reset() {
    generation++;
    stopPolling();
    stopWork();
    fired.clear();
    set({ phase: 'idle', invoice: null, error: null, ...NO_CHECK });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    async create(input) {
      if (busy()) return;
      original = input;
      autoWork = 0;
      await send(input, generation);
    },
    async watch(id) {
      if (busy()) return;
      const run = generation;
      set({ phase: 'loading', error: null });
      try {
        const invoice = await client.getInvoice(id);
        if (run !== generation) return;
        show(invoice);
        if (invoice.status !== 'confirmed') follow(id, run);
      } catch (e) {
        if (run === generation) fail(e);
      }
    },
    async answer(value) {
      if (state.phase !== 'challenge') return;
      const c = state.challenge as Challenge;
      const job = puzzleWork as PuzzleWork;
      const answer = normaliseAnswer((c.puzzle as ChallengePuzzle).kind, value);
      const run = generation;
      let nonce = job.nonce;
      if (nonce === null) {
        // The puzzle's work is not done yet: show it finishing.
        set({ phase: 'working', route: 'puzzle', workProgress: job.progress });
        try {
          nonce = await job.done;
        } catch (e) {
          if (run === generation) fail(e);
          return;
        }
        if (run !== generation) return;
      }
      // The token is spent by this answer, right or wrong.
      puzzleWork = null;
      await send({ ...original, challenge: { token: c.token, nonce, answer } }, run);
    },
    async work() {
      if (state.phase !== 'challenge') return;
      const c = state.challenge as Challenge;
      if (c.work_bits === undefined) return;
      await startWork(c, c.work_bits, generation);
    },
    async another() {
      if (state.phase !== 'challenge' && state.phase !== 'working') return;
      stopWork();
      await send(original, ++generation);
    },
    cancel() {
      const c = state.challenge;
      if (state.phase === 'working' && c?.puzzle) {
        generation++;
        routeWork?.abort();
        routeWork = null;
        set({ phase: 'challenge', route: null, workProgress: 0 });
        if (!puzzleWork) startPuzzleWork(c, c.puzzle);
      } else if (state.phase === 'challenge' || state.phase === 'working') {
        reset();
      }
    },
    reset,
    destroy() {
      generation++;
      destroyed = true;
      stopPolling();
      stopWork();
      listeners.clear();
    },
  };
}
