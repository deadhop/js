# @deadhop/solid

> **Beta.** deadhop and this package are beta software, and there could be bugs. They have only been tested with
> small amounts: start small, with sums you can afford to lose. Known problems are in the
> [open issues](https://github.com/deadhop/js/issues); please report anything else you find.

`PayButton`, `InvoiceForm`, `Invoice` and the headless `useCheckout` for Solid 1.8 and
later 1.x (SolidStart too), for taking on-chain bitcoin payments through a
[deadhop](https://github.com/deadhop/server#readme) service.

```sh
npm install @deadhop/client @deadhop/solid
npx jsr add @deadhop/client @deadhop/solid
```

```tsx
import { createDeadhop, PayButton } from '@deadhop/solid';
import '@deadhop/solid/styles.css';

const deadhop = createDeadhop({ serverPubkey: 'npub1…', relays: ['wss://relay.example.com'] });

<PayButton client={deadhop} amount={5000} memo="Thanks!" onPaid={(inv) => console.log(inv.id)} />;
```

Apps that compile Solid themselves (for server rendering) get the uncompiled JSX through
the `solid` export condition; everyone else gets a compiled build.

| Component | Does |
| --- | --- |
| `PayButton` | Creates an invoice for a fixed `amount` when clicked, then shows it until paid |
| `InvoiceForm` | Amount and note fields; creates the invoice and shows it |
| `Invoice` | Shows an existing invoice by `id` (for example one your backend created) |

The events are `onCreated`, `onDetected` (the payment has been seen and awaits
confirmation), `onPaid` (confirmed) and `onError`. **`onPaid` runs in the payer's browser.
Fulfil orders only after your backend has checked the invoice with `getInvoice(id)`.**

The components need no inline styles or scripts (they run under a strict
Content-Security-Policy; allow `wss:` in `connect-src`), show the memo as plain text,
and render on the server without touching browser APIs. `styles.css` is optional. It
uses only `deadhop-` classes and CSS variables you can override.

For the client, the other frameworks and the service, see [deadhop](https://github.com/deadhop/server#readme).

See the [Solid](https://deadhop.run/docs/integrate-solid.html) guide, and
[Integrate payments into your app](https://deadhop.run/docs/integrate.html) for what every integration shares.

## Spam checks

While a service sees invoice spam, its [spam shield](https://deadhop.run/docs/configuration.html#spam-shield)
may ask a payer for one quick check before it makes the invoice. The components show it in
place of the invoice, driven by the checkout's `challenge` and `working` phases. The check
is a small picture puzzle (type the characters, turn a picture upright, pick the two odd
tiles, or count), with a new picture on request, or "let this device do the work" for those
who cannot see it. A passed check shows the invoice straight away; a wrong answer brings a new picture.
Operators are never checked.

The pictures are painted onto a `<canvas>` in the colours of `--deadhop-check-0` to
`--deadhop-check-3` (background, noise, secondary ink, ink; `styles.css` sets light and
dark defaults), and the texts are the `check*` entries of `labels`. The device work runs
in Web Workers. Under a Content-Security-Policy, allow `worker-src blob:`; otherwise the work
runs on the main thread. For a view of your own, see *Spam checks* in
[`@deadhop/client`](https://github.com/deadhop/js/tree/main/packages/client#spam-checks).

## License

MIT
