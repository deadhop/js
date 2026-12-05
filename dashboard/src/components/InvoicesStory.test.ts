// Invoices › drop detail: an address an earlier invoice had first (address recycling).
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import Invoices from './Invoices.svelte';
import type { PayApi } from '../lib/api';
import { addressStory, adminInvoice, info, invoice, stats, storyInvoice } from '../test-helpers';

const OLD = 'e'.repeat(32);
const NEW = 'a'.repeat(32);
// The same address, index 214: first an invoice that expired unpaid, then this one.
const first = adminInvoice({ id: OLD, index: 214, status: 'expired', amount_sat: 18_000, created_at: 1_700_000_000 });
const later = adminInvoice({ id: NEW, index: 214, status: 'detected', amount_sat: 25_000, received_sat: 18_000, created_at: 1_700_200_000 });
const recycled = addressStory([storyInvoice({ id: OLD }), storyInvoice({ id: NEW, amount_sat: 25_000, status: 'detected', received_sat: 18_000, recycled_from: OLD })]);

function setup(over: Partial<Record<keyof PayApi, ReturnType<typeof vi.fn>>>, list = [later, first]) {
  const api = {
    getStats: vi.fn().mockResolvedValue(stats()),
    listInvoices: vi.fn().mockResolvedValue({ invoices: list, next_before: null }),
    createInvoice: vi.fn().mockResolvedValue(invoice()),
    ...over,
  };
  render(Invoices, { props: { api: api as unknown as PayApi, info: info({ is_admin: true }), onCreated: vi.fn(), refreshMs: 60_000, copy: vi.fn() } });
  return api;
}

const note = () => screen.queryByRole('note');

describe('Invoices › a recycled address', () => {
  it('names the invoice that had the address first, and a payment matching its amount', async () => {
    const api = setup({ getAddressStory: vi.fn().mockResolvedValue(recycled) });
    const box = await screen.findByRole('note');
    expect(api.getAddressStory).toHaveBeenCalledWith(214);
    expect(box.textContent).toContain('This address was recycled.');
    expect(box.textContent).toContain('An earlier invoice had it first: made 2023-11-14 22:13 UTC, for 18,000 sats, and it expired unpaid.');
    expect(box.textContent).toContain("The 18,000 sats received here match that invoice's amount, so they may be a late payment for it rather than for this order.");
    expect(box.textContent).toContain('Before handing it out again, deadhop checked that the address had never received anything.');
    // The earlier invoice is in the list: it can be shown.
    await fireEvent.click(within(box).getByRole('button', { name: 'Show the earlier invoice' }));
    expect(screen.getAllByRole('row')[2].className).toBe('on');
  });

  it('leaves out the amount match when the amounts differ, and the link when the earlier invoice is not loaded', async () => {
    const other = addressStory([storyInvoice({ id: OLD, amount_sat: 9_000 }), storyInvoice({ id: NEW, received_sat: 18_000, recycled_from: OLD })]);
    setup({ getAddressStory: vi.fn().mockResolvedValue(other) }, [later]);
    const box = await screen.findByRole('note');
    expect(box.textContent).toContain('for 9,000 sats');
    expect(box.textContent).not.toContain('match');
    expect(within(box).queryByRole('button')).toBeNull();
  });

  it('shows nothing for an address given out once, or for the first invoice on it', async () => {
    const story = vi.fn().mockResolvedValue(addressStory([storyInvoice({ id: NEW })]));
    const api = setup({ getAddressStory: story });
    await waitFor(() => expect(api.getAddressStory).toHaveBeenCalled());
    await screen.findByRole('complementary');
    expect(note()).toBeNull();
    // The earlier invoice itself: it was recycled from nothing.
    story.mockResolvedValue(recycled);
    await fireEvent.click(within(screen.getAllByRole('row')[2]).getByRole('button'));
    await waitFor(() => expect(api.getAddressStory).toHaveBeenCalledTimes(2));
    expect(note()).toBeNull();
  });

  it('names nothing when the story does not know the earlier invoice', async () => {
    const api = setup({ getAddressStory: vi.fn().mockResolvedValue(addressStory([storyInvoice({ id: NEW, recycled_from: 'b'.repeat(32) })])) });
    await waitFor(() => expect(api.getAddressStory).toHaveBeenCalled());
    await screen.findByRole('complementary');
    expect(note()).toBeNull();
  });

  it('asks a service without the tool once, and shows no box', async () => {
    const api = setup({ getAddressStory: vi.fn().mockRejectedValue(new Error('Unknown tool: get_address_story')) });
    await waitFor(() => expect(api.getAddressStory).toHaveBeenCalledTimes(1));
    await fireEvent.click(within(screen.getAllByRole('row')[2]).getByRole('button'));
    await screen.findByRole('complementary');
    expect(api.getAddressStory).toHaveBeenCalledTimes(1);
    expect(note()).toBeNull();
  });
});
