// Settings › Abuse protection: address recycling, its turn-on dialog, and a service without it.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import Settings from './Settings.svelte';
import type { PayApi } from '../lib/api';
import { recyclingView, settingsView, shieldView } from '../test-helpers';

// jsdom has <dialog> but not its modal methods.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

type Fn = ReturnType<typeof vi.fn>;

function setup(over: Record<string, Fn> = {}) {
  const api = {
    getSettings: vi.fn().mockResolvedValue(settingsView()),
    updateSettings: vi.fn().mockResolvedValue(settingsView()),
    resetSettings: vi.fn().mockResolvedValue(settingsView()),
    getShield: vi.fn().mockResolvedValue(shieldView()),
    updateShield: vi.fn().mockResolvedValue(shieldView()),
    updateAddressPool: vi.fn().mockResolvedValue(shieldView()),
    getAddressRecycling: vi.fn().mockResolvedValue(recyclingView({ counts: { handed_out: 2604, queued: 318 } })),
    updateAddressRecycling: vi.fn().mockResolvedValue(recyclingView()),
    ...over,
  };
  render(Settings, { props: { api: api as unknown as PayApi, dashboardRelays: ['ws://127.0.0.1:7777'], onChanged: vi.fn(), confirm: vi.fn().mockReturnValue(true), section: 'general' } });
  return api;
}

const card = () => screen.getByRole('region', { name: 'Address recycling' });
const spam = () => screen.getByLabelText('Recycle spam addresses (recommended)') as HTMLInputElement;

describe('Settings › Address recycling', () => {
  it('shows the card after the shield, with spam on, unpaid off and the counts', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Address recycling' });
    const group = screen.getByRole('region', { name: 'Abuse protection' });
    expect([...group.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Spam shield', 'Checks offered', 'Address recycling', 'Limits (the backstop)', 'Address reuse']);
    expect(spam().checked).toBe(true);
    expect(within(card()).getByText('So far: 2604 handed out again · 318 waiting')).toBeTruthy();
    // The late grace (a day here) plus the week of quarantine.
    expect(within(card()).getByText('Off. Any invoice nobody paid would give its address back 8 days after it expired: for shops where many customers walk away.')).toBeTruthy();
    expect(within(card()).getByRole('button', { name: 'Turn on…' })).toBeTruthy();
  });

  it('turns spam recycling off and on right away', async () => {
    const api = setup({ updateAddressRecycling: vi.fn().mockResolvedValue(recyclingView({ settings: { spam: false } })) });
    await screen.findByRole('heading', { name: 'Address recycling' });
    await fireEvent.click(spam());
    expect(api.updateAddressRecycling).toHaveBeenCalledWith({ spam: false });
    await screen.findByText('Spam addresses are no longer recycled.');
    expect(spam().checked).toBe(false);
    api.updateAddressRecycling.mockResolvedValue(recyclingView());
    await fireEvent.click(spam());
    expect(api.updateAddressRecycling).toHaveBeenLastCalledWith({ spam: true });
    await screen.findByText('Spam addresses are recycled again.');
  });

  it('shows a refused change on the page', async () => {
    setup({ updateAddressRecycling: vi.fn().mockRejectedValue(new Error('unauthorized')) });
    await screen.findByRole('heading', { name: 'Address recycling' });
    await fireEvent.click(spam());
    await screen.findByText('unauthorized');
  });

  it('turns every unpaid address on through the dialog, with the acknowledgement', async () => {
    const api = setup({ updateAddressRecycling: vi.fn().mockResolvedValue(recyclingView({ settings: { unpaid: true } })) });
    await screen.findByRole('heading', { name: 'Address recycling' });
    await fireEvent.click(screen.getByRole('button', { name: 'Turn on…' }));
    const dialog = screen.getByRole('dialog', { name: 'Give every unpaid address to a later invoice?' });
    expect(dialog.textContent).toContain('hands its address to a new invoice 8 days after it expired');
    expect(within(dialog).getByText('A very late payment can count for the wrong order.')).toBeTruthy();
    expect(within(dialog).getByText('The first customer has seen the address.')).toBeTruthy();
    const go = within(dialog).getByRole('button', { name: 'Recycle unpaid addresses' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(within(dialog).getByText('Tick the box to continue.')).toBeTruthy();
    await fireEvent.click(within(dialog).getByLabelText('I understand that a payment more than 8 days late can count for a later order.'));
    expect(go.disabled).toBe(false);
    expect(within(dialog).getByText('Recorded in the audit log. Turning it off stops new recycling at once.')).toBeTruthy();
    await fireEvent.click(go);
    expect(api.updateAddressRecycling).toHaveBeenCalledWith({ unpaid: true, acknowledge: 'late-payments-may-count-for-later-orders' });
    await screen.findByText('Every unpaid address is recycled now.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(card()).getByText('On: any invoice nobody paid gives its address back 8 days after it expired.')).toBeTruthy();
  });

  it('keeps a refusal inside the dialog', async () => {
    setup({ updateAddressRecycling: vi.fn().mockRejectedValue(new Error('acknowledge missing')) });
    await screen.findByRole('heading', { name: 'Address recycling' });
    await fireEvent.click(screen.getByRole('button', { name: 'Turn on…' }));
    const dialog = screen.getByRole('dialog');
    await fireEvent.click(within(dialog).getByRole('checkbox'));
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Recycle unpaid addresses' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('acknowledge missing');
  });

  it('closes the dialog with Keep it off, or Escape', async () => {
    const api = setup();
    await screen.findByRole('heading', { name: 'Address recycling' });
    await fireEvent.click(screen.getByRole('button', { name: 'Turn on…' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Keep it off' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Turn on…' }));
    await fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.updateAddressRecycling).not.toHaveBeenCalled();
  });

  it('turns every unpaid address off without a dialog', async () => {
    const api = setup({ getAddressRecycling: vi.fn().mockResolvedValue(recyclingView({ settings: { unpaid: true, quarantine_secs: 86_400 } })) });
    await screen.findByRole('heading', { name: 'Address recycling' });
    // A day of grace plus a day of quarantine.
    expect(within(card()).getByText('On: any invoice nobody paid gives its address back 2 days after it expired.')).toBeTruthy();
    await fireEvent.click(within(card()).getByRole('button', { name: 'Turn off' }));
    expect(api.updateAddressRecycling).toHaveBeenCalledWith({ unpaid: false });
    await screen.findByText('Unpaid addresses are no longer recycled.');
  });

  it('is left out on a service without it', async () => {
    const api = setup({ getAddressRecycling: vi.fn().mockRejectedValue(new Error('Unknown tool: get_address_recycling')) });
    await screen.findByRole('heading', { name: 'Spam shield' });
    await waitFor(() => expect(api.getAddressRecycling).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Address recycling' })).toBeNull();
  });
});
