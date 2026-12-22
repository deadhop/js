# @deadhop/client

> **Beta.** deadhop and this package are beta software, and there could be bugs. They have only been tested with
> small amounts: start small, with sums you can afford to lose. Known problems are in the
> [open issues](https://github.com/deadhop/js/issues); please report anything else you find.

Framework-agnostic client for a [deadhop](https://github.com/deadhop/server#readme) payment service. It creates
on-chain bitcoin invoices over ContextVM (MCP over Nostr), follows them until they are
paid, and renders them. It works in browsers, Node 20+, Deno and Bun.

```sh
npm install @deadhop/client        # npm
npx jsr add @deadhop/client        # JSR
```

## Use

```ts
import { createDeadhop, createCheckout } from '@deadhop/client';

// The service's public key and a relay it listens on (self-hosted or remote).
const deadhop = createDeadhop({ serverPubkey: 'npub1…', relays: ['wss://relay.example.com'] });

const checkout = createCheckout(deadhop, {
  onDetected: (invoice) => console.log('seen, confirming', invoice.id),
  onPaid: (invoice) => console.log('confirmed', invoice.id), // verify on your backend before fulfilling
});
checkout.subscribe((state) => console.log(state.phase, state.invoice?.address));
await checkout.create({ amount_sat: 5000, memo: 'Order 42' });
```

On a backend, sign with an operator key to create invoices without proof of work, and
check payments before fulfilling orders:

```ts
import { createDeadhop, secretKeySigner } from '@deadhop/client';

const deadhop = createDeadhop({ serverPubkey, relays, signer: secretKeySigner(process.env.DEADHOP_BACKEND_NSEC!) });
const invoice = await deadhop.createInvoice({ amount_sat: 21000, memo: 'Order 42' });
// …later, before shipping:
const paid = (await deadhop.getInvoice(invoice.id)).status === 'confirmed';
```

## Proof of work

When the service asks for proof of work, the client mines it before sending each new
invoice request. The built-in miner uses Web Workers, one less than the device's cores and
at most 8, and needs nothing installed, from npm or from JSR. At 21 bits it takes about half
a second on a recent laptop. A phone takes longer.

A page with a Content-Security-Policy must allow the workers with `worker-src blob:`. Without
it, or where there are no Web Workers (Node, for one), the miner runs on the main thread.
That is several times slower, and can run out of time on a phone.

Mining stops after 25 seconds. The call then fails with `ApiError` code `pow_timeout`: this
device was too slow this time, and trying again may work. Code `pow_failed` means the miner
itself failed, or the service asks for more than 28 bits. The `mining` option sets the number
of `workers`, the time limit (`maxMs`) and a progress callback (`onProgress`).

The `miner` option takes another miner. `notemineMiner()` uses
[notemine](https://github.com/sandwichfarm/notemine), which mines in WebAssembly:

```sh
npm install @notemine/wrapper @notemine/core rxjs
```

```ts
import { notemineMiner } from '@deadhop/client/notemine';

const deadhop = createDeadhop({ serverPubkey, relays, miner: notemineMiner() });
```

Its code (about 500 KB) loads only when the first invoice needs work. It also needs
`script-src 'wasm-unsafe-eval'` in the page's policy, and where it cannot run the built-in
miner takes over. This adapter is npm only.

## Spam checks

While a service sees invoice spam, it may ask a key without a pass for a quick check before
it creates an invoice. The call then fails with `ApiError` code `capacity` (the message is
the usual "busy" one) and `error.challenge` holds the check. Anything malformed is ignored,
leaving a plain `capacity`. The checkout handles it for you:

- In phase `challenge`, `state.challenge.puzzle` asks for typed characters, turning a picture
  upright, picking the two odd tiles, or a count. `checkout.answer(value)` sends the answer;
  `checkout.another()` gets a new picture; `checkout.work()` lets the device do the work
  instead. A wrong answer brings a new check with `state.retry` set.
- In phase `working`, the device computes SHA-256 work on the check's token (in Web Workers,
  else on the main thread in slices), with `state.workProgress` from 0 to 1.
  `checkout.cancel()` goes back to the puzzle. A check without a puzzle goes straight here.

A passed check gives the key a pass for a few more invoices, so a retry after a form error
is not checked again. The components in `@deadhop/react`, `@deadhop/solid` and
`@deadhop/svelte` show all of this; `challengeView(state, labels)`, `paintBitmap()` and the
`check*` entries of `LABELS` are there for your own view. Pictures are painted pixel by
pixel onto a `<canvas>` (colours from `--deadhop-check-0` to `-3`), never as markup or
URLs. A page with a Content-Security-Policy needs `worker-src blob:` for the workers;
without it the work falls back to the main thread.

## API

| Export | What it is |
| --- | --- |
| `createDeadhop(options)` | One lazily connected client per service: `info()`, `createInvoice()`, `getInvoice()`, `close()` |
| `createCheckout(client, options)` | Headless checkout: `create()`, `watch(id)`, `reset()`, `destroy()`, `subscribe()`, `getState()` |
| `invoiceView(invoice, now)` | Everything to render an invoice: labels, amounts, QR path, countdown |
| `guestSigner()`, `secretKeySigner(nsec)`, `nip07Signer(window.nostr)` | Who signs requests |
| `PayApi`, `connect()` | Lower level: one connection and the validated tool calls |
| `ApiError` | Every failure, with a stable `code` (and `challenge` on a `capacity` that comes with a spam check) |
| `solveWork(token, bits, options)`, `normaliseAnswer()`, `decodeBitmap()`, `paintBitmap()`, `challengeView()` | Spam checks without the checkout |
| `onActivity` option | Told about each step of each call (the signer signing or decrypting, the relays accepting a request, a reply arriving), for a status display. `observedSigner` and `observedRelays` do the same for your own signer and relays |
| `qrShape`, `formatBtc`, `formatSats`, `statusLabel`, `parseSats`, `LABELS` | Presentation helpers |
| `@deadhop/client/schemas` | The strict zod schemas behind the validation |
| `@deadhop/client/notemine` | `notemineMiner()`: proof of work with notemine (npm only, optional peer dependency) |
| `mine`, `checkWork`, `Miner` | The built-in miner (in Web Workers), the check every miner's result passes, and the type to write your own |

Every response from the service is validated against a strict schema: unexpected fields,
a payment URI that doesn't match the address and amount, or an answer about another
invoice are rejected, never shown.

A relay that asks for NIP-42 authentication (as deadhop-relay will, to deliver replies
only to the key they are addressed to) gets an AUTH event signed by the key that makes the
requests, and no other. Relays that never ask are used exactly as before.

Components are in [`@deadhop/react`](https://www.npmjs.com/package/@deadhop/react),
[`@deadhop/solid`](https://www.npmjs.com/package/@deadhop/solid) and
[`@deadhop/svelte`](https://www.npmjs.com/package/@deadhop/svelte). The full guide is
[Integrate payments into your app](https://deadhop.run/docs/integrate.html), with guides for
[plain JavaScript](https://deadhop.run/docs/integrate-javascript.html) and your
[backend](https://deadhop.run/docs/integrate-backend.html).

## License

MIT
