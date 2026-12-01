// NIP-42 AUTH for the relays of a connection. A relay may deliver ContextVM
// messages and gift wraps only to a connection that authenticated as one of
// the event's `p` keys, so replies to this client reach only this client. The
// client answers every AUTH challenge with the key it calls the service with.
//
// Neither @contextvm/sdk nor its `ApplesauceRelayPool` answers challenges, and
// the pool keeps its applesauce relays to itself. applesauce-relay can
// authenticate (`relay.authenticate(signer)`), and its REQs already wait for
// authentication and resubscribe after an `auth-required:` CLOSED. So this
// reaches into the pool, which is why @contextvm/sdk is pinned to an exact
// version: the relays it has now, and every relay it makes later (it makes new
// ones when it reconnects), answer each challenge they receive.
import { ApplesauceRelayPool, type NostrSigner } from '@contextvm/sdk';

/** The part of an applesauce relay used here. */
interface AuthRelay {
  challenge$: { subscribe(next: (challenge: string | null) => void): unknown };
  authenticate(signer: Pick<NostrSigner, 'signEvent'>): Promise<unknown>;
}

/** The private part of `ApplesauceRelayPool` used here (@contextvm/sdk 0.14). */
interface PoolInternals {
  relays: AuthRelay[];
  createRelay(url: string): AuthRelay;
}

/** Options of `ApplesauceRelayPool` (ping, reconnect, relay options). */
export type RelayPoolOptions = NonNullable<ConstructorParameters<typeof ApplesauceRelayPool>[1]>;

/**
 * Answer every challenge `relay` sends with a kind 22242 event signed by
 * `signer`. A new challenge (after a reconnect, or a relay asking again) is
 * answered again. Nothing waits for the answer: requests go out as before, and
 * a signer that refuses or a relay that rejects the event is ignored (the
 * relay then withholds what needs authentication).
 */
function answerChallenges<R extends AuthRelay>(relay: R, signer: NostrSigner): R {
  relay.challenge$.subscribe((challenge) => {
    if (challenge === null) return;
    // The executor also catches a signer that throws instead of rejecting.
    new Promise((resolve) => resolve(relay.authenticate(signer))).catch(() => undefined);
  });
  return relay;
}

/**
 * An `ApplesauceRelayPool` on `relays` that authenticates (NIP-42) to each
 * relay as `signer`. Pass the session's own signer, never another key: its
 * public key is the one replies are addressed to. Relays that never send a
 * challenge behave exactly as with a plain pool.
 */
export function authRelayPool(relays: string[], signer: NostrSigner, options?: RelayPoolOptions): ApplesauceRelayPool {
  const pool = new ApplesauceRelayPool(relays, options);
  const internals = pool as unknown as PoolInternals;
  for (const relay of internals.relays) answerChallenges(relay, signer);
  const create = internals.createRelay.bind(pool);
  internals.createRelay = (url) => answerChallenges(create(url), signer);
  return pool;
}
