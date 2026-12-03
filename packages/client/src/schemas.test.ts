import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import { z } from 'zod';
import { BitmapSchema, ChallengeAnswerSchema, ChallengeSchema, ConfigSchema, InfoSchema, InvoiceSchema, hexKey, invoiceWith, normalizePubkey, parseConfig, sats, text, unixTime } from './schemas.ts';
import { ADDRESS, PUBKEY, info, invoice } from './test-helpers.ts';
import { CHALLENGE_TOKEN, bitmap, challenge, puzzle } from '../../shared/test/challenge.ts';

describe('invoice schema', () => {
  it('accepts a well-formed invoice', () => {
    expect(InvoiceSchema.parse(invoice())).toEqual(invoice());
    const big = invoice({ amount_sat: 250_000_000, bip21: `bitcoin:${ADDRESS}?amount=2.50000000` });
    expect(InvoiceSchema.safeParse(big).success).toBe(true);
  });

  it('rejects unknown fields', () => {
    expect(InvoiceSchema.safeParse({ ...invoice(), html: '<script>' }).success).toBe(false);
  });

  it('rejects a payment URI that disagrees with the address or amount', () => {
    const otherAddress = 'bcrt1qcr8te4kr609gcawutmrza0j4xv80jy8zmfp6l4';
    expect(InvoiceSchema.safeParse(invoice({ bip21: `bitcoin:${otherAddress}?amount=0.00050000` })).success).toBe(false);
    expect(InvoiceSchema.safeParse(invoice({ bip21: `bitcoin:${ADDRESS}?amount=0.00000500` })).success).toBe(false);
    expect(InvoiceSchema.safeParse(invoice({ bip21: 'javascript:alert(1)' })).success).toBe(false);
  });

  it('rejects malformed fields', () => {
    const bad: Array<Record<string, unknown>> = [
      { id: 'xyz' },
      { address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa' },
      { address: `${ADDRESS}?amount=1` },
      { amount_sat: -1 },
      { amount_sat: 1.5 },
      { amount_sat: 2_100_000_000_000_001 },
      { status: 'refunded' },
      { memo: 'x'.repeat(201) },
      { settled_at: 'yesterday' },
      { confirmations_required: 0 },
    ];
    for (const patch of bad) {
      expect(InvoiceSchema.safeParse({ ...invoice(), ...patch }).success, JSON.stringify(patch)).toBe(false);
    }
  });

  it('extends the invoice for operator views, as strictly', () => {
    const Admin = invoiceWith({ index: z.number(), creator: hexKey });
    const admin = { ...invoice(), index: 3, creator: '0'.repeat(64) };
    expect(Admin.parse(admin)).toEqual(admin);
    expect(Admin.safeParse({ ...admin, creator: 'x' }).success).toBe(false);
    expect(Admin.safeParse({ ...admin, bip21: 'bitcoin:x' }).success).toBe(false);
    expect(Admin.safeParse({ ...admin, extra: 1 }).success).toBe(false);
    expect(sats.safeParse(-1).success).toBe(false);
    expect(unixTime.safeParse(1.5).success).toBe(false);
    expect(text(2).safeParse('abc').success).toBe(false);
  });

  it('validates info', () => {
    expect(InfoSchema.parse(info())).toEqual(info());
    expect(InfoSchema.safeParse({ ...info(), network: 'dogecoin' }).success).toBe(false);
    expect(InfoSchema.safeParse({ ...info(), pow_bits: 65 }).success).toBe(false);
  });
});

describe('config', () => {
  const relays = ['wss://relay.example', 'ws://127.0.0.1:7777'];

  it('normalises public keys', () => {
    expect(normalizePubkey(PUBKEY)).toBe(PUBKEY);
    expect(normalizePubkey(` ${PUBKEY.toUpperCase()} `)).toBe(PUBKEY);
    expect(normalizePubkey(nip19.npubEncode(PUBKEY))).toBe(PUBKEY);
    expect(normalizePubkey(`nostr:${nip19.npubEncode(PUBKEY)}`)).toBe(PUBKEY);
    expect(normalizePubkey(nip19.nprofileEncode({ pubkey: PUBKEY, relays: ['wss://r.example'] }))).toBe(PUBKEY);
    expect(normalizePubkey(nip19.noteEncode(PUBKEY))).toBeNull();
    expect(normalizePubkey('npub1nonsense')).toBeNull();
    expect(normalizePubkey('')).toBeNull();
  });

  it('accepts hex or npub server keys', () => {
    expect(ConfigSchema.parse({ serverPubkey: PUBKEY, relays })).toEqual({ serverPubkey: PUBKEY, relays });
    expect(parseConfig({ serverPubkey: nip19.npubEncode(PUBKEY), relays }).serverPubkey).toBe(PUBKEY);
  });

  it('rejects bad configuration', () => {
    expect(ConfigSchema.safeParse({ serverPubkey: 'me', relays }).success).toBe(false);
    expect(ConfigSchema.safeParse({ serverPubkey: PUBKEY, relays: [] }).success).toBe(false);
    expect(ConfigSchema.safeParse({ serverPubkey: PUBKEY, relays: ['https://relay.example'] }).success).toBe(false);
    expect(ConfigSchema.safeParse({ serverPubkey: PUBKEY, relays: Array(9).fill(relays[0]) }).success).toBe(false);
    expect(ConfigSchema.safeParse({ serverPubkey: PUBKEY, relays, extra: 1 }).success).toBe(false);
    expect(() => parseConfig({ serverPubkey: 'me', relays })).toThrow('Invalid deadhop service config');
  });
});

describe('text limits', () => {
  it('count characters the way the service does, not UTF-16 units', () => {
    const emoji = '🙂'.repeat(200);
    expect(emoji.length).toBe(400);
    expect(InvoiceSchema.safeParse(invoice({ memo: emoji })).success).toBe(true);
    expect(InvoiceSchema.safeParse(invoice({ memo: emoji + 'x' })).success).toBe(false);
    expect(InfoSchema.safeParse(info({ name: '🙂'.repeat(60) })).success).toBe(true);
    expect(InfoSchema.safeParse(info({ name: 'x'.repeat(101) })).success).toBe(false);
  });
});

describe('challenge schema', () => {
  it('accepts every kind of check the service sends', () => {
    expect(ChallengeSchema.parse(challenge())).toEqual(challenge());
    for (const kind of ['characters', 'upright', 'odd', 'count'] as const) {
      expect(ChallengeSchema.safeParse(challenge({ puzzle: puzzle(kind) })).success, kind).toBe(true);
    }
    // Work only, puzzle only, and the optional details left out.
    expect(ChallengeSchema.safeParse(challenge({ puzzle: undefined })).success).toBe(true);
    expect(ChallengeSchema.safeParse(challenge({ work_bits: undefined })).success).toBe(true);
    const { length: _l, ...bare } = puzzle('characters');
    const { turn: _t, ...unturned } = puzzle('upright');
    const { choose: _c, ...unchosen } = puzzle('odd');
    for (const p of [bare, unturned, unchosen]) expect(ChallengeSchema.safeParse(challenge({ puzzle: p })).success).toBe(true);
    // Just under 16 KB.
    const big = challenge({ puzzle: { ...puzzle('odd'), tiles: Array.from({ length: 12 }, () => bitmap(60, 60)) } });
    expect(JSON.stringify(big).length).toBeGreaterThan(14_000);
    expect(ChallengeSchema.safeParse(big).success).toBe(true);
    // A JSON round trip, as it arrives.
    expect(ChallengeSchema.safeParse(JSON.parse(JSON.stringify(challenge({ puzzle: puzzle('odd') })))).success).toBe(true);
  });

  it('rejects anything else, so the error stays a plain capacity', () => {
    const bad: Array<[string, unknown]> = [
      ['not an object', 'challenge'],
      ['nothing', undefined],
      ['null', null],
      ['another version', challenge({ v: 2 as 1 })],
      ['an unknown field', { ...challenge(), html: '<b>' }],
      ['neither route', challenge({ work_bits: undefined, puzzle: undefined })],
      ['too little work', challenge({ work_bits: 15 })],
      ['too much work', challenge({ work_bits: 29 })],
      ['fractional work', challenge({ work_bits: 16.5 })],
      ['no token', { ...challenge(), token: undefined }],
      ['a token too long', challenge({ token: CHALLENGE_TOKEN + 'A'.repeat(200) })],
      ['a token of 105 bytes', challenge({ token: CHALLENGE_TOKEN.slice(0, 140) })],
      ['a padded token', challenge({ token: CHALLENGE_TOKEN.slice(0, 143) + '=' })],
      ['a token in standard base64', challenge({ token: CHALLENGE_TOKEN.replace(/-/g, '+') })],
      ['a token of 5n+1 characters', challenge({ token: CHALLENGE_TOKEN + 'A' })],
      ['negative expiry', challenge({ expires_at: -1 })],
      ['negative pass', challenge({ pass_secs: -1 })],
      ['fractional pass', challenge({ pass_invoices: 1.5 })],
      ['retry as text', challenge({ retry: 'yes' as unknown as boolean })],
      ['an unknown kind', challenge({ puzzle: { ...puzzle('characters'), kind: 'maze' as 'characters' } })],
      ['a kind with the wrong input', challenge({ puzzle: { ...puzzle('characters'), input: 'number' } })],
      ['a puzzle with too much work', challenge({ puzzle: { ...puzzle('characters'), work_bits: 29 } })],
      ['a puzzle with negative work', challenge({ puzzle: { ...puzzle('characters'), work_bits: -1 } })],
      ['six characters', challenge({ puzzle: { ...puzzle('characters'), length: 6 as 5 } })],
      ['a turn of 12 steps', challenge({ puzzle: { ...puzzle('upright'), turn: { steps: 12 as 24 } } })],
      ['choose 3', challenge({ puzzle: { ...puzzle('odd'), choose: 3 as 2 } })],
      ['11 tiles', challenge({ puzzle: { ...puzzle('odd'), tiles: puzzle('odd').tiles!.slice(1) } })],
      ['tiles and an image', challenge({ puzzle: { ...puzzle('odd'), image: bitmap() } })],
      ['a picture missing', challenge({ puzzle: { ...puzzle('characters'), image: undefined } })],
      ['count without what', challenge({ puzzle: { ...puzzle('count'), of: undefined } })],
      ['count of stars', challenge({ puzzle: { ...puzzle('count'), of: 'star' as 'circle' } })],
      ['of on another kind', challenge({ puzzle: { ...puzzle('characters'), of: 'circle' } })],
      ['an unknown puzzle field', challenge({ puzzle: { ...puzzle('characters'), hint: 'ABCDE' } as never })],
      ['more than 16 KB', challenge({ puzzle: { ...puzzle('odd'), tiles: Array.from({ length: 12 }, () => bitmap(64, 64)) } })],
    ];
    for (const [why, value] of bad) expect(ChallengeSchema.safeParse(value).success, why).toBe(false);
    // Cyclic or unserialisable values are refused, not thrown.
    const cyclic: Record<string, unknown> = { ...challenge() };
    cyclic.self = cyclic;
    expect(ChallengeSchema.safeParse(cyclic).success).toBe(false);
    expect(ChallengeSchema.safeParse({ ...challenge(), big: 1n }).success).toBe(false);

    const ok = bitmap(16, 16);
    const badBitmaps: Array<[string, unknown]> = [
      ['too narrow', { ...bitmap(15, 16) }],
      ['too tall', { ...bitmap(16, 321) }],
      ['fractional', { ...ok, w: 16.5 }],
      ['depth 1', { ...ok, depth: 1 }],
      ['short pixels', { ...ok, px: ok.px.slice(4) }],
      ['long pixels', { ...ok, px: ok.px + 'AAAA' }],
      ['unpadded pixels', { ...bitmap(17, 16), px: bitmap(17, 16).px.replace(/=+$/, '') }],
      ['base64url pixels', { ...ok, px: ok.px.replace(/\+/g, '-').replace(/\//g, '_') + (ok.px.includes('+') || ok.px.includes('/') ? '' : '-AAA') }],
      ['padding inside', { ...ok, px: 'A=AA' + ok.px.slice(4) }],
      ['three padding characters', { ...ok, px: ok.px.slice(0, -4) + 'A===' }],
      ['not a string', { ...ok, px: 7 }],
      ['an unknown field', { ...ok, alt: 'x' }],
    ];
    for (const [why, value] of badBitmaps) expect(BitmapSchema.safeParse(value).success, why).toBe(false);
    expect(BitmapSchema.safeParse(bitmap(17, 16)).success).toBe(true);
    expect(BitmapSchema.safeParse(bitmap(320, 320)).success).toBe(true);
  });

  it('describes answers as create_invoice takes them', () => {
    expect(ChallengeAnswerSchema.safeParse({ token: CHALLENGE_TOKEN, nonce: '2' }).success).toBe(true);
    expect(ChallengeAnswerSchema.safeParse({ token: CHALLENGE_TOKEN, nonce: 'ffffffffffffffff', answer: 'ABCDE' }).success).toBe(true);
    for (const nonce of ['', 'F', '1'.repeat(17), 'x']) expect(ChallengeAnswerSchema.safeParse({ token: CHALLENGE_TOKEN, nonce }).success, nonce).toBe(false);
    expect(ChallengeAnswerSchema.safeParse({ token: CHALLENGE_TOKEN, nonce: '1', answer: 'x'.repeat(17) }).success).toBe(false);
  });
});
