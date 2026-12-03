import { describe, expect, it } from 'vitest';
import { EMPTY_DRAFT, LABELS, challengeView, draftAnswer, invoiceView, parseSats, payLabel, progressMessage, toggleTile, turnBy, type ChallengeDraft } from './view.ts';
import type { CheckoutState } from './checkout.ts';
import { challenge, puzzle } from '../../shared/test/challenge.ts';
import { invoice } from './test-helpers.ts';
import { ApiError } from './api.ts';

describe('invoiceView', () => {
  it('shows a payable invoice with QR, address and countdown', () => {
    const v = invoiceView(invoice(), 1_700_000_000);
    expect(v).toMatchObject({
      status: 'pending',
      statusLabel: 'Awaiting payment',
      amountBtc: '0.00050000 BTC',
      amountSats: '50,000 sats',
      memo: 'table 4',
      payable: true,
      expiry: 'Expires in 1h 0m',
      received: null,
    });
    expect(v.qr?.path.length).toBeGreaterThan(0);
  });

  it('hides payment details once settled or expired, and summarises receipts', () => {
    const paid = invoiceView(invoice({ status: 'confirmed', received_sat: 50_000, confirmed_sat: 50_000, memo: '' }), 0);
    expect(paid).toMatchObject({ payable: false, qr: null, memo: null, expiry: '' });
    expect(paid.received).toContain('Received 50,000 sats');
    expect(invoiceView(invoice({ status: 'detected', received_sat: 1 }), 0)).toMatchObject({ payable: true, expiry: '' });
    expect(invoiceView(invoice(), 1_800_000_000).expiry).toBe('');
    expect(invoiceView(invoice({ status: 'expired' }), 0).payable).toBe(false);
  });
});

describe('helpers', () => {
  it('describe progress, label buttons and parse amounts', () => {
    const base = { invoice: null, error: null, now: 0 };
    expect(progressMessage({ ...base, phase: 'creating' })).toBe('Preparing invoice…');
    expect(progressMessage({ ...base, phase: 'loading' })).toBe('Loading invoice…');
    expect(progressMessage({ ...base, phase: 'error', error: new ApiError('network') })).toBeNull();
    expect(payLabel(5000)).toBe('Pay 5,000 sats');
    expect(LABELS.pay(21)).toBe('Pay 21 sats');
    expect(parseSats('5000')).toBe(5000);
    expect(parseSats(' 5,000 ')).toBe(5000);
    expect(parseSats('5 000_000')).toBe(5_000_000);
    for (const bad of ['', '0', '-1', '1.5', 'abc', '1e3', '99999999999999999']) expect(parseSats(bad), bad).toBeNull();
  });
});

describe('challengeView', () => {
  const base = { invoice: null, error: null, now: 0 };
  const at = (over: Partial<CheckoutState>): CheckoutState => ({ ...base, phase: 'challenge', challenge: challenge(), ...over });

  it('is null outside a check', () => {
    expect(challengeView({ ...base, phase: 'idle' }, LABELS)).toBeNull();
    expect(challengeView({ ...base, phase: 'creating', challenge: challenge() }, LABELS)).toBeNull();
    expect(challengeView({ ...base, phase: 'challenge' }, LABELS)).toBeNull();
  });

  it('words each kind of puzzle', () => {
    const chars = challengeView(at({}), LABELS)!;
    expect(chars).toMatchObject({
      working: false,
      title: 'One quick check',
      intro: expect.stringContaining('fake orders'),
      retry: null,
      prompt: 'Type the five characters',
      input: 'text',
      maxLength: 5,
      tiles: [],
      submit: 'Check',
      canWork: true,
      canPuzzle: false,
      progress: 0,
      percent: 0,
      progressText: '0% done',
    });
    expect(chars.image).toEqual(puzzle('characters').image);
    expect(challengeView(at({ challenge: challenge({ puzzle: puzzle('upright') }) }), LABELS)).toMatchObject({
      prompt: 'Turn it until it is upright',
      input: 'turn',
      turnDegrees: 15,
      submit: 'Done',
    });
    const odd = challengeView(at({ challenge: challenge({ puzzle: puzzle('odd') }) }), LABELS)!;
    expect(odd).toMatchObject({ prompt: 'Pick the two that are different', input: 'choose', choose: 2, image: null });
    expect(odd.tiles).toHaveLength(12);
    expect(challengeView(at({ challenge: challenge({ puzzle: puzzle('count') }) }), LABELS)).toMatchObject({
      prompt: 'How many filled circles?',
      input: 'number',
      maxLength: 3,
    });
    for (const of of ['square', 'triangle'] as const) expect(LABELS.checkCount(of)).toBe(`How many filled ${of}s?`);
    // The details the service may leave out have defaults.
    const { length: _l, ...bare } = puzzle('characters');
    const { turn: _t, ...unturned } = puzzle('upright');
    const { choose: _c, ...unchosen } = puzzle('odd');
    expect(challengeView(at({ challenge: challenge({ puzzle: bare }) }), LABELS)!.maxLength).toBe(5);
    expect(challengeView(at({ challenge: challenge({ puzzle: unturned }) }), LABELS)!.turnDegrees).toBe(15);
    expect(challengeView(at({ challenge: challenge({ puzzle: unchosen }) }), LABELS)!.choose).toBe(2);
    expect(LABELS.checkTile(3)).toBe('Tile 3');
  });

  it('shows retries, the routes on offer, and progress', () => {
    expect(challengeView(at({ retry: true }), LABELS)!.retry).toBe("That wasn't right. Here's a new one.");
    expect(challengeView(at({ challenge: challenge({ work_bits: undefined }) }), LABELS)!.canWork).toBe(false);
    const working = challengeView(at({ phase: 'working', route: 'work', workProgress: 0.426 }), LABELS)!;
    expect(working).toMatchObject({ working: true, canPuzzle: true, percent: 42, progressText: '42% done' });
    expect(challengeView(at({ phase: 'working', route: 'puzzle', workProgress: 2 }), LABELS)).toMatchObject({ canPuzzle: false, progress: 1 });
    const workOnly = challengeView(at({ phase: 'working', route: 'work', challenge: challenge({ puzzle: undefined }), workProgress: -1 }), LABELS)!;
    expect(workOnly).toMatchObject({ canPuzzle: false, prompt: '', input: null, image: null, progress: 0, submit: 'Check' });
    const custom = challengeView(at({}), { ...LABELS, checkTitle: 'Kurzer Check', checkProgress: (p) => `${p} %` })!;
    expect(custom.title).toBe('Kurzer Check');
    expect(custom.progressText).toBe('0 %');
  });
});

describe('challenge drafts', () => {
  it('turn within one full turn', () => {
    expect(turnBy(0, -1)).toBe(23);
    expect(turnBy(23, 1)).toBe(0);
    expect(turnBy(5, 2)).toBe(7);
    expect(turnBy(0, -1, 12)).toBe(11);
  });

  it('choose tiles, dropping the oldest past the limit', () => {
    expect(toggleTile([], 3)).toEqual([3]);
    expect(toggleTile([3], 3)).toEqual([]);
    expect(toggleTile([3, 5], 7)).toEqual([5, 7]);
    expect(toggleTile([3], 7, 1)).toEqual([7]);
  });

  it('give an answer only when it is complete', () => {
    const draft = (over: Partial<ChallengeDraft>) => ({ ...EMPTY_DRAFT, ...over });
    expect(draftAnswer({ input: 'text', choose: 2 }, draft({ text: '  ' }))).toBeNull();
    expect(draftAnswer({ input: 'text', choose: 2 }, draft({ text: 'ab cd' }))).toBe('ab cd');
    expect(draftAnswer({ input: 'number', choose: 2 }, draft({ text: 'seven' }))).toBeNull();
    expect(draftAnswer({ input: 'number', choose: 2 }, draft({ text: ' 7 ' }))).toBe('7');
    expect(draftAnswer({ input: 'turn', choose: 2 }, draft({ steps: 25 }))).toBe('1');
    expect(draftAnswer({ input: 'turn', choose: 2 }, draft({}))).toBe('0');
    expect(draftAnswer({ input: 'choose', choose: 2 }, draft({ tiles: [10] }))).toBeNull();
    expect(draftAnswer({ input: 'choose', choose: 2 }, draft({ tiles: [10, 2] }))).toBe('2,10');
    expect(draftAnswer({ input: null, choose: 2 }, draft({ text: 'x' }))).toBeNull();
  });
});
