import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { Invoice, InvoiceCard, InvoiceForm, PayButton } from '../src/index.ts';
import { LABELS, type CheckoutState } from '@deadhop/client';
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
} from '../../shared/test/fixtures.ts';

afterEach(cleanup);

describe('PayButton (Solid)', () => {
  it('creates an invoice on click and follows it until paid', async () => {
    const client = fakeClient([invoice(), detected(), confirmed()]);
    const release = client.holdCreate();
    const events = { onCreated: vi.fn(), onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
    const copy = vi.fn(async () => undefined);
    const { container } = render(() => <PayButton client={client} amount={5000} memo="Order 42" expirySecs={600} pollMs={10} copy={copy} class="shop" {...events} />);
    expect(container.firstElementChild?.className).toBe('deadhop shop');
    fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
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

    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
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
    render(() => (
      <PayButton client={client} amount={21} onError={onError} labels={{ copy: 'Copy' }}>
        Buy
      </PayButton>
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This key is not allowed to do that.');
    expect(onError).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Buy' }));
    expect(await screen.findByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 21 });
  });

  it('uses the clipboard by default', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(() => <PayButton client={fakeClient()} amount={5000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy address' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(ADDRESS));
  });
});

describe('InvoiceForm (Solid)', () => {
  it('checks the amount, creates the invoice and starts over', async () => {
    const client = fakeClient();
    const onCreated = vi.fn();
    render(() => <InvoiceForm client={client} onCreated={onCreated} expirySecs={900} class="x" />);
    fireEvent.input(screen.getByLabelText('Amount (sats)'), { target: { value: 'lots' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a whole number of sats.');
    expect(client.createInvoice).not.toHaveBeenCalled();

    fireEvent.input(screen.getByLabelText('Amount (sats)'), { target: { value: '5,000' } });
    fireEvent.input(screen.getByLabelText('Note (optional)'), { target: { value: '  Order 42 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 5000, memo: 'Order 42', expiry_secs: 900 });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New invoice' }));
    expect(screen.getByLabelText('Amount (sats)')).toBeTruthy();
    expect(screen.queryByText('Awaiting payment')).toBeNull();
  });

  it('can start filled in, without a note field, and reports failures', async () => {
    const client = fakeClient([invoice()], unauthorized());
    render(() => <InvoiceForm client={client} defaultAmount={2100} defaultMemo="tip" showMemo={false} labels={{ create: 'Go' }} />);
    expect((screen.getByLabelText('Amount (sats)') as HTMLInputElement).value).toBe('2100');
    expect(screen.queryByLabelText('Note (optional)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This key is not allowed to do that.');
    expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 2100, memo: 'tip' });
    expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy();
  });

  it('reports each step until paid', async () => {
    const events = { onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
    render(() => <InvoiceForm client={fakeClient([detected(), confirmed()])} defaultAmount={5000} pollMs={10} {...events} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    expect(await screen.findByText('Paid')).toBeTruthy();
    expect(events.onDetected).toHaveBeenCalledTimes(1);
    expect(events.onPaid).toHaveBeenCalledTimes(1);
    cleanup();
    render(() => <InvoiceForm client={fakeClient([invoice()], unauthorized())} defaultAmount={5000} onError={events.onError} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    await waitFor(() => expect(events.onError).toHaveBeenCalledTimes(1));
  });

  it('leaves out an empty note', async () => {
    const client = fakeClient();
    render(() => <InvoiceForm client={client} defaultAmount={1000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    await screen.findByText('Awaiting payment');
    expect(client.createInvoice).toHaveBeenCalledWith({ amount_sat: 1000 });
  });
});

describe('Invoice (Solid)', () => {
  it('follows an invoice by id, switches ids and stops when unmounted', async () => {
    const client = fakeClient([invoice({ memo: '' })]);
    const [id, setId] = createSignal(ID);
    const { unmount, container } = render(() => <Invoice client={client} id={id()} pollMs={10} />);
    expect(screen.getByText('Loading invoice…')).toBeTruthy();
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(screen.queryByText('Note from the invoice creator:')).toBeNull();
    expect(container.firstElementChild?.className).toBe('deadhop');
    const other = 'f'.repeat(32);
    setId(other);
    await waitFor(() => expect(client.getInvoice).toHaveBeenCalledWith(other));
    unmount();
    const calls = client.getInvoice.mock.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(client.getInvoice.mock.calls.length).toBe(calls);
  });

  it('shows why an invoice cannot be shown, and expired invoices without payment details', async () => {
    render(() => <Invoice client={fakeClient([notFound()])} id={ID} class="y" />);
    expect((await screen.findByRole('alert')).textContent).toBe('Invoice not found.');
    cleanup();
    render(() => <Invoice client={fakeClient([invoice({ status: 'expired' })])} id={ID} />);
    expect(await screen.findByText('Expired')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('reports each step of an invoice created elsewhere', async () => {
    const events = { onCreated: vi.fn(), onDetected: vi.fn(), onPaid: vi.fn(), onError: vi.fn() };
    render(() => <Invoice client={fakeClient([detected(), confirmed()])} id={ID} pollMs={10} {...events} />);
    expect(await screen.findByText('Payment seen, confirming')).toBeTruthy();
    expect(screen.getByRole('img')).toBeTruthy();
    expect(screen.queryByText(/^Expires in/)).toBeNull();
    expect(await screen.findByText('Paid')).toBeTruthy();
    expect(events.onCreated).toHaveBeenCalledTimes(1);
    expect(events.onDetected).toHaveBeenCalledTimes(1);
    expect(events.onPaid).toHaveBeenCalledTimes(1);
    cleanup();
    const onError = vi.fn();
    render(() => <Invoice client={fakeClient([notFound()])} id={ID} onError={onError} />);
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  });

  it('keeps showing the invoice when a poll fails', async () => {
    render(() => <Invoice client={fakeClient([invoice(), new Error('socket'), invoice()])} id={ID} pollMs={10} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the service.');
    expect(screen.getByText('Awaiting payment')).toBeTruthy();
  });
});

describe('copying (Solid)', () => {
  it('passes a custom copy function through Invoice and InvoiceForm', async () => {
    const copy = vi.fn(async () => undefined);
    render(() => <Invoice client={fakeClient()} id={ID} copy={copy} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy address' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(ADDRESS));
    cleanup();
    render(() => <InvoiceForm client={fakeClient()} defaultAmount={5000} copy={copy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy address' }));
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(2));
  });
});

describe('InvoiceCard (Solid)', () => {
  it('renders nothing before anything happens', () => {
    const { container } = render(() => <InvoiceCard state={{ phase: 'idle', invoice: null, error: null, now: 0 }} labels={LABELS} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('spam checks (Solid)', () => {
  let canvas: ReturnType<typeof fakeCanvas>;
  beforeEach(() => {
    canvas = fakeCanvas();
  });

  it('asks for the characters, then shows the invoice', async () => {
    const client = fakeClient([invoice()], [capacityError(), invoice()]);
    const onError = vi.fn();
    render(() => <PayButton client={client} amount={5000} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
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
    fireEvent.input(field, { target: { value: 'ab cde' } });
    expect(check.disabled).toBe(false);
    fireEvent.click(check);
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE, answer: 'ABCDE' } });
    expect(onError).not.toHaveBeenCalled();
  });

  it('says when an answer was wrong, offers a new picture and the work route', async () => {
    const client = fakeClient([invoice()], [capacityError(), capacityError(challenge({ retry: true, puzzle: puzzle('count') })), capacityError(), invoice()]);
    render(() => <InvoiceForm client={client} defaultAmount={5000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create invoice' }));
    fireEvent.input(await screen.findByLabelText('Type the five characters'), { target: { value: 'WRONG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect((await screen.findByRole('alert')).textContent).toBe("That wasn't right. Here's a new one.");
    // A new check starts empty.
    const count = screen.getByLabelText('How many filled circles?') as HTMLInputElement;
    expect(count.value).toBe('');
    expect(count.inputMode).toBe('numeric');
    fireEvent.input(count, { target: { value: 'seven' } });
    expect((screen.getByRole('button', { name: 'Check' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'New picture' }));
    expect(await screen.findByLabelText('Type the five characters')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000 });
    expect(screen.getByText('Your device computes for a short while. Nothing is sent but the result.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Can't see it? Let this device do the work" }));
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE } });
  });

  it('turns the picture upright', async () => {
    const client = fakeClient([invoice()], [capacityError(challenge({ puzzle: puzzle('upright') })), invoice()]);
    render(() => <PayButton client={client} amount={5000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
    expect(await screen.findByText('Turn it until it is upright')).toBeTruthy();
    const picture = screen.getByRole('img', { name: 'Picture to check' });
    expect(picture.style.transform).toBe('rotate(0deg)');
    fireEvent.click(screen.getByRole('button', { name: 'Turn left' }));
    expect(picture.style.transform).toBe('rotate(345deg)');
    fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
    expect(picture.style.transform).toBe('rotate(15deg)');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE, answer: '1' } });
  });

  it('picks the two odd tiles', async () => {
    const client = fakeClient([invoice()], [capacityError(challenge({ puzzle: puzzle('odd'), work_bits: undefined })), invoice()]);
    render(() => <Invoice client={client} id={ID} />);
    await screen.findByText('Awaiting payment');
    cleanup();
    render(() => <PayButton client={client} amount={5000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
    expect(await screen.findByRole('group', { name: 'Pick the two that are different' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /do the work/ })).toBeNull();
    const tiles = screen.getAllByRole('button', { name: /^Tile / });
    expect(tiles).toHaveLength(12);
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toContain('Tile 12');
    await waitFor(() => expect(canvas.putImageData).toHaveBeenCalledTimes(12));
    const pressed = (n: number) => screen.getByRole('button', { name: `Tile ${n}` }).getAttribute('aria-pressed');
    fireEvent.click(screen.getByRole('button', { name: 'Tile 11' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tile 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tile 1' }));
    expect(pressed(1)).toBe('false');
    expect((screen.getByRole('button', { name: 'Check' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Tile 3' }));
    expect(pressed(11)).toBe('true');
    expect(pressed(3)).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE, answer: '2,10' } });
  });

  it('goes straight to work when there is no puzzle', async () => {
    const client = fakeClient([invoice()], [capacityError(challenge({ puzzle: undefined })), invoice()]);
    render(() => <PayButton client={client} amount={5000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pay 5,000 sats' }));
    expect(await screen.findByText('Awaiting payment')).toBeTruthy();
    expect(client.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: CHALLENGE_NONCE } });
  });

  it('shows the work in progress, and the way back to the puzzle', () => {
    const actions = { answer: vi.fn(), work: vi.fn(), another: vi.fn(), cancel: vi.fn() };
    const working = { phase: 'working' as const, invoice: null, error: null, now: 0, challenge: challenge(), route: 'work' as const, workProgress: 0.42 };
    const [state, setState] = createSignal<CheckoutState>(working);
    render(() => <InvoiceCard state={state()} labels={LABELS} checkout={actions} />);
    const bar = screen.getByRole('progressbar', { name: 'Your device is working' });
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(bar.getAttribute('aria-valuetext')).toBe('42% done');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('42%');
    expect(screen.getByRole('status').textContent).toBe('Your device is working');
    fireEvent.click(screen.getByRole('button', { name: 'Solve a puzzle instead' }));
    expect(actions.cancel).toHaveBeenCalledTimes(1);
    setState({ ...working, route: 'puzzle' });
    expect(screen.queryByRole('button', { name: 'Solve a puzzle instead' })).toBeNull();
  });

  it('does nothing without a checkout, and sends no empty answer', () => {
    const state = { phase: 'challenge' as const, invoice: null, error: null, now: 0, challenge: challenge() };
    const { container } = render(() => <InvoiceCard state={state} labels={LABELS} />);
    fireEvent.click(screen.getByRole('button', { name: 'New picture' }));
    fireEvent.click(screen.getByRole('button', { name: "Can't see it? Let this device do the work" }));
    fireEvent.submit(container.querySelector('form')!);
    cleanup();
    const actions = { answer: vi.fn(), work: vi.fn(), another: vi.fn(), cancel: vi.fn() };
    const { container: again } = render(() => <InvoiceCard state={state} labels={LABELS} checkout={actions} />);
    fireEvent.submit(again.querySelector('form')!);
    expect(actions.answer).not.toHaveBeenCalled();
    fireEvent.input(screen.getByLabelText('Type the five characters'), { target: { value: 'abcde' } });
    fireEvent.submit(again.querySelector('form')!);
    expect(actions.answer).toHaveBeenCalledWith('abcde');
  });
});
