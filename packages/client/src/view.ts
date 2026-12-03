// What a checkout looks like, as plain data. Every framework's components
// render exactly this, so they all show the same thing.
import { TURN_STEPS } from './challenge.ts';
import type { CheckoutState } from './checkout.ts';
import { formatBtc, formatSats, receivedSummary, statusLabel, timeLeft } from './format.ts';
import { qrShape, type QrShape } from './qr.ts';
import type { Bitmap, Invoice, InvoiceStatus, PuzzleInput, PuzzleShape } from './schemas.ts';

/** Rendering of one invoice. */
export interface InvoiceView {
  status: InvoiceStatus;
  statusLabel: string;
  amountBtc: string;
  amountSats: string;
  /** The creator's note, or null. Plain text from a possibly untrusted creator. */
  memo: string | null;
  /** Whether to show the QR code, address and copy button. */
  payable: boolean;
  bip21: string;
  address: string;
  /** QR code of `bip21` (null when not payable). */
  qr: QrShape | null;
  /** `Expires in 59m 10s`, or empty. */
  expiry: string;
  /** What has arrived so far, or null before anything has. */
  received: string | null;
}

/** Build the view of `invoice` at Unix time `now`. */
export function invoiceView(invoice: Invoice, now: number): InvoiceView {
  const payable = invoice.status === 'pending' || invoice.status === 'detected';
  const left = invoice.status === 'pending' ? timeLeft(invoice.expires_at, now) : '';
  return {
    status: invoice.status,
    statusLabel: statusLabel(invoice.status),
    amountBtc: formatBtc(invoice.amount_sat),
    amountSats: formatSats(invoice.amount_sat),
    memo: invoice.memo === '' ? null : invoice.memo,
    payable,
    bip21: invoice.bip21,
    address: invoice.address,
    qr: payable ? qrShape(invoice.bip21) : null,
    expiry: left ? `Expires in ${left}` : '',
    received: invoice.received_sat > 0 ? receivedSummary(invoice) : null,
  };
}

/** Status line while there is no invoice to show yet, or null. */
export function progressMessage(state: CheckoutState): string | null {
  if (state.phase === 'creating') return 'Preparing invoice…';
  if (state.phase === 'loading') return 'Loading invoice…';
  return null;
}

/** `Pay 5,000 sats`. */
export function payLabel(amountSat: number): string {
  return `Pay ${formatSats(amountSat)}`;
}

/** Parse an amount typed in sats (`5000`, `5,000`, `5 000`); null if it is not a positive whole number. */
export function parseSats(input: string): number | null {
  const digits = input.replace(/[\s,_]/g, '');
  if (!/^[0-9]{1,16}$/.test(digits)) return null;
  const n = Number(digits);
  return n > 0 && Number.isSafeInteger(n) ? n : null;
}

/** Labels used by the components; override any of them for another language. */
export interface Labels {
  pay: (amountSat: number) => string;
  create: string;
  amount: string;
  memo: string;
  memoNote: string;
  copy: string;
  copied: string;
  openInWallet: string;
  qr: string;
  invalidAmount: string;
  again: string;
  /** Spam check: heading. */
  checkTitle: string;
  /** Spam check: why it is asked. */
  checkIntro: string;
  /** Spam check prompts, one per puzzle kind. */
  checkCharacters: string;
  checkUpright: string;
  checkOdd: string;
  checkCount: (of: PuzzleShape) => string;
  /** The button that sends an answer. */
  checkSubmit: string;
  /** The same button for a picture to turn. */
  checkDone: string;
  checkAnother: string;
  checkWork: string;
  checkWorkNote: string;
  checkTurnLeft: string;
  checkTurnRight: string;
  checkWorking: string;
  /** Work done, likely, in percent (0 to 100). */
  checkProgress: (percent: number) => string;
  checkRetry: string;
  checkPuzzle: string;
  /** Accessible name of the puzzle picture. */
  checkPicture: string;
  /** Accessible name of tile `n` (from 1). */
  checkTile: (n: number) => string;
}

const PLURALS: Record<PuzzleShape, string> = { circle: 'circles', square: 'squares', triangle: 'triangles' };

/** English defaults. */
export const LABELS: Labels = {
  pay: payLabel,
  create: 'Create invoice',
  amount: 'Amount (sats)',
  memo: 'Note (optional)',
  memoNote: 'Note from the invoice creator:',
  copy: 'Copy address',
  copied: 'Copied',
  openInWallet: 'Open in wallet',
  qr: 'Payment QR code',
  invalidAmount: 'Enter a whole number of sats.',
  again: 'New invoice',
  checkTitle: 'One quick check',
  checkIntro: "This shop is getting a lot of fake orders right now. Show you're a person and your invoice appears straight away.",
  checkCharacters: 'Type the five characters',
  checkUpright: 'Turn it until it is upright',
  checkOdd: 'Pick the two that are different',
  checkCount: (of) => `How many filled ${PLURALS[of]}?`,
  checkSubmit: 'Check',
  checkDone: 'Done',
  checkAnother: 'New picture',
  checkWork: "Can't see it? Let this device do the work",
  checkWorkNote: 'Your device computes for a short while. Nothing is sent but the result.',
  checkTurnLeft: 'Turn left',
  checkTurnRight: 'Turn right',
  checkWorking: 'Your device is working',
  checkProgress: (percent) => `${percent}% done`,
  checkRetry: "That wasn't right. Here's a new one.",
  checkPuzzle: 'Solve a puzzle instead',
  checkPicture: 'Picture to check',
  checkTile: (n) => `Tile ${n}`,
};

/** Rendering of a spam check (checkout phases `challenge` and `working`). */
export interface ChallengeView {
  /** `working`: the device is computing; show `progress`, not the puzzle. */
  working: boolean;
  title: string;
  intro: string;
  /** Shown after a wrong answer, or null. */
  retry: string | null;
  /** What the puzzle asks ('' without a puzzle). Use it as the input's label. */
  prompt: string;
  /** How to answer, or null without a puzzle. */
  input: PuzzleInput | null;
  /** Most characters to type (`text` and `number`). */
  maxLength: number;
  /** The picture (`text`, `turn` and `number`), or null. */
  image: Bitmap | null;
  /** The 12 tiles to choose from (`choose`), or none. */
  tiles: Bitmap[];
  /** How many tiles to choose. */
  choose: number;
  /** Degrees per turn step (`turn`). */
  turnDegrees: number;
  /** Text of the button that sends the answer. */
  submit: string;
  /** Whether to offer letting the device do the work instead. */
  canWork: boolean;
  /** While working: whether to offer going back to the puzzle. */
  canPuzzle: boolean;
  /** Work done, likely, 0 to 1. */
  progress: number;
  /** `progress` in whole percent. */
  percent: number;
  /** `progress` in words. */
  progressText: string;
}

/** The view of a spam check, or null outside phases `challenge` and `working`. */
export function challengeView(state: CheckoutState, labels: Labels): ChallengeView | null {
  const c = state.challenge;
  if ((state.phase !== 'challenge' && state.phase !== 'working') || !c) return null;
  const p = c.puzzle;
  const prompts: Record<string, string> = {
    characters: labels.checkCharacters,
    upright: labels.checkUpright,
    odd: labels.checkOdd,
    count: labels.checkCount(p?.of ?? 'circle'),
  };
  const progress = Math.min(1, Math.max(0, state.workProgress ?? 0));
  const percent = Math.floor(progress * 100);
  return {
    working: state.phase === 'working',
    title: labels.checkTitle,
    intro: labels.checkIntro,
    retry: state.retry ? labels.checkRetry : null,
    prompt: p ? prompts[p.kind] : '',
    input: p?.input ?? null,
    maxLength: p?.input === 'number' ? 3 : (p?.length ?? 5),
    image: p?.image ?? null,
    tiles: p?.tiles ?? [],
    choose: p?.choose ?? 2,
    turnDegrees: 360 / (p?.turn?.steps ?? TURN_STEPS),
    submit: p?.input === 'turn' ? labels.checkDone : labels.checkSubmit,
    canWork: c.work_bits !== undefined,
    canPuzzle: state.route === 'work' && p !== undefined,
    progress,
    percent,
    progressText: labels.checkProgress(percent),
  };
}

/** What someone has entered so far: typed text (`text`, `number`), turn steps, chosen tiles (from 0). */
export interface ChallengeDraft {
  text: string;
  steps: number;
  tiles: number[];
}

/** An empty draft. */
export const EMPTY_DRAFT: ChallengeDraft = { text: '', steps: 0, tiles: [] };

/** Turn by `delta` steps, staying within one full turn (0 to 23). */
export function turnBy(steps: number, delta: number, total: number = TURN_STEPS): number {
  return (((steps + delta) % total) + total) % total;
}

/** Choose or unchoose tile `index`; choosing one more than allowed drops the oldest choice. */
export function toggleTile(chosen: readonly number[], index: number, choose = 2): number[] {
  return chosen.includes(index) ? chosen.filter((t) => t !== index) : [...chosen, index].slice(-choose);
}

/** The answer to send for `draft`, or null when it is not complete yet. */
export function draftAnswer(view: Pick<ChallengeView, 'input' | 'choose'>, draft: ChallengeDraft): string | null {
  switch (view.input) {
    case 'text':
      return draft.text.trim() === '' ? null : draft.text;
    case 'number':
      return /^\s*\d+\s*$/.test(draft.text) ? draft.text.trim() : null;
    case 'turn':
      return String(turnBy(draft.steps, 0));
    case 'choose':
      return draft.tiles.length === view.choose ? [...draft.tiles].sort((a, b) => a - b).join(',') : null;
    default:
      return null;
  }
}
