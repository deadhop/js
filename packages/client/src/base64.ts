// Strict base64 decoding, for the bytes of spam-check challenges. No `atob`:
// it is lenient about whitespace and padding, and this must refuse anything
// the service would not send.

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Decode `text`: standard base64 with padding, or (`url`) base64url without
 * padding. Null when it is anything else.
 */
export function decodeBase64(text: string, url: boolean): Uint8Array | null {
  let body = text;
  if (!url) {
    if (text.length % 4 !== 0) return null;
    body = text.replace(/={1,2}$/, '');
  }
  if (body.length % 4 === 1) return null;
  const alphabet = url ? URL_SAFE : STANDARD;
  const out = new Uint8Array(Math.floor((body.length * 3) / 4));
  let buffer = 0;
  let held = 0;
  let at = 0;
  for (let i = 0; i < body.length; i++) {
    const value = alphabet.indexOf(body[i]);
    if (value < 0) return null;
    buffer = ((buffer << 6) | value) & 0xffffff;
    held += 6;
    if (held >= 8) {
      held -= 8;
      out[at++] = (buffer >> held) & 0xff;
    }
  }
  return out;
}
