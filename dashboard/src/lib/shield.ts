// The spam shield in words, and its settings form. Pure functions only.
import { formatShortTime, formatTime } from '@deadhop/network-ui/lib/format';
import type { ShieldPatch } from './api';
import type { PuzzleKind, ShieldSettings, ShieldState, ShieldView } from './schemas';

/** A time of day (UTC) when it is within the last day, else date and time. */
export function clock(unix: number, now: number): string {
  return Math.abs(now - unix) < 86_400 ? formatTime(unix).slice(11, 16) : formatShortTime(unix);
}

const n = (v: number) => v.toLocaleString('en-US');

/** `0.96` -> `96%`. */
export const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Whether new invoices need a check now. */
export const isUp = (v: ShieldView) => v.status.state !== 'calm';

/** The one line of a calm shield. */
export function calmLine(v: ShieldView, now: number): string {
  if (v.settings.mode === 'never') return 'Off — only the limits';
  const hold = v.status.hold;
  if (hold !== null && !hold.up) return `Calm — lowered until ${clock(hold.until, now)}`;
  return 'Calm — no checks';
}

/** The headline of a shield that is up. */
export function upHeadline(v: ShieldView, now: number): string {
  const hold = v.status.hold;
  if (hold?.up) return `Held up until ${clock(hold.until, now)}: new invoices need a check`;
  if (v.settings.mode === 'always') return 'Always up: new invoices need a check';
  if (v.status.state === 'cooling') return `Cooling down: lowers itself after ${minutes(v.settings.cooldown_secs)} quiet minutes`;
  return `Up since ${clock(v.status.since, now)}: new invoices need a check`;
}

/** What raised it, in a sentence, then what customers are asked to do. */
export function reasons(v: ShieldView): string {
  const s = v.status.signals;
  const parts: string[] = [];
  if (s.rate_raised) parts.push(`Invoices are being asked for ${s.rate_ratio.toFixed(1)}× faster than usual`);
  if (s.unpaid_raised && s.unpaid_share !== null) parts.push(`${percent(s.unpaid_share)} of the last hour's went unpaid`);
  if (s.watch_raised) parts.push(`${n(s.watched)} addresses are being watched at once`);
  let why: string;
  if (parts.length > 0) {
    const last = parts.pop()!;
    why = `${parts.length > 0 ? `${parts.join(', ')}, and ${last}` : last}.`;
  } else if (v.status.hold?.up) {
    why = 'An operator is holding it up.';
  } else if (v.settings.mode === 'always') {
    why = 'It is set to check every new invoice.';
  } else {
    why = 'The signals are quiet again.';
  }
  return `${why} ${checksOffered(v.settings)}`;
}

/** What a checked customer does. */
export function checksOffered(s: ShieldSettings): string {
  if (s.puzzles.length === 0) return "Customers' devices do some work; nobody is turned away.";
  if (s.work_bits === 0) return 'Customers solve a puzzle; nobody is turned away.';
  return 'Customers solve a puzzle or let their device do some work; nobody is turned away.';
}

/** `1,284 challenged · 41 passed · 0 refused` */
export function countsLine(v: ShieldView): string {
  const c = v.status.counts;
  return `${n(c.challenged)} challenged · ${n(c.passed_puzzle + c.passed_work)} passed · ${n(c.refused)} refused`;
}

export const STATE_LABEL: Record<ShieldState, string> = { calm: 'calm', challenging: 'challenging', cooling: 'cooling down' };

/** Seconds as whole or fractional minutes, for reading. */
export function minutes(secs: number): string {
  return n(Math.round((secs / 60) * 10) / 10);
}

/** The multiple of the usual rate that counts as raised, per sensitivity (as the service has it). */
export const MULTIPLE: Record<ShieldSettings['sensitivity'], number> = { low: 10, normal: 5, high: 3 };

// ---- Settings form ----

/** Every puzzle kind, in the order the service takes them. */
export const PUZZLES: { kind: PuzzleKind; label: string }[] = [
  { kind: 'characters', label: 'Characters' },
  { kind: 'upright', label: 'Turn it upright' },
  { kind: 'odd', label: 'Odd one out' },
  { kind: 'count', label: 'Count' },
];

/** Bounds of the work asked for, in bits. */
export const WORK_BITS = { min: 16, max: 28 };

/** The shield's settings as the form edits them: times in minutes, work on or off. */
export interface ShieldForm {
  mode: ShieldSettings['mode'];
  sensitivity: ShieldSettings['sensitivity'];
  cooldown_min: number | null;
  pass_min: number | null;
  pass_invoices: number | null;
  puzzles: PuzzleKind[];
  random: boolean;
  work: boolean;
  work_bits: number | null;
}

export function toForm(s: ShieldSettings, defaults: ShieldSettings): ShieldForm {
  return {
    mode: s.mode,
    sensitivity: s.sensitivity,
    cooldown_min: s.cooldown_secs / 60,
    pass_min: s.pass_secs / 60,
    pass_invoices: s.pass_invoices,
    puzzles: [...s.puzzles],
    random: s.random,
    work: s.work_bits > 0,
    // Turning work on starts from the value it had, or the service's default.
    work_bits: s.work_bits > 0 ? s.work_bits : defaults.work_bits > 0 ? defaults.work_bits : 24,
  };
}

/** The puzzles in the service's order, each once. */
const ordered = (kinds: PuzzleKind[]) => PUZZLES.map((p) => p.kind).filter((k) => kinds.includes(k));

/** Only the fields that differ from the live settings, or what is wrong with the form. */
export function shieldPatch(live: ShieldSettings, f: ShieldForm): ShieldPatch | string {
  if (f.cooldown_min === null || f.pass_min === null || f.pass_invoices === null || (f.work && f.work_bits === null)) return 'Fill in every number.';
  if (f.mode !== 'never' && f.puzzles.length === 0 && !f.work) return 'Offer at least one puzzle or accept work, or set “When to check” to Never.';
  if (f.work && (f.work_bits! < WORK_BITS.min || f.work_bits! > WORK_BITS.max)) return `Work asked for must be between ${WORK_BITS.min} and ${WORK_BITS.max} bits.`;
  const next: Omit<ShieldSettings, 'address_pool'> = {
    mode: f.mode,
    sensitivity: f.sensitivity,
    cooldown_secs: Math.round(f.cooldown_min * 60),
    pass_secs: Math.round(f.pass_min * 60),
    pass_invoices: f.pass_invoices,
    puzzles: ordered(f.puzzles),
    random: f.random,
    work_bits: f.work ? f.work_bits! : 0,
  };
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    const changed = key === 'puzzles' ? next.puzzles.join() !== ordered(live.puzzles).join() : next[key] !== live[key];
    if (changed) patch[key] = next[key];
  }
  return patch as ShieldPatch;
}
