// Sample spam-check challenges, as the service sends them in a `capacity`
// error's `data.challenge`. Every one is valid under `ChallengeSchema`.
// Dependency-free (types only), so @deadhop/client's own tests, the framework
// packages and the dashboard can all use it.
import type { Bitmap, Challenge, ChallengePuzzle, PuzzleKind } from '../../client/src/schemas.ts';

/**
 * A token (108 bytes, base64url) picked so that work on it is found at once:
 * nonce `2` gives SHA-256(token ‖ nonce) 18 leading zero bits, enough for any
 * route up to 18 bits, found by a scan from 0 in three hashes.
 */
export const CHALLENGE_TOKEN = 'AAAFm5_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYar0PUaP2SJrtP4HUJnjLHW-yBFao-02f4jSG2St9wBJktwlbrfBClOc5i94gcsUXabwOUKL1R5nsPoDTJXfKHG6xA1Wn-kye4TOF2C';
/** The first nonce with 16 (indeed 18) bits of work on `CHALLENGE_TOKEN`. */
export const CHALLENGE_NONCE = '2';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    out += i + 1 < bytes.length ? ALPHABET[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? ALPHABET[n & 63] : '=';
  }
  return out;
}

/**
 * A `w`×`h` picture: a frame of ink (3), a diagonal of secondary ink (2),
 * noise (1) every 5th pixel, background (0) elsewhere. `seed` shifts the noise.
 */
export function bitmap(w = 16, h = 16, seed = 0): Bitmap {
  const levels: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      levels.push(x === 0 || y === 0 || x === w - 1 || y === h - 1 ? 3 : x === y ? 2 : (x + y * w + seed) % 5 === 0 ? 1 : 0);
    }
  }
  const bytes: number[] = [];
  for (let i = 0; i < levels.length; i += 4) {
    bytes.push((levels[i] << 6) | ((levels[i + 1] ?? 0) << 4) | ((levels[i + 2] ?? 0) << 2) | (levels[i + 3] ?? 0));
  }
  return { w, h, depth: 2, px: base64(bytes) };
}

/** A puzzle of `kind`, as the service words it, needing `workBits` of work with the answer. */
export function puzzle(kind: PuzzleKind, workBits = 8): ChallengePuzzle {
  switch (kind) {
    case 'characters':
      return { kind, work_bits: workBits, input: 'text', length: 5, image: bitmap(120, 40) };
    case 'upright':
      return { kind, work_bits: workBits, input: 'turn', turn: { steps: 24 }, image: bitmap(64, 64) };
    case 'odd':
      return { kind, work_bits: workBits, input: 'choose', choose: 2, tiles: Array.from({ length: 12 }, (_, i) => bitmap(16, 16, i)) };
    case 'count':
      return { kind, of: 'circle', work_bits: workBits, input: 'number', image: bitmap(96, 64) };
  }
}

/** A challenge with both routes: 16 bits of work, or a `characters` puzzle with 8 bits. */
export function challenge(over: Partial<Challenge> = {}): Challenge {
  return {
    v: 1,
    token: CHALLENGE_TOKEN,
    expires_at: 4_000_000_000,
    work_bits: 16,
    pass_secs: 600,
    pass_invoices: 3,
    retry: false,
    puzzle: puzzle('characters'),
    ...over,
  };
}

/** What a JSON-RPC error carrying `c` looks like when thrown by the MCP client. */
export function capacityError(c: unknown = challenge()): { code: number; message: string; data: { code: 'capacity'; challenge: unknown } } {
  return { code: -32005, message: 'MCP error -32005: a check is needed: see data.challenge', data: { code: 'capacity', challenge: c } };
}
