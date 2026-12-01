import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivateKeySigner, type NostrSigner } from '@contextvm/sdk';
import { verifyEvent, type NostrEvent } from 'nostr-tools';
import { authRelayPool } from './auth.ts';

const URL = 'ws://127.0.0.1:7777';
type Frame = [string, ...unknown[]];

/**
 * A relay's end of a WebSocket, standing in for the socket applesauce-relay
 * opens: it records what the client sends and lets the test answer.
 */
class FakeSocket {
  static all: FakeSocket[] = [];
  /** A challenge the relay sends as soon as the connection opens, as deadhop-relay does. */
  static challengeOnOpen: string | null = null;
  readyState = 0;
  binaryType = 'blob';
  protocol = '';
  sent: Frame[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({ type: 'open' });
      if (FakeSocket.challengeOnOpen !== null) this.receive(['AUTH', FakeSocket.challengeOnOpen]);
    }, 0);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Frame);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: '', wasClean: true });
  }

  /** The relay sends `frame`. */
  receive(frame: Frame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  /** The connection is lost. */
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: '', wasClean: false });
  }

  frames(type: string): Frame[] {
    return this.sent.filter((f) => f[0] === type);
  }
}

const latest = (): FakeSocket => FakeSocket.all[FakeSocket.all.length - 1];

function pool(signer: NostrSigner) {
  return authRelayPool([URL], signer, {
    relayOptions: { WebSocket: FakeSocket as never },
    reconnectBaseDelayMs: 5,
    reconnectMaxDelayMs: 5,
  });
}

/** Open a pool with one subscription for replies to `pubkey`; resolves once the REQ is out. */
async function subscribed(signer: NostrSigner, onEvent: (e: NostrEvent) => void = () => undefined) {
  const relays = pool(signer);
  await relays.connect();
  const pubkey = await signer.getPublicKey();
  await relays.subscribe([{ kinds: [25910, 1059, 21059], '#p': [pubkey] }], onEvent);
  await vi.waitFor(() => expect(FakeSocket.all.at(-1)?.frames('REQ').length).toBe(1));
  return { relays, pubkey, socket: latest() };
}

/** Wait for the client's AUTH frame on `socket` and return its event. */
async function authEvent(socket: FakeSocket, n = 1): Promise<NostrEvent> {
  await vi.waitFor(() => expect(socket.frames('AUTH').length).toBe(n));
  return socket.frames('AUTH')[n - 1][1] as NostrEvent;
}

async function reply(pubkey: string): Promise<NostrEvent> {
  const server = new PrivateKeySigner();
  return server.signEvent({ kind: 21059, created_at: Math.floor(Date.now() / 1000), tags: [['p', pubkey]], content: 'sealed' } as never);
}

describe('authRelayPool', () => {
  afterEach(() => {
    FakeSocket.all = [];
    FakeSocket.challengeOnOpen = null;
  });

  it('answers the challenge sent on connect, and still subscribes once', async () => {
    FakeSocket.challengeOnOpen = 'on-open';
    const signer = new PrivateKeySigner();
    const { relays, pubkey, socket } = await subscribed(signer);
    const auth = await authEvent(socket);
    expect(auth.pubkey).toBe(pubkey);
    expect(auth.tags).toEqual([
      ['relay', URL],
      ['challenge', 'on-open'],
    ]);
    socket.receive(['OK', auth.id, true, '']);
    await new Promise((r) => setTimeout(r, 20));
    expect(socket.frames('REQ')).toHaveLength(1);
    await relays.disconnect();
  });

  it('does not hold requests back while the AUTH signature is pending', async () => {
    const signer = new PrivateKeySigner();
    let sign: () => void = () => undefined;
    const original = signer.signEvent.bind(signer);
    vi.spyOn(signer, 'signEvent').mockImplementation((e) => new Promise((resolve) => (sign = () => resolve(original(e)))));
    const { relays, socket } = await subscribed(signer);
    socket.receive(['AUTH', 'slow']);
    const event = await new PrivateKeySigner().signEvent({ kind: 25910, created_at: 1, tags: [], content: '{}' } as never);
    const published = relays.publish(event);
    await vi.waitFor(() => expect(socket.frames('EVENT')).toHaveLength(1));
    socket.receive(['OK', event.id, true, '']);
    await published;
    expect(socket.frames('AUTH')).toEqual([]);
    sign();
    await authEvent(socket);
    await relays.disconnect();
  });

  it('answers a challenge with a kind 22242 event signed by the session key', async () => {
    const signer = new PrivateKeySigner();
    const received: NostrEvent[] = [];
    const { relays, pubkey, socket } = await subscribed(signer, (e) => received.push(e));
    socket.receive(['AUTH', 'challenge-1']);
    const auth = await authEvent(socket);
    expect(auth.kind).toBe(22242);
    expect(auth.content).toBe('');
    expect(auth.pubkey).toBe(pubkey);
    expect(auth.tags).toEqual([
      ['relay', URL],
      ['challenge', 'challenge-1'],
    ]);
    expect(verifyEvent(auth)).toBe(true);
    socket.receive(['OK', auth.id, true, '']);

    // The subscription carries on: replies arrive.
    const subId = socket.frames('REQ')[0][1];
    const event = await reply(pubkey);
    socket.receive(['EVENT', subId, event]);
    await vi.waitFor(() => expect(received.map((e) => e.id)).toEqual([event.id]));
    expect(socket.frames('REQ')).toHaveLength(1);
    await relays.disconnect();
  });

  it('sends no AUTH to a relay that never asks, and does not hold back requests', async () => {
    const signer = new PrivateKeySigner();
    const signEvent = vi.spyOn(signer, 'signEvent');
    const { relays, socket } = await subscribed(signer);
    const event = await new PrivateKeySigner().signEvent({ kind: 25910, created_at: 1, tags: [], content: '{}' } as never);
    const published = relays.publish(event);
    await vi.waitFor(() => expect(socket.frames('EVENT')).toHaveLength(1));
    socket.receive(['OK', event.id, true, '']);
    await published;
    expect(socket.frames('AUTH')).toEqual([]);
    expect(signEvent).not.toHaveBeenCalled();
    await relays.disconnect();
  });

  it('answers the new challenge after a reconnect', async () => {
    const signer = new PrivateKeySigner();
    const { relays, pubkey, socket } = await subscribed(signer);
    socket.receive(['AUTH', 'first']);
    const first = await authEvent(socket);
    socket.receive(['OK', first.id, true, '']);

    socket.drop();
    await vi.waitFor(() => expect(FakeSocket.all.length).toBe(2));
    const again = latest();
    await vi.waitFor(() => expect(again.frames('REQ')).toHaveLength(1));
    again.receive(['AUTH', 'second']);
    const second = await authEvent(again);
    expect(second.pubkey).toBe(pubkey);
    expect(second.tags).toContainEqual(['challenge', 'second']);
    await relays.disconnect();
  });

  it('answers on the relays the pool makes when it rebuilds itself', async () => {
    const signer = new PrivateKeySigner();
    const { relays, pubkey, socket } = await subscribed(signer);
    // The relay does not answer the liveness probe, so the pool replaces its relays.
    expect(await relays.probe(10)).toBe(false);
    const fresh = latest();
    expect(fresh).not.toBe(socket);
    await vi.waitFor(() => expect(fresh.frames('REQ').some((f) => JSON.stringify(f).includes(pubkey))).toBe(true));
    fresh.receive(['AUTH', 'rebuilt']);
    const auth = await authEvent(fresh);
    expect(auth.pubkey).toBe(pubkey);
    expect(auth.tags).toContainEqual(['challenge', 'rebuilt']);
    await relays.disconnect();
  });

  it('answers a relay that asks again on the same connection', async () => {
    const { relays, socket } = await subscribed(new PrivateKeySigner());
    socket.receive(['AUTH', 'one']);
    socket.receive(['OK', (await authEvent(socket)).id, true, '']);
    socket.receive(['AUTH', 'two']);
    expect((await authEvent(socket, 2)).tags).toContainEqual(['challenge', 'two']);
    await relays.disconnect();
  });

  it('subscribes once more after an auth-required CLOSED, once authenticated', async () => {
    const signer = new PrivateKeySigner();
    const received: NostrEvent[] = [];
    const { relays, pubkey, socket } = await subscribed(signer, (e) => received.push(e));
    const subId = socket.frames('REQ')[0][1];
    socket.receive(['CLOSED', subId, 'auth-required: authenticate as the p key']);
    socket.receive(['AUTH', 'late']);
    const auth = await authEvent(socket);
    // Not before the relay accepted the AUTH.
    expect(socket.frames('REQ')).toHaveLength(1);
    socket.receive(['OK', auth.id, true, '']);
    await vi.waitFor(() => expect(socket.frames('REQ')).toHaveLength(2));
    const [, againId, ...filters] = socket.frames('REQ')[1];
    expect(filters).toEqual(socket.frames('REQ')[0].slice(2));

    const event = await reply(pubkey);
    socket.receive(['EVENT', againId, event]);
    await vi.waitFor(() => expect(received.map((e) => e.id)).toEqual([event.id]));
    // Once only.
    await new Promise((r) => setTimeout(r, 20));
    expect(socket.frames('REQ')).toHaveLength(2);
    await relays.disconnect();
  });

  it('ignores a signer that refuses or throws', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      for (const fail of [() => Promise.reject(new Error('declined')), () => { throw new Error('locked'); }]) {
        const signer = new PrivateKeySigner();
        const signEvent = vi.spyOn(signer, 'signEvent').mockImplementation(fail as never);
        const { relays, socket } = await subscribed(signer);
        socket.receive(['AUTH', 'nope']);
        await vi.waitFor(() => expect(signEvent).toHaveBeenCalledTimes(1));
        await new Promise((r) => setTimeout(r, 10));
        expect(socket.frames('AUTH')).toEqual([]);
        await relays.disconnect();
        FakeSocket.all = [];
      }
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
