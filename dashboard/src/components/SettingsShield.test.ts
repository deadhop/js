// Settings › Abuse protection with the spam shield and address reuse, and without them.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import Settings from './Settings.svelte';
import type { PayApi } from '../lib/api';
import { settingsView, shieldSettings, shieldView } from '../test-helpers';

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
    ...over,
  };
  const onChanged = vi.fn();
  render(Settings, { props: { api: api as unknown as PayApi, dashboardRelays: ['ws://127.0.0.1:7777'], onChanged, confirm: vi.fn().mockReturnValue(true), section: 'general' } });
  return { ...api, onChanged };
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
const saveButton = () => screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const POOL_ON = { size: 20, members: 20, busy: 4, retired: 0, reused: 7 };

describe('Settings › Abuse protection', () => {
  it('shows the shield, its checks, the limits and address reuse', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Spam shield' });
    const group = screen.getByRole('region', { name: 'Abuse protection' });
    expect([...group.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Spam shield', 'Checks offered', 'Limits (the backstop)', 'Address reuse']);
    expect(input('Automatically (recommended)').checked).toBe(true);
    expect(input('Normal').checked).toBe(true);
    expect(input('Normal').closest('label')!.className).toContain('on');
    expect(input('Quiet time before lowering (minutes)').value).toBe('30');
    expect(input('A pass lasts (minutes)').value).toBe('10');
    expect(input('…or this many invoices').value).toBe('3');
    expect(input('Pick one at random for each check (recommended)').checked).toBe(true);
    for (const kind of ['Characters', 'Turn it upright', 'Odd one out', 'Count']) expect(input(kind).checked).toBe(true);
    expect(input('Accept work instead of a puzzle').checked).toBe(true);
    expect(input('Work asked for (bits)').value).toBe('24');
    expect(screen.getByText('Only the limits below. One spammer can then stop invoicing for everyone.')).toBeTruthy();
    expect(screen.getByText('These refuse invoices outright, for everyone. Keep them high: the shield is the first line.')).toBeTruthy();
    for (const label of ['Proof of work, always (bits)', 'Addresses watched at most', 'Invoices per day', 'Invoices / min / key', 'Invoices / min before checks start', 'Public requests / min', 'Public requests / min / key']) {
      expect(input(label)).toBeTruthy();
    }
    expect(screen.getByText('Off: every invoice gets an address nobody has seen before. This is the private choice.')).toBeTruthy();
    expect(screen.queryByText('addresses reused')).toBeNull();
  });

  it('keeps the limits alone on a service without the shield', async () => {
    const t = setup({ getShield: vi.fn().mockRejectedValue(new Error('Unknown tool: get_shield')) });
    await screen.findByRole('heading', { name: 'Limits (the backstop)' });
    await waitFor(() => expect(t.getShield).toHaveBeenCalled());
    expect(screen.getByText('These refuse invoices outright, for everyone.')).toBeTruthy();
    expect(input('Invoices / min')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Spam shield' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Checks offered' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Address reuse' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // The limits still save as before.
    await fireEvent.input(input('Invoices per day'), { target: { value: '500' } });
    await save();
    await waitFor(() => expect(t.updateSettings).toHaveBeenCalledWith({ max_invoices_per_day: 500 }));
    expect(t.updateShield).not.toHaveBeenCalled();
  });

  it('saves only the shield fields that changed, through the shield', async () => {
    const t = setup({ updateShield: vi.fn().mockResolvedValue(shieldView({}, { settings: shieldSettings({ mode: 'always' }) })) });
    await screen.findByRole('heading', { name: 'Spam shield' });
    await fireEvent.click(input('Always'));
    await fireEvent.click(input('High'));
    await fireEvent.input(input('Quiet time before lowering (minutes)'), { target: { value: '5' } });
    await fireEvent.input(input('A pass lasts (minutes)'), { target: { value: '0' } });
    await fireEvent.input(input('…or this many invoices'), { target: { value: '10' } });
    await fireEvent.click(input('Pick one at random for each check (recommended)'));
    await fireEvent.click(input('Odd one out'));
    await fireEvent.click(input('Accept work instead of a puzzle'));
    expect(input('Work asked for (bits)').disabled).toBe(true);
    expect(screen.getByText('8 changes')).toBeTruthy();
    await save();
    await waitFor(() =>
      expect(t.updateShield).toHaveBeenCalledWith({
        settings: { mode: 'always', sensitivity: 'high', cooldown_secs: 300, pass_secs: 0, pass_invoices: 10, puzzles: ['characters', 'upright', 'count'], random: false, work_bits: 0 },
      }),
    );
    expect(t.updateSettings).not.toHaveBeenCalled();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    // The form now shows what the service answered.
    expect(input('Always').checked).toBe(true);
    expect(input('Odd one out').checked).toBe(true);
    expect(screen.getByText('No unsaved changes.')).toBeTruthy();
  });

  it('saves the limits through the settings and the shield through its own tool', async () => {
    const t = setup();
    await screen.findByRole('heading', { name: 'Spam shield' });
    await fireEvent.input(input('Proof of work, always (bits)'), { target: { value: '18' } });
    await fireEvent.input(input('Addresses watched at most'), { target: { value: '6000' } });
    await fireEvent.click(input('Never'));
    expect(screen.getByText('3 changes')).toBeTruthy();
    await save();
    await waitFor(() => expect(t.updateShield).toHaveBeenCalledWith({ settings: { mode: 'never' } }));
    expect(t.updateSettings).toHaveBeenCalledWith({ pow_bits: 18, max_open_invoices: 6000 });
    expect(t.updateSettings.mock.invocationCallOrder[0]).toBeLessThan(t.updateShield.mock.invocationCallOrder[0]);
    expect(t.onChanged).toHaveBeenCalledTimes(1);
  });

  it('leaves the shield unsaved when the rest fails, and says so when the shield fails', async () => {
    const t = setup({ updateSettings: vi.fn().mockRejectedValue(new Error('Too low.')) });
    await screen.findByRole('heading', { name: 'Spam shield' });
    await fireEvent.input(input('Proof of work, always (bits)'), { target: { value: '18' } });
    await fireEvent.click(input('Never'));
    await save();
    await screen.findByText('Not saved. Too low.');
    expect(t.updateShield).not.toHaveBeenCalled();

    // The limits saved and the shield failed: the page says which.
    document.body.innerHTML = '';
    const v = setup({ updateShield: vi.fn().mockRejectedValue(new Error('Not allowed.')) });
    await screen.findByRole('heading', { name: 'Spam shield' });
    await fireEvent.input(input('Proof of work, always (bits)'), { target: { value: '18' } });
    await fireEvent.click(input('Never'));
    await save();
    await screen.findByText('Not saved. Not allowed.');
    expect(v.updateSettings).toHaveBeenCalledWith({ pow_bits: 18 });
    expect(screen.getByRole('status').textContent).toBe('Saved, except the spam shield.');
    expect(screen.getByText('1 change')).toBeTruthy();

    document.body.innerHTML = '';
    const u = setup({ updateShield: vi.fn().mockRejectedValue(new Error('Not allowed.')) });
    await screen.findByRole('heading', { name: 'Spam shield' });
    await fireEvent.input(input('Quiet time before lowering (minutes)'), { target: { value: '1.5' } });
    await save();
    await screen.findByText('Not saved. Not allowed.');
    expect(u.updateShield).toHaveBeenCalledWith({ settings: { cooldown_secs: 90 } });
    expect(saveButton().disabled).toBe(false);
  });

  it('will not save a check that offers nothing', async () => {
    const t = setup();
    await screen.findByRole('heading', { name: 'Spam shield' });
    for (const kind of ['Characters', 'Turn it upright', 'Odd one out', 'Count']) await fireEvent.click(input(kind));
    await fireEvent.click(input('Accept work instead of a puzzle'));
    expect(screen.getByRole('alert').textContent).toBe('A check needs something to offer: tick a puzzle or accept work, or set “When to check” to Never.');
    expect(screen.getByText('Offer at least one puzzle or accept work, or set “When to check” to Never.')).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    // Never needs no check at all.
    await fireEvent.click(input('Never'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saveButton().disabled).toBe(false);
    // Accepting work again brings back the number it had.
    await fireEvent.click(input('Automatically (recommended)'));
    await fireEvent.click(input('Accept work instead of a puzzle'));
    expect(input('Work asked for (bits)').disabled).toBe(false);
    expect(input('Work asked for (bits)').value).toBe('24');
    await fireEvent.input(input('Work asked for (bits)'), { target: { value: '30' } });
    // The save bar says it; the browser itself refuses to submit a number out of its bounds.
    expect(screen.getByText('Work asked for must be between 16 and 28 bits.')).toBeTruthy();
    await fireEvent.input(input('Work asked for (bits)'), { target: { value: '' } });
    await save();
    expect(await screen.findByText('Not saved. Fill in every number.')).toBeTruthy();
    expect(t.updateShield).not.toHaveBeenCalled();
  });

  it('discards the shield changes with the rest', async () => {
    setup();
    await screen.findByRole('heading', { name: 'Spam shield' });
    await fireEvent.click(input('Low'));
    await fireEvent.click(input('Count'));
    expect(screen.getByText('2 changes')).toBeTruthy();
    // Ticking it again is no change.
    await fireEvent.click(input('Count'));
    expect(screen.getByText('1 change')).toBeTruthy();
    await fireEvent.click(input('Count'));
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(input('Normal').checked).toBe(true);
    expect(input('Count').checked).toBe(true);
    expect(screen.getByText('No unsaved changes.')).toBeTruthy();
  });

  describe('address reuse', () => {
    const dialog = () => screen.getByRole('dialog');
    const anyway = () => within(dialog()).getByRole('button', { name: 'Reuse addresses anyway' }) as HTMLButtonElement;
    const risks = () => within(dialog()).getAllByRole('checkbox');

    it('turns on only after every consequence is ticked, and sends the acknowledgement', async () => {
      const t = setup({ updateAddressPool: vi.fn().mockResolvedValue(shieldView({}, { pool: { ...POOL_ON, size: 30, reused: 0 } })) });
      await fireEvent.click(await screen.findByRole('button', { name: 'Reuse addresses…' }));
      const d = dialog();
      expect(d.getAttribute('aria-modal')).toBe('true');
      expect((d as HTMLDialogElement).open).toBe(true);
      expect(within(d).getByRole('heading', { name: "Reusing addresses makes your shop's money public" })).toBeTruthy();
      expect(risks().map((r) => r.closest('label')!.querySelector('strong')!.textContent)).toEqual([
        'Customers can add up your sales.',
        'Your customers get linked to each other.',
        'A very late payment can count for the wrong order.',
        'Turning it off later does not hide what was seen.',
      ]);
      expect(input('Addresses in the pool').value).toBe('20');
      expect(anyway().disabled).toBe(true);
      expect(within(d).getByText('Tick all four to continue.')).toBeTruthy();
      for (const r of risks().slice(0, 3)) await fireEvent.click(r);
      expect(anyway().disabled).toBe(true);
      await fireEvent.click(risks()[3]);
      expect(risks()[3].closest('label')!.className).toContain('ticked');
      expect(anyway().disabled).toBe(false);
      expect(within(d).getByText('The dashboard will show a red “addresses reused” badge while this is on.')).toBeTruthy();
      await fireEvent.input(input('Addresses in the pool'), { target: { value: '3' } });
      expect(within(d).getByText('Between 5 and 1000 addresses.')).toBeTruthy();
      expect(anyway().disabled).toBe(true);
      await fireEvent.input(input('Addresses in the pool'), { target: { value: '30' } });
      await fireEvent.click(anyway());
      await waitFor(() => expect(t.updateAddressPool).toHaveBeenCalledWith({ enabled: true, size: 30, acknowledge: 'addresses-are-public' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByText('Addresses are reused now, 30 of them.')).toBeTruthy();
      const card = screen.getByRole('region', { name: 'Address reuse' });
      expect(within(card).getByText('addresses reused').className).toBe('badge fail');
      expect(within(card).getByText('On: 0 addresses are reused.')).toBeTruthy();
      expect(within(card).getByText('30 addresses in the pool, 4 holding an open invoice.')).toBeTruthy();
    });

    it('keeps addresses private on cancel or Escape, and starts over each time', async () => {
      const t = setup();
      await fireEvent.click(await screen.findByRole('button', { name: 'Reuse addresses…' }));
      await fireEvent.click(risks()[0]);
      await fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep addresses private' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Reuse addresses…' }));
      expect(risks().map((r) => (r as HTMLInputElement).checked)).toEqual([false, false, false, false]);
      await fireEvent(dialog(), new Event('cancel', { cancelable: true }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(t.updateAddressPool).not.toHaveBeenCalled();
    });

    it('says in the dialog why turning it on failed', async () => {
      setup({ updateAddressPool: vi.fn().mockRejectedValue(new Error('size must be between 5 and 1000')) });
      await fireEvent.click(await screen.findByRole('button', { name: 'Reuse addresses…' }));
      for (const r of risks()) await fireEvent.click(r);
      await fireEvent.click(anyway());
      expect((await within(dialog()).findByRole('alert')).textContent).toBe('size must be between 5 and 1000');
      expect(anyway().disabled).toBe(false);
      // A fresh start forgets the old error.
      await fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep addresses private' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Reuse addresses…' }));
      expect(within(dialog()).queryByRole('alert')).toBeNull();
    });

    it('stops reusing addresses, and reports a failure', async () => {
      const t = setup({ getShield: vi.fn().mockResolvedValue(shieldView({}, { pool: POOL_ON })) });
      const card = await screen.findByRole('region', { name: 'Address reuse' });
      expect(within(card).getByText('On: 7 addresses are reused.')).toBeTruthy();
      await fireEvent.click(within(card).getByRole('button', { name: 'Stop reusing addresses' }));
      await screen.findByText('Every invoice gets a new address again.');
      expect(t.updateAddressPool).toHaveBeenCalledWith({ enabled: false });
      expect(screen.getByRole('button', { name: 'Reuse addresses…' })).toBeTruthy();

      document.body.innerHTML = '';
      setup({
        getShield: vi.fn().mockResolvedValue(shieldView({}, { pool: POOL_ON })),
        updateAddressPool: vi.fn().mockRejectedValueOnce(new Error('Not allowed.')).mockResolvedValue(shieldView()),
      });
      await fireEvent.click(await screen.findByRole('button', { name: 'Stop reusing addresses' }));
      expect((await screen.findByText('Not saved. Not allowed.'))).toBeTruthy();
      // A retry that works takes the old error away.
      await fireEvent.click(screen.getByRole('button', { name: 'Stop reusing addresses' }));
      await screen.findByText('Every invoice gets a new address again.');
      expect(screen.queryByText('Not saved. Not allowed.')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});
