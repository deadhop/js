// Typed client for the payment service over ContextVM. Every response is
// validated before any of it reaches the caller.
import { Client } from '@contextvm/mcp-sdk/client';
import { EncryptionMode, GiftWrapMode, NostrClientTransport, type NostrSigner } from '@contextvm/sdk';
import type { z } from 'zod';
import { authRelayPool } from './auth.ts';
import { observedRelays, observedSigner, stepCounter, type ActivityListener } from './activity.ts';
import { PowError, PowTimeoutError, powSigner, type MineOptions, type Miner } from './pow.ts';
import { ChallengeSchema, InfoSchema, InvoiceSchema, type Challenge, type ChallengeAnswer, type Invoice, type ServiceConfig, type ServiceInfo } from './schemas.ts';

/** Why a call failed. The first eight come from the service itself. */
export type ErrorCode =
  | 'invalid_params'
  | 'unauthorized'
  | 'not_found'
  | 'pow_rejected'
  | 'rate_limited'
  | 'capacity'
  | 'paused'
  | 'internal'
  | 'bad_response'
  | 'pow_failed'
  | 'pow_timeout'
  | 'timeout'
  | 'network';

const SERVER_CODES: readonly string[] = [
  'invalid_params',
  'unauthorized',
  'not_found',
  'pow_rejected',
  'rate_limited',
  'capacity',
  'paused',
  'internal',
];

const MESSAGES: Record<ErrorCode, string> = {
  invalid_params: 'The service rejected the request as invalid.',
  unauthorized: 'This key is not allowed to do that.',
  not_found: 'Invoice not found.',
  pow_rejected: 'Proof of work was rejected. Check that your clock is correct and try again.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  capacity: 'The service is busy. Try again later.',
  paused: 'Invoicing is stopped by the operator.',
  internal: 'The service had an internal error.',
  bad_response: 'The service sent a response this app does not understand.',
  pow_failed: 'Could not compute the proof of work.',
  pow_timeout: 'This device could not finish the proof of work in time. Try again.',
  network: 'Could not reach the service.',
  timeout: 'The service did not answer. It may be offline, still starting, or not listening on these relays.',
};

/** A failed call, with a stable `code` and a message fit to show to people. */
export class ApiError extends Error {
  /**
   * With `capacity` only: the spam check that lets this request through (see
   * the checkout's `challenge` phase). Absent when the service is simply busy,
   * or sent a check this client does not understand.
   */
  readonly challenge?: Challenge;

  constructor(
    readonly code: ErrorCode,
    detail?: string,
    challenge?: Challenge,
  ) {
    super(detail ? `${MESSAGES[code]} (${detail})` : MESSAGES[code]);
    this.name = 'ApiError';
    if (challenge) this.challenge = challenge;
  }
}

/**
 * Why the service refused a request, in its own words ("relay 'x' must use
 * wss:// on mainnet"). It sends this for invalid parameters only, and only
 * text written for the caller. Undefined when it sent none.
 */
function reasonOf(e: unknown): string | undefined {
  const message = (e as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return undefined;
  const reason = message
    .replace(/^MCP error -?\d+:\s*/, '')
    .replace(/^invalid parameters:\s*/, '')
    .trim();
  return reason === '' ? undefined : reason.slice(0, 300);
}

/** Map anything thrown by the transport or the service to an `ApiError`. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  if (e instanceof PowTimeoutError) return new ApiError('pow_timeout');
  if (e instanceof PowError) return new ApiError('pow_failed', e.message);
  const code = (e as { data?: { code?: unknown } } | null)?.data?.code;
  if (code === 'invalid_params') return new ApiError('invalid_params', reasonOf(e));
  if (code === 'capacity') {
    // Anything but a well-formed check leaves a plain `capacity`.
    const check = ChallengeSchema.safeParse((e as { data: { challenge?: unknown } }).data.challenge);
    return new ApiError('capacity', undefined, check.success ? check.data : undefined);
  }
  if (typeof code === 'string' && SERVER_CODES.includes(code)) return new ApiError(code as ErrorCode);
  return new ApiError('network');
}

/**
 * Performs one MCP `tools/call` and returns the raw result. `timeoutMs` is how
 * long to wait for the answer (left out: the MCP default of 60 seconds).
 */
export type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** What to put on a new invoice. */
export interface CreateInvoiceInput {
  amount_sat: number;
  /** Shown to whoever pays; up to 200 characters. */
  memo?: string;
  /** Lifetime in seconds (default and maximum are set by the service). */
  expiry_secs?: number;
  /** The answer to a spam check (`ApiError.challenge`); the checkout sends it for you. */
  challenge?: ChallengeAnswer;
}

/** The service's tools, with every answer validated. */
export class PayApi {
  constructor(private readonly callTool: ToolCaller) {}

  /**
   * Call any tool and validate its answer with `schema`. The typed methods below
   * are built on this; it is public so operator tools can be added on top.
   * `timeoutMs` is for the few tools that may take longer than a minute.
   */
  async call<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>, timeoutMs?: number): Promise<T> {
    let raw: unknown;
    try {
      raw = await (timeoutMs === undefined ? this.callTool(name, args) : this.callTool(name, args, timeoutMs));
    } catch (e) {
      throw toApiError(e);
    }
    const result = raw as { isError?: unknown; structuredContent?: unknown } | null;
    // Schema violations come back as a tool-level error result.
    if (result?.isError === true) throw new ApiError('invalid_params');
    const parsed = schema.safeParse(result?.structuredContent);
    if (!parsed.success) throw new ApiError('bad_response');
    return parsed.data;
  }

  getInfo(): Promise<ServiceInfo> {
    return this.call('get_info', {}, InfoSchema);
  }

  // The two calls below also check that the answer is about what was asked,
  // so a response for another invoice or amount is never shown as this one.
  async createInvoice(input: CreateInvoiceInput): Promise<Invoice> {
    const invoice = await this.call('create_invoice', { ...input }, InvoiceSchema);
    if (invoice.amount_sat !== input.amount_sat) throw new ApiError('bad_response');
    return invoice;
  }

  async getInvoice(id: string): Promise<Invoice> {
    const invoice = await this.call('get_invoice', { id }, InvoiceSchema);
    if (invoice.id !== id) throw new ApiError('bad_response');
    return invoice;
  }
}

/** An open connection to the service. */
export interface Session {
  api: PayApi;
  /** The raw tool caller of this connection (for operator tools). */
  callTool: ToolCaller;
  /** Hex public key of the signing identity. */
  pubkey: string;
  info: ServiceInfo;
  close(): Promise<void>;
}

/** How long connecting waits for the service to answer before giving up. */
export const CONNECT_TIMEOUT_MS = 20_000;

/** Settle with `work`, or reject with a timeout error after `ms`. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError('timeout')), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** Options for `connect`. */
export interface ConnectOptions {
  /** Proof-of-work mining options (Web Workers, progress, time limit). */
  mining?: MineOptions;
  /**
   * What computes the proof of work (default: the built-in miner, in Web
   * Workers where the page allows them). `notemineMiner()` from
   * `@deadhop/client/notemine` mines with WebAssembly instead.
   */
  miner?: Miner;
  /** Give up connecting after this many milliseconds (default 20 s). */
  timeoutMs?: number;
  /** Client name sent to the service. */
  clientName?: string;
  /**
   * Told about every step of every call (signing, sending to the relays, a
   * reply arriving, decrypting it), for a status display.
   */
  onActivity?: ActivityListener;
}

/** Connect to the service over its relays and learn its parameters. */
export async function connect(signer: NostrSigner, config: ServiceConfig, options: ConnectOptions = {}): Promise<Session> {
  let bits = 0;
  const emit = options.onActivity;
  const next = stepCounter();
  const signing = powSigner(signer, () => bits, options.mining, options.miner);
  // Relays that require it get NIP-42 AUTH from the session key itself (no
  // proof of work), so the replies addressed to it are delivered to it.
  const relays = authRelayPool(config.relays, signer);
  const transport = new NostrClientTransport({
    signer: emit ? observedSigner(signing, emit, next) : signing,
    relayHandler: emit ? observedRelays(relays, emit, next) : relays,
    serverPubkey: config.serverPubkey,
    encryptionMode: EncryptionMode.REQUIRED,
    // Ephemeral gift wraps (kind 21059) from the first message: relays forward
    // them without keeping them. The payment service and the lnaddr node
    // accept only these.
    giftWrapMode: GiftWrapMode.EPHEMERAL,
    logLevel: 'silent',
  });
  const client = new Client({ name: options.clientName ?? 'deadhop-client', version: '0.1.0' });
  try {
    const callTool: ToolCaller = (name, args, timeoutMs) =>
      timeoutMs === undefined ? client.callTool({ name, arguments: args }) : client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs });
    const api = new PayApi(callTool);
    const info = await withTimeout(
      client.connect(transport).then(() => api.getInfo()),
      options.timeoutMs ?? CONNECT_TIMEOUT_MS,
    );
    // Operators are exempt from proof of work.
    bits = info.is_admin ? 0 : info.pow_bits;
    return { api, callTool, pubkey: await signer.getPublicKey(), info, close: () => client.close() };
  } catch (e) {
    await client.close().catch(() => undefined);
    throw toApiError(e);
  }
}
