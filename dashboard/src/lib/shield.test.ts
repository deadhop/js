import { describe, expect, it } from 'vitest';
import { calmLine, checksOffered, clock, countsLine, isUp, minutes, percent, reasons, shieldPatch, toForm, upHeadline } from './shield';
import { shieldSettings, shieldUp, shieldView } from '../test-helpers';

const NOW = 1_700_000_000; // 2023-11-14 22:13:20 UTC

describe('the shield in words', () => {
  it('gives a time of day within a day, else the date too', () => {
    expect(clock(NOW - 60, NOW)).toBe('22:12');
    expect(clock(NOW + 3600, NOW)).toBe('23:13');
    expect(clock(NOW - 2 * 86_400, NOW)).toBe('11-12 22:13');
  });

  it('says what a calm shield does', () => {
    expect(isUp(shieldView())).toBe(false);
    expect(calmLine(shieldView(), NOW)).toBe('Calm — no checks');
    expect(calmLine(shieldView({ hold: { up: false, until: NOW + 3600 } }), NOW)).toBe('Calm — lowered until 23:13');
    // A hold that keeps it up does not lower it.
    expect(calmLine(shieldView({ hold: { up: true, until: NOW + 3600 } }), NOW)).toBe('Calm — no checks');
    expect(calmLine(shieldView({}, { settings: shieldSettings({ mode: 'never' }) }), NOW)).toBe('Off — only the limits');
  });

  it('heads a shield that is up', () => {
    expect(isUp(shieldUp())).toBe(true);
    expect(upHeadline(shieldUp(), NOW)).toBe('Up since 22:13: new invoices need a check');
    expect(upHeadline(shieldUp({ state: 'cooling' }), NOW)).toBe('Cooling down: lowers itself after 30 quiet minutes');
    expect(upHeadline(shieldUp({ hold: { up: true, until: NOW + 86_400 } }), NOW)).toBe('Held up until 11-15 22:13: new invoices need a check');
    expect(upHeadline(shieldUp({ hold: { up: false, until: NOW + 60 } }), NOW)).toBe('Up since 22:13: new invoices need a check');
    expect(upHeadline(shieldUp({}, { settings: shieldSettings({ mode: 'always' }) }), NOW)).toBe('Always up: new invoices need a check');
  });

  it('builds the reason from the raised signals', () => {
    const offered = 'Customers solve a puzzle or let their device do some work; nobody is turned away.';
    expect(reasons(shieldUp())).toBe(`Invoices are being asked for 7.1× faster than usual, and 96% of the last hour's went unpaid. ${offered}`);
    const signals = shieldUp().status.signals;
    expect(reasons(shieldUp({ signals: { ...signals, unpaid_raised: false } }))).toBe(`Invoices are being asked for 7.1× faster than usual. ${offered}`);
    expect(reasons(shieldUp({ signals: { ...signals, watch_raised: true } }))).toBe(
      `Invoices are being asked for 7.1× faster than usual, 96% of the last hour's went unpaid, and 1,300 addresses are being watched at once. ${offered}`,
    );
    // Raised without a share to show (too few invoices) says nothing about it.
    const quiet = { ...signals, rate_raised: false, unpaid_raised: true, unpaid_share: null };
    expect(reasons(shieldUp({ signals: quiet, state: 'cooling' }))).toBe(`The signals are quiet again. ${offered}`);
    expect(reasons(shieldUp({ signals: quiet, hold: { up: true, until: NOW } }))).toBe(`An operator is holding it up. ${offered}`);
    expect(reasons(shieldUp({ signals: quiet }, { settings: shieldSettings({ mode: 'always' }) }))).toBe(`It is set to check every new invoice. ${offered}`);
  });

  it('says what a checked customer does', () => {
    expect(checksOffered(shieldSettings({ puzzles: [] }))).toBe("Customers' devices do some work; nobody is turned away.");
    expect(checksOffered(shieldSettings({ work_bits: 0 }))).toBe('Customers solve a puzzle; nobody is turned away.');
  });

  it('counts, rounds and formats', () => {
    expect(countsLine(shieldUp())).toBe('1,284 challenged · 41 passed · 0 refused');
    expect(percent(0.964)).toBe('96%');
    expect(minutes(90)).toBe('1.5');
    expect(minutes(86_400)).toBe('1,440');
  });
});

describe('the shield settings form', () => {
  const live = shieldSettings();

  it('starts from the live settings, with work at its default when it is off', () => {
    expect(toForm(live, live)).toEqual({ mode: 'auto', sensitivity: 'normal', cooldown_min: 30, pass_min: 10, pass_invoices: 3, puzzles: live.puzzles, random: true, work: true, work_bits: 24 });
    expect(toForm(shieldSettings({ work_bits: 0 }), shieldSettings({ work_bits: 20 }))).toMatchObject({ work: false, work_bits: 20 });
    expect(toForm(shieldSettings({ work_bits: 0 }), shieldSettings({ work_bits: 0 }))).toMatchObject({ work: false, work_bits: 24 });
  });

  it('sends only what changed, in seconds and in the service order', () => {
    expect(shieldPatch(live, toForm(live, live))).toEqual({});
    // An untouched 90 s cooldown shows as 1.5 minutes and is not sent back.
    const odd = shieldSettings({ cooldown_secs: 90 });
    expect(shieldPatch(odd, toForm(odd, odd))).toEqual({});
    const f = { ...toForm(live, live), mode: 'always' as const, sensitivity: 'high' as const, cooldown_min: 5, pass_min: 0, pass_invoices: 10, random: false, work: false };
    expect(shieldPatch(live, f)).toEqual({ mode: 'always', sensitivity: 'high', cooldown_secs: 300, pass_secs: 0, pass_invoices: 10, random: false, work_bits: 0 });
    // The same puzzles ticked in another order are no change; a removed one is.
    expect(shieldPatch(live, { ...toForm(live, live), puzzles: ['count', 'odd', 'upright', 'characters'] })).toEqual({});
    expect(shieldPatch(live, { ...toForm(live, live), puzzles: ['odd', 'characters'] })).toEqual({ puzzles: ['characters', 'odd'] });
    expect(shieldPatch(shieldSettings({ work_bits: 0 }), { ...toForm(live, live), work_bits: 20 })).toEqual({ work_bits: 20 });
  });

  it('says what is wrong instead', () => {
    const f = toForm(live, live);
    expect(shieldPatch(live, { ...f, cooldown_min: null })).toBe('Fill in every number.');
    expect(shieldPatch(live, { ...f, pass_min: null })).toBe('Fill in every number.');
    expect(shieldPatch(live, { ...f, pass_invoices: null })).toBe('Fill in every number.');
    expect(shieldPatch(live, { ...f, work_bits: null })).toBe('Fill in every number.');
    // Work that is off needs no number.
    expect(shieldPatch(live, { ...f, work: false, work_bits: null })).toEqual({ work_bits: 0 });
    expect(shieldPatch(live, { ...f, puzzles: [], work: false })).toBe('Offer at least one puzzle or accept work, or set “When to check” to Never.');
    expect(shieldPatch(live, { ...f, puzzles: [], work: false, mode: 'never' })).toEqual({ puzzles: [], work_bits: 0, mode: 'never' });
    expect(shieldPatch(live, { ...f, work_bits: 15 })).toBe('Work asked for must be between 16 and 28 bits.');
    expect(shieldPatch(live, { ...f, work_bits: 29 })).toBe('Work asked for must be between 16 and 28 bits.');
  });
});
