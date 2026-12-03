// Runtime validation of everything that crosses a trust boundary: the service
// configuration and every response from the payment service. Objects are
// strict, so a response with unexpected fields is rejected rather than shown.
//
// Public types are written out as interfaces; each schema is annotated with the
// interface it must produce, so the two cannot drift apart.
import { z } from 'zod';
import { nip19 } from 'nostr-tools';
import { decodeBase64 } from './base64.ts';

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_MONEY_SAT = 21_000_000 * 100_000_000;

/** Amounts in satoshis: whole, non-negative, at most 21 million BTC. */
export const sats: z.ZodNumber = z.number().int().min(0).max(MAX_MONEY_SAT);
/** Unix time in seconds. */
export const unixTime: z.ZodNumber = z.number().int().min(0);
/** 64 lowercase hex characters. */
export const hexKey: z.ZodString = z.string().regex(HEX64);

/**
 * Text of at most `max` characters, counted as the service counts them (Unicode
 * code points). `.max()` would count UTF-16 units, so text the service accepted,
 * such as a memo of emoji, would otherwise be refused here.
 */
export function text(max: number): z.ZodType<string> {
  return z.string().refine((s) => [...s].length <= max, { message: `at most ${max} characters` });
}

/** Where an invoice is in its life. */
export type InvoiceStatus = 'pending' | 'detected' | 'confirmed' | 'expired';

export const StatusSchema: z.ZodType<InvoiceStatus> = z.enum(['pending', 'detected', 'confirmed', 'expired']);

/** An invoice as the service reports it. */
export interface Invoice {
  /** 32 lowercase hex characters. Anyone who has the id can look the invoice up. */
  id: string;
  /** Native segwit address that receives the payment (fresh per invoice). */
  address: string;
  amount_sat: number;
  /** Written by whoever created the invoice, possibly a stranger: show it as plain text. */
  memo: string;
  status: InvoiceStatus;
  /** Paid to the address so far, confirmed or not. */
  received_sat: number;
  /** Paid with at least `confirmations_required` confirmations. */
  confirmed_sat: number;
  created_at: number;
  expires_at: number;
  settled_at: number | null;
  /** `bitcoin:` payment URI for exactly `address` and `amount_sat`. */
  bip21: string;
  confirmations_required: number;
}

// Shape shared by public and operator invoice views.
const invoiceShape = {
  id: z.string().regex(/^[0-9a-f]{32}$/),
  // Native segwit only; the charset also rules out anything that could break a URI.
  address: z.string().regex(/^(bc1|tb1|bcrt1)[02-9ac-hj-np-z]{20,87}$/),
  amount_sat: sats,
  memo: text(200),
  status: StatusSchema,
  received_sat: sats,
  confirmed_sat: sats,
  created_at: unixTime,
  expires_at: unixTime,
  settled_at: unixTime.nullable(),
  bip21: z.string().max(200),
  confirmations_required: z.number().int().min(1).max(144),
};

/** The payment URI must pay exactly the address and amount shown next to it. */
export function uriMatches(inv: { address: string; amount_sat: number; bip21: string }): boolean {
  const whole = Math.floor(inv.amount_sat / 100_000_000);
  const frac = String(inv.amount_sat % 100_000_000).padStart(8, '0');
  return inv.bip21 === `bitcoin:${inv.address}?amount=${whole}.${frac}`;
}

/** Refinement options for `uriMatches`. */
export const uriMessage: { message: string; path: string[] } = {
  message: 'payment URI does not match address and amount',
  path: ['bip21'],
};

export const InvoiceSchema: z.ZodType<Invoice> = z.strictObject(invoiceShape).refine(uriMatches, uriMessage);

/**
 * An invoice schema with extra fields, as strict as `InvoiceSchema` (for
 * operator views that add fields to the public invoice).
 */
export function invoiceWith<T extends Record<string, z.ZodType>>(extra: T): z.ZodType<Invoice & { [K in keyof T]: z.output<T[K]> }> {
  return z.strictObject({ ...invoiceShape, ...extra }).refine((v) => uriMatches(v as Invoice), uriMessage) as unknown as z.ZodType<
    Invoice & { [K in keyof T]: z.output<T[K]> }
  >;
}

/** Bitcoin network the service runs on. */
export type Network = 'bitcoin' | 'testnet' | 'testnet4' | 'signet' | 'regtest';

/** What the service tells every caller about itself and its limits. */
export interface ServiceInfo {
  name: string;
  version: string;
  network: Network;
  /** Whether callers that are not operators may create invoices (with proof of work). */
  public_invoicing: boolean;
  /** Proof of work asked of this caller for each new invoice (0 for operators). */
  pow_bits: number;
  pow_window_secs: number;
  min_confirmations: number;
  default_expiry_secs: number;
  max_expiry_secs: number;
  min_amount_sat: number;
  max_amount_sat: number;
  /** Whether the signing key is one of the service's operators. */
  is_admin: boolean;
}

export const InfoSchema: z.ZodType<ServiceInfo> = z.strictObject({
  name: text(100),
  version: z.string().max(40),
  network: z.enum(['bitcoin', 'testnet', 'testnet4', 'signet', 'regtest']),
  public_invoicing: z.boolean(),
  pow_bits: z.number().int().min(0).max(64),
  pow_window_secs: z.number().int().min(1),
  min_confirmations: z.number().int().min(1).max(144),
  default_expiry_secs: z.number().int().min(60),
  max_expiry_secs: z.number().int().min(60),
  min_amount_sat: sats,
  max_amount_sat: sats,
  is_admin: z.boolean(),
});

/** Accepts a hex key, `npub` or `nprofile` (with or without `nostr:`); always yields lowercase hex. */
export function normalizePubkey(value: string): string | null {
  const v = value.trim().replace(/^nostr:/, '');
  if (HEX64.test(v.toLowerCase())) return v.toLowerCase();
  try {
    const decoded = nip19.decode(v);
    if (decoded.type === 'npub') return decoded.data;
    if (decoded.type === 'nprofile') return decoded.data.pubkey;
    return null;
  } catch {
    return null;
  }
}

/** Where to reach a deadhop service: its public key and the relays it listens on. */
export interface ServiceConfig {
  /** Hex public key (normalized from hex, `npub` or `nprofile`). */
  serverPubkey: string;
  /** `wss://` (or `ws://`) relays shared with the service, 1 to 8. */
  relays: string[];
}

/** Input form of `ServiceConfig`: the key may also be an `npub` or `nprofile`. */
export interface ServiceConfigInput {
  serverPubkey: string;
  relays: string[];
}

export const ConfigSchema: z.ZodType<ServiceConfig, ServiceConfigInput> = z.strictObject({
  serverPubkey: z.string().transform((v, ctx) => {
    const hex = normalizePubkey(v);
    if (hex === null) {
      ctx.addIssue({ code: 'custom', message: 'serverPubkey must be a hex key or npub' });
      return z.NEVER;
    }
    return hex;
  }),
  relays: z
    .array(z.string().regex(/^wss?:\/\/[^\s]+$/))
    .min(1)
    .max(8),
});

/** Validate where to reach the service. Throws a readable error if it is unusable. */
export function parseConfig(input: ServiceConfigInput): ServiceConfig {
  const parsed = ConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error('Invalid deadhop service config: it needs "serverPubkey" (hex or npub) and "relays" (ws:// or wss:// URLs).');
  }
  return parsed.data;
}

// Spam checks. While the service sees invoice spam, `create_invoice` from a
// key without a pass fails with `capacity` and one of these in
// `error.data.challenge`. Anything that does not match exactly is ignored (the
// error stays a plain `capacity`): an older or newer service must never break
// the page.

/** What a puzzle asks. */
export type PuzzleKind = 'characters' | 'upright' | 'odd' | 'count';
/** What a `count` puzzle counts. */
export type PuzzleShape = 'circle' | 'square' | 'triangle';
/** How a puzzle is answered: typed text, turning the picture, choosing tiles, or a number. */
export type PuzzleInput = 'text' | 'turn' | 'choose' | 'number';

/**
 * A greyscale picture: 2 bits a pixel (0 background, 1 noise, 2 secondary
 * ink, 3 ink), 4 pixels a byte, row-major with no row padding, first pixel in
 * the high bits. `px` is standard base64 of exactly ceil(w·h/4) bytes.
 */
export interface Bitmap {
  w: number;
  h: number;
  depth: 2;
  px: string;
}

/** The puzzle of a challenge. The service sends no prose: the widget words it from `kind` and `of`. */
export interface ChallengePuzzle {
  kind: PuzzleKind;
  /** `count` only. */
  of?: PuzzleShape;
  /** Work needed together with an answer (0 to 28 bits). */
  work_bits: number;
  input: PuzzleInput;
  /** `characters`: how many to type. */
  length?: 5;
  /** `upright`: one turn is `360 / steps` degrees. */
  turn?: { steps: 24 };
  /** `odd`: how many tiles to pick. */
  choose?: 2;
  /** `characters`, `upright` and `count`. */
  image?: Bitmap;
  /** `odd`: exactly 12. */
  tiles?: Bitmap[];
}

/** A spam check, from `ApiError.challenge`. */
export interface Challenge {
  v: 1;
  /** base64url of 108 bytes; the work is on these bytes. Valid for this key only, and spent by its first answer. */
  token: string;
  expires_at: number;
  /** Work for the work route (16 to 28 bits); absent when the route is off. */
  work_bits?: number;
  /** How long a passed check lets this key create invoices unchecked... */
  pass_secs: number;
  /** ...and for how many (whichever ends first). */
  pass_invoices: number;
  /** True right after a wrong or spent answer. */
  retry: boolean;
  /** Absent when puzzles are off; never absent together with `work_bits`. */
  puzzle?: ChallengePuzzle;
}

/** How a challenge is answered (`create_invoice`'s `challenge` argument). */
export interface ChallengeAnswer {
  token: string;
  /** 1 to 16 lowercase hex characters (a big-endian u64). */
  nonce: string;
  /** The puzzle's answer; left out on the work route. */
  answer?: string;
}

/** Largest challenge accepted, as JSON. */
export const MAX_CHALLENGE_BYTES: number = 16 * 1024;
/** Bytes a challenge token decodes to. */
export const TOKEN_BYTES = 108;

const side: z.ZodNumber = z.number().int().min(16).max(320);

export const BitmapSchema: z.ZodType<Bitmap> = z
  .strictObject({ w: side, h: side, depth: z.literal(2), px: z.string() })
  .refine((b) => decodeBase64(b.px, false)?.length === Math.ceil((b.w * b.h) / 4), { message: 'pixels do not match the size', path: ['px'] });

const puzzleBits: z.ZodNumber = z.number().int().min(0).max(28);

export const PuzzleSchema: z.ZodType<ChallengePuzzle> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('characters'), work_bits: puzzleBits, input: z.literal('text'), length: z.literal(5).optional(), image: BitmapSchema }),
  z.strictObject({
    kind: z.literal('upright'),
    work_bits: puzzleBits,
    input: z.literal('turn'),
    turn: z.strictObject({ steps: z.literal(24) }).optional(),
    image: BitmapSchema,
  }),
  z.strictObject({ kind: z.literal('odd'), work_bits: puzzleBits, input: z.literal('choose'), choose: z.literal(2).optional(), tiles: z.array(BitmapSchema).length(12) }),
  z.strictObject({
    kind: z.literal('count'),
    of: z.enum(['circle', 'square', 'triangle']),
    work_bits: puzzleBits,
    input: z.literal('number'),
    image: BitmapSchema,
  }),
]);

/** Whether `value` is at most `MAX_CHALLENGE_BYTES` as JSON (checked before anything else is). */
function small(value: unknown): boolean {
  try {
    const json = JSON.stringify(value);
    return typeof json === 'string' && json.length <= MAX_CHALLENGE_BYTES;
  } catch {
    return false;
  }
}

export const ChallengeSchema: z.ZodType<Challenge> = z
  .unknown()
  .refine(small, { message: 'challenge too large', abort: true })
  .pipe(
    z
      .strictObject({
        v: z.literal(1),
        token: z
          .string()
          .max(256)
          .refine((t) => decodeBase64(t, true)?.length === TOKEN_BYTES, { message: `token must be base64url of ${TOKEN_BYTES} bytes` }),
        expires_at: unixTime,
        work_bits: z.number().int().min(16).max(28).optional(),
        pass_secs: z.number().int().min(0),
        pass_invoices: z.number().int().min(0),
        retry: z.boolean(),
        puzzle: PuzzleSchema.optional(),
      })
      .refine((c) => c.work_bits !== undefined || c.puzzle !== undefined, { message: 'a challenge needs work_bits or a puzzle' }),
  );

/** The answer to a challenge, as `create_invoice` takes it. */
export const ChallengeAnswerSchema: z.ZodType<ChallengeAnswer> = z.strictObject({
  token: z.string().max(256),
  nonce: z.string().regex(/^[0-9a-f]{1,16}$/),
  answer: z.string().max(16).optional(),
});
