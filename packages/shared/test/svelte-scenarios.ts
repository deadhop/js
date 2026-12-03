// The same scenarios for the Svelte 5 and the Svelte 4 components.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { LABELS } from '@deadhop/client';
import {
  ADDRESS,
  CHALLENGE_NONCE,
  CHALLENGE_TOKEN,
  ID,
  capacityError,
  challenge,
  confirmed,
  detected,
  fakeCanvas,
  fakeClient,
  invoice,
  notFound,
  puzzle,
  unauthorized,
} from './fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = any;

export interface Kit {
  Invoice: AnyComponent;
  InvoiceForm: AnyComponent;
  PayButton: AnyComponent;
  InvoiceCard: AnyComponent;
}

export function scenarios(name: string, kit: Kit): void {
  const { Invoice, InvoiceCard, InvoiceForm, PayButton } = kit;
  afterEach(cleanup);

  describe(`PayButton (${name})`, () => {
    it('creates an invoice on click and follows it until paid', async () => {
      const client = fakeClient([invoice(), detected(), confirmed()]);
      const release = client.holdCreate();
      const events = { onCreated: vi.fn(), onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
      const copy = vi.fn(async () => undefined);
      const { container } = render(PayButton, { props: { client, amount: 5000, memo: 'Order 42', expirySecs: 600, pollMs: 10, copy, class: 'shop', ...events } });
      expect(container.firstElementChild?.className).toBe('deadhop shop');
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      expect(await screen.findByText('Preparing invoice…')).toBeTruthy();
      release();
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 5000, memo: 'Order 42', expiry_secs: 600 });
      expect(screen.getByText('0.00005000 BTC')).toBeTruthy();
      expect(screen.getByText('5,000 sats')).toBeTruthy();
      expect(screen.getByText('Note from the invoice creator:')).toBeTruthy();
      expect(screen.getByText('Order 42')).toBeTruthy();
      expect(screen.getByRole('img', { name: 'Payment QR code' })).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Open in wallet' }).getAttribute('href')).toBe(`bitcoin:${ADDRESS}?amount=0.00005000`);
      expect(screen.getByText(ADDRESS)).toBeTruthy();
      expect(screen.getByText(/^Expires in/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Pay/ })).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
      expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
      expect(copy).toHaveBeenCalledWith(ADDRESS);

      expect(await screen.findByText('Payment seen, confirming')).toBeTruthy();
      expect(await screen.findByText('Paid')).toBeTruthy();
      expect(screen.queryByRole('img')).toBeNull();
      expect(screen.getByText(/^Received 5,000 sats/)).toBeTruthy();
      expect(events.onCreated).toHaveBeenCalledTimes(1);
      expect(events.onDetected).toHaveBeenCalledTimes(1);
      expect(events.onPaid).toHaveBeenCalledWith(expect.objectContaining({ id: ID, status: 'confirmed' }));
      expect(events.onError).not.toHaveBeenCalled();
    });

    it('shows a refusal and lets the payer try again', async () => {
      const client = fakeClient();
      client.createInvoice.mockImplementationOnce(async () => {
        throw unauthorized();
      });
      const onError = vi.fn();
      render(PayButton, { props: { client, amount: 21, onError, label: 'Buy', labels: { copy: 'Copy' } } });
      await fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
      expect((await screen.findByRole('alert')).textContent).toBe('This key is not allowed to do that.');
      expect(onError).toHaveBeenCalledTimes(1);
      await fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
      expect(await screen.findByRole('button', { name: 'Copy' })).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 21 });
    });

    it('uses the clipboard by default and works without callbacks', async () => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      render(PayButton, { props: { client: fakeClient([invoice(), confirmed()]), amount: 5000, pollMs: 10 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Copy address' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(ADDRESS));
      expect(await screen.findByText('Paid')).toBeTruthy();
    });

    it('reports failures without an error callback', async () => {
      render(PayButton, { props: { client: fakeClient([invoice()], unauthorized()), amount: 5000 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      expect(await screen.findByRole('alert')).toBeTruthy();
    });
  });

  describe(`InvoiceForm (${name})`, () => {
    it('checks the amount, creates the invoice and starts over', async () => {
      const client = fakeClient();
      const onCreated = vi.fn();
      render(InvoiceForm, { props: { client, onCreated, expirySecs: 900, class: 'x' } });
      await fireEvent.input(screen.getByLabelText('Amount (sats)'), { target: { value: 'lots' } });
      await fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
      expect((await screen.findByRole('alert')).textContent).toBe('Enter a whole number of sats.');
      expect(client.createInvoice).not.toHaveBeenCalled();

      await fireEvent.input(screen.getByLabelText('Amount (sats)'), { target: { value: '5,000' } });
      await fireEvent.input(screen.getByLabelText('Note (optional)'), { target: { value: '  Order 42 ' } });
      await fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 5000, memo: 'Order 42', expiry_secs: 900 });
      expect(onCreated).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: 'New invoice' }));
      expect(screen.getByLabelText('Amount (sats)')).toBeTruthy();
      expect(screen.queryByText('Awaiting payment')).toBeNull();
    });

    it('can start filled in, without a note field, and reports failures', async () => {
      const client = fakeClient([invoice()], unauthorized());
      render(InvoiceForm, { props: { client, defaultAmount: 2100, defaultMemo: 'tip', showMemo: false, labels: { create: 'Go' } } });
      expect((screen.getByLabelText('Amount (sats)') as HTMLInputElement).value).toBe('2100');
      expect(screen.queryByLabelText('Note (optional)')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Go' }));
      expect((await screen.findByRole('alert')).textContent).toBe('This key is not allowed to do that.');
      expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 2100, memo: 'tip' });
      expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy();
    });

    it('reports each step until paid', async () => {
      const events = { onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
      render(InvoiceForm, { props: { client: fakeClient([detected(), confirmed()]), defaultAmount: 5000, pollMs: 10, ...events } });
      await fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
      expect(await screen.findByText('Paid')).toBeTruthy();
      expect(events.onDetected).toHaveBeenCalledTimes(1);
      expect(events.onPaid).toHaveBeenCalledTimes(1);
      cleanup();
      render(InvoiceForm, { props: { client: fakeClient([invoice()], unauthorized()), defaultAmount: 5000, onError: events.onError } });
      await fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
      await waitFor(() => expect(events.onError).toHaveBeenCalledTimes(1));
    });

    it('leaves out an empty note', async () => {
      const client = fakeClient();
      render(InvoiceForm, { props: { client, defaultAmount: 1000 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
      await screen.findByText('Awaiting payment');
      expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 1000 });
    });
  });

  describe(`Invoice (${name})`, () => {
    it('follows an invoice by id, switches ids and stops when unmounted', async () => {
      const client = fakeClient([invoice({ memo: '' })]);
      const { rerender, unmount, container } = render(Invoice, { props: { client, id: ID, pollMs: 10 } });
      expect(screen.getByText('Loading invoice…')).toBeTruthy();
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(screen.queryByText('Note from the invoice creator:')).toBeNull();
      expect(container.firstElementChild?.className).toBe('deadhop');
      const other = 'f'.repeat(32);
      await rerender({ client, id: other, pollMs: 10 });
      await waitFor(() => expect(client.getInvoice).toHaveBeenCalledWith(other));
      unmount();
      const calls = client.getInvoice.mock.calls.length;
      await new Promise((r) => setTimeout(r, 40));
      expect(client.getInvoice.mock.calls.length).toBe(calls);
    });

    it('shows why an invoice cannot be shown, and expired invoices without payment details', async () => {
      render(Invoice, { props: { client: fakeClient([notFound()]), id: ID, class: 'y' } });
      expect((await screen.findByRole('alert')).textContent).toBe('Invoice not found.');
      cleanup();
      render(Invoice, { props: { client: fakeClient([invoice({ status: 'expired' })]), id: ID } });
      expect(await screen.findByText('Expired')).toBeTruthy();
      expect(screen.queryByRole('img')).toBeNull();
    });

    it('reports each step of an invoice created elsewhere', async () => {
      const events = { onCreated: vi.fn(), onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
      render(Invoice, { props: { client: fakeClient([detected(), confirmed()]), id: ID, pollMs: 10, ...events } });
      expect(await screen.findByText('Payment seen, confirming')).toBeTruthy();
      expect(screen.getByRole('img')).toBeTruthy();
      expect(screen.queryByText(/^Expires in/)).toBeNull();
      expect(await screen.findByText('Paid')).toBeTruthy();
      expect(events.onCreated).toHaveBeenCalledTimes(1);
      expect(events.onDetected).toHaveBeenCalledTimes(1);
      expect(events.onPaid).toHaveBeenCalledTimes(1);
      cleanup();
      const onError = vi.fn();
      render(Invoice, { props: { client: fakeClient([notFound()]), id: ID, onError } });
      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    });

    it('keeps showing the invoice when a poll fails', async () => {
      render(Invoice, { props: { client: fakeClient([invoice(), new Error('socket'), invoice()]), id: ID, pollMs: 10 } });
      expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the service.');
      expect(screen.getByText('Awaiting payment')).toBeTruthy();
    });
  });

  describe(`InvoiceCard (${name})`, () => {
    it('renders nothing before anything happens', () => {
      const { container } = render(InvoiceCard, { props: { state: { phase: 'idle', invoice: null, error: null, now: 0 }, labels: LABELS } });
      expect(container.innerHTML.replace(/<!--.*?-->/g, '')).toBe('');
    });
  });

  describe(`spam checks (${name})`, () => {
    let canvas: ReturnType<typeof fakeCanvas>;
    beforeEach(() => {
      canvas = fakeCanvas();
    });

    it('asks for the characters, then shows the invoice', async () => {
      const client = fakeClient([invoice()], [capacityError(), invoice()]);
      const onError = vi.fn();
      render(PayButton, { props: { client, amount: 5000, onError } });
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      expect(await screen.findByText('One quick check')).toBeTruthy();
      expect(screen.getByText(/fake orders/)).toBeTruthy();
      expect(screen.getByRole('img', { name: 'Picture to check' }).tagName).toBe('CANVAS');
      await waitFor(() => expect(canvas.putImageData).toHaveBeenCalled());
      expect(screen.queryByRole('button', { name: /^Pay/ })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      const check = screen.getByRole('button', { name: 'Check' }) as HTMLButtonElement;
      expect(check.disabled).toBe(true);
      const field = screen.getByLabelText('Type the five characters') as HTMLInputElement;
      expect(field.maxLength).toBe(5);
      await fireEvent.input(field, { target: { value: 'ab cde' } });
      expect(check.disabled).toBe(false);
      await fireEvent.click(check);
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE, answer: 'ABCDE' } });
      expect(onError).not.toHaveBeenCalled();
    });

    it('says when an answer was wrong, offers a new picture and the work route', async () => {
      const client = fakeClient([invoice()], [capacityError(), capacityError(challenge({ retry: true, puzzle: puzzle('count') })), capacityError(), invoice()]);
      render(InvoiceForm, { props: { client, defaultAmount: 5000 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
      await fireEvent.input(await screen.findByLabelText('Type the five characters'), { target: { value: 'WRONG' } });
      await fireEvent.click(screen.getByRole('button', { name: 'Check' }));
      expect((await screen.findByRole('alert')).textContent).toBe("That wasn't right. Here's a new one.");
      // A new check starts empty.
      const count = screen.getByLabelText('How many filled circles?') as HTMLInputElement;
      expect(count.value).toBe('');
      expect(count.inputMode).toBe('numeric');
      await fireEvent.input(count, { target: { value: 'seven' } });
      expect((screen.getByRole('button', { name: 'Check' }) as HTMLButtonElement).disabled).toBe(true);
      await fireEvent.click(screen.getByRole('button', { name: 'New picture' }));
      expect(await screen.findByLabelText('Type the five characters')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000 });
      expect(screen.getByText('Your device computes for a short while. Nothing is sent but the result.')).toBeTruthy();
      await fireEvent.click(screen.getByRole('button', { name: "Can't see it? Let this device do the work" }));
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE } });
    });

    it('turns the picture upright', async () => {
      const client = fakeClient([invoice()], [capacityError(challenge({ puzzle: puzzle('upright') })), invoice()]);
      render(PayButton, { props: { client, amount: 5000 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      expect(await screen.findByText('Turn it until it is upright')).toBeTruthy();
      const picture = screen.getByRole('img', { name: 'Picture to check' });
      expect(picture.style.transform).toBe('rotate(0deg)');
      await fireEvent.click(screen.getByRole('button', { name: 'Turn left' }));
      expect(picture.style.transform).toBe('rotate(345deg)');
      await fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
      expect(picture.style.transform).toBe('rotate(15deg)');
      await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE, answer: '1' } });
    });

    it('picks the two odd tiles', async () => {
      const client = fakeClient([invoice()], [capacityError(challenge({ puzzle: puzzle('odd'), work_bits: undefined })), invoice()]);
      render(Invoice, { props: { client, id: ID } });
      await screen.findByText('Awaiting payment');
      cleanup();
      render(PayButton, { props: { client, amount: 5000 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      expect(await screen.findByRole('group', { name: 'Pick the two that are different' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /do the work/ })).toBeNull();
      const tiles = screen.getAllByRole('button', { name: /^Tile / });
      expect(tiles).toHaveLength(12);
      expect(tiles.map((t) => t.getAttribute('aria-label'))).toContain('Tile 12');
      await waitFor(() => expect(canvas.putImageData).toHaveBeenCalledTimes(12));
      const pressed = (n: number) => screen.getByRole('button', { name: `Tile ${n}` }).getAttribute('aria-pressed');
      await fireEvent.click(screen.getByRole('button', { name: 'Tile 11' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Tile 1' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Tile 1' }));
      expect(pressed(1)).toBe('false');
      expect((screen.getByRole('button', { name: 'Check' }) as HTMLButtonElement).disabled).toBe(true);
      await fireEvent.click(screen.getByRole('button', { name: 'Tile 3' }));
      expect(pressed(11)).toBe('true');
      expect(pressed(3)).toBe('true');
      await fireEvent.click(screen.getByRole('button', { name: 'Check' }));
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE, answer: '2,10' } });
    });

    it('goes straight to work when there is no puzzle', async () => {
      const client = fakeClient([invoice()], [capacityError(challenge({ puzzle: undefined })), invoice()]);
      render(PayButton, { props: { client, amount: 5000 } });
      await fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
      expect(await screen.findByText('Awaiting payment')).toBeTruthy();
      expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE } });
    });

    it('shows the work in progress, and the way back to the puzzle', async () => {
      const actions = { answer: vi.fn(), work: vi.fn(), another: vi.fn(), cancel: vi.fn() };
      const state = { phase: 'working' as const, invoice: null, error: null, now: 0, challenge: challenge(), route: 'work' as const, workProgress: 0.42 };
      const { rerender } = render(InvoiceCard, { props: { state, labels: LABELS, checkout: actions } });
      const bar = screen.getByRole('progressbar', { name: 'Your device is working' });
      expect(bar.getAttribute('aria-valuenow')).toBe('42');
      expect(bar.getAttribute('aria-valuetext')).toBe('42% done');
      expect((bar.firstElementChild as HTMLElement).style.width).toBe('42%');
      expect(screen.getByRole('status').textContent).toBe('Your device is working');
      await fireEvent.click(screen.getByRole('button', { name: 'Solve a puzzle instead' }));
      expect(actions.cancel).toHaveBeenCalledTimes(1);
      await rerender({ state: { ...state, route: 'puzzle' }, labels: LABELS, checkout: actions });
      expect(screen.queryByRole('button', { name: 'Solve a puzzle instead' })).toBeNull();
    });

    it('does nothing without a checkout, and sends no empty answer', async () => {
      const state = { phase: 'challenge' as const, invoice: null, error: null, now: 0, challenge: challenge() };
      const { container } = render(InvoiceCard, { props: { state, labels: LABELS } });
      await fireEvent.click(screen.getByRole('button', { name: 'New picture' }));
      await fireEvent.click(screen.getByRole('button', { name: "Can't see it? Let this device do the work" }));
      await fireEvent.submit(container.querySelector('form')!);
      cleanup();
      const actions = { answer: vi.fn(), work: vi.fn(), another: vi.fn(), cancel: vi.fn() };
      const { container: again } = render(InvoiceCard, { props: { state, labels: LABELS, checkout: actions } });
      await fireEvent.submit(again.querySelector('form')!);
      expect(actions.answer).not.toHaveBeenCalled();
      await fireEvent.input(screen.getByLabelText('Type the five characters'), { target: { value: 'abcde' } });
      await fireEvent.submit(again.querySelector('form')!);
      expect(actions.answer).toHaveBeenCalledWith('abcde');
    });
  });
}
