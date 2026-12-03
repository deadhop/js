import type { KeyInfo, RelayHealth } from '../lib/schemas';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import Settings from './Settings.svelte';
import type { PayApi } from '../lib/api';
import { health, proxyCheck, relayHistory, relayStats, settings, settingsView } from '../test-helpers';

// jsdom has <dialog> but not its modal methods.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};


function setup(
  view = settingsView(),
  over: Record<string, ReturnType<typeof vi.fn>> = {},
  answer = true,
  dashboardRelays = ['ws://127.0.0.1:7777'],
  section: 'general' | 'network' = 'network',
) {
  const api = {
    getSettings: vi.fn().mockResolvedValue(view),
    updateSettings: vi.fn().mockResolvedValue(view),
    resetSettings: vi.fn().mockResolvedValue(settingsView()),
    addOperator: vi.fn().mockResolvedValue(view),
    removeOperator: vi.fn().mockResolvedValue(view),
    checkProxy: vi.fn().mockResolvedValue(proxyCheck()),
    getRelayHistory: vi.fn().mockResolvedValue(relayHistory({ relays: [] })),
    getHealth: vi.fn().mockResolvedValue(health()),
    ...over,
  };
  const onChanged = vi.fn();
  const confirm = vi.fn().mockReturnValue(answer);
  render(Settings, { props: { api: api as unknown as PayApi, dashboardRelays, onChanged, confirm, showSweep: true, section, networkView: 'relays' } });
  return { ...api, onChanged, confirm };
}

/** The Settings tab (everything but relays and proxies). */
const general = (view = settingsView(), over: Record<string, ReturnType<typeof vi.fn>> = {}, answer = true) => setup(view, over, answer, undefined, 'general');

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

/** Four keys: the original invoice key relabelled "Storefront", two added invoice keys, and the administration key. */
function fourKeys(): KeyInfo[] {
  const [invoices, admin] = settingsView().fixed.keys;
  const added = (id: string, label: string): KeyInfo => ({ ...invoices, id, label, pubkey: `${id.padEnd(8, '0')}${invoices.pubkey.slice(8)}` });
  return [{ ...invoices, label: 'Storefront' }, added('catering', 'Catering orders'), added('oven', 'Oven fund'), admin];
}

describe('Settings', () => {
  it("shows each relay's error rate for the last day, and leaves it out when it cannot be read", async () => {
    const history = relayHistory({ relays: [relayStats({ relay: 'ws://127.0.0.1:7777/', checks: 10, check_failures: 0, sends: 30, send_failures: 1 })] });
    setup(settingsView(), { getRelayHistory: vi.fn().mockResolvedValue(history) });
    expect((await screen.findByText('2.5% errors · 24 h')).className).toBe('rate-chip warn');

    document.body.innerHTML = '';
    setup(settingsView(), { getRelayHistory: vi.fn().mockRejectedValue(new Error('unauthorized')) });
    await screen.findByText('ws://127.0.0.1:7777');
    expect(screen.queryByText(/errors · 24 h/)).toBeNull();
  });

  it('counts unsaved changes in the save bar, says what saving does, and discards them', async () => {
    general();
    await screen.findByText('No unsaved changes.');
    const discard = screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement;
    expect(discard.disabled).toBe(true);
    await fireEvent.input(screen.getByLabelText('Proof of work, always (bits)'), { target: { value: '18' } });
    expect(screen.getByText('1 change')).toBeTruthy();
    expect(screen.getByText('Saved as an override on top of the environment.')).toBeTruthy();
    await fireEvent.input(screen.getByLabelText('Threshold (sats)'), { target: { value: '' } });
    expect(screen.getByText('Fill in every number.')).toBeTruthy();
    await fireEvent.input(screen.getByLabelText('Threshold (sats)'), { target: { value: '1000000' } });
    await fireEvent.click(discard);
    expect(screen.getByText('No unsaved changes.')).toBeTruthy();
    expect((screen.getByLabelText('Proof of work, always (bits)') as HTMLInputElement).value).not.toBe('18');
  });

  it('says on the Network tab that saving may reconnect, and discards a new relay', async () => {
    setup();
    await screen.findByText('No unsaved changes.');
    await fireEvent.input(screen.getByLabelText('Add relay'), { target: { value: 'wss://new.example' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('1 change')).toBeTruthy();
    expect(screen.getByText('Relays or proxies changed: saving may reconnect the service.')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('wss://new.example')).toBeNull();
  });

  it('splits the cards: Network has relays and proxies, Settings has the rest', async () => {
    setup();
    await screen.findByRole('heading', { name: 'How the service is reached' });
    expect(screen.getByRole('heading', { name: 'Relays' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: /^Proxies/ }));
    expect(screen.getByRole('heading', { name: 'Proxies' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Abuse protection' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset to environment' })).toBeNull();
    document.body.innerHTML = '';
    const t = general();
    await screen.findByRole('heading', { name: 'How the service behaves' });
    expect(screen.getByRole('heading', { name: 'Abuse protection' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Relays' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Proxies' })).toBeNull();
    // Only the Network tab reads relay history and proxy health.
    expect(t.getRelayHistory).not.toHaveBeenCalled();
    expect(t.getHealth).not.toHaveBeenCalled();
  });

  it('sends every field that was changed', async () => {
    const t = general();
    const fields: [string, string][] = [
      ['Name', 'Shop'],
      ['Request age limit (s)', '120'],
      ['Invoices / min', '10'],
      ['Invoices / min / key', '2'],
      ['Public requests / min', '600'],
      ['Public requests / min / key', '60'],
      ['Confirmations', '3'],
      ['Smallest invoice (sats)', '2000'],
      ['Largest invoice (sats)', '5000000'],
      ['Default lifetime (s)', '600'],
      ['Longest lifetime (s)', '7200'],
      ['Addresses watched at most', '50'],
      ['Invoices per day', '100'],
      ['Chain poll interval (s)', '30'],
      ['Late payment grace (s)', '3600'],
      ['Threshold (sats)', '200000'],
      ['Highest fee rate (sat/vB)', '5'],
      ['Smallest CoinJoin anonymity set', '10'],
    ];
    await screen.findByLabelText('Name');
    for (const [label, value] of fields) await fireEvent.input(screen.getByLabelText(label), { target: { value } });
    await save();
    await waitFor(() =>
      expect(t.updateSettings).toHaveBeenCalledWith({
        name: 'Shop',
        pow_window_secs: 120,
        rate_global_per_min: 10,
        rate_per_key_per_min: 2,
        rate_requests_per_min: 600,
        rate_requests_per_key_per_min: 60,
        min_confirmations: 3,
        min_amount_sat: 2000,
        max_amount_sat: 5_000_000,
        default_expiry_secs: 600,
        max_expiry_secs: 7200,
        max_open_invoices: 50,
        max_invoices_per_day: 100,
        poll_secs: 30,
        late_grace_secs: 3600,
        sweep: { threshold_sat: 200_000, max_fee_rate_sat_vb: 5, min_anonymity_set: 10 },
      }),
    );
  });

  it('asks the browser to confirm by default', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const api = {
      getSettings: vi.fn().mockResolvedValue(settingsView({ overridden: ['name'] })),
      getRelayHistory: vi.fn().mockResolvedValue(relayHistory({ relays: [] })),
      getHealth: vi.fn().mockResolvedValue(health()),
      resetSettings: vi.fn(),
    };
    render(Settings, { props: { api: api as unknown as PayApi, dashboardRelays: [], onChanged: vi.fn() } });
    await fireEvent.click(await screen.findByRole('button', { name: 'Reset to environment' }));
    expect(ask).toHaveBeenCalled();
    expect(api.resetSettings).not.toHaveBeenCalled();
    ask.mockRestore();
  });

  it('sends only what changed', async () => {
    const t = general();
    await fireEvent.input(await screen.findByLabelText('Proof of work, always (bits)'), { target: { value: '22' } });
    await fireEvent.click(screen.getByLabelText('Public invoicing'));
    await fireEvent.click(screen.getByLabelText('Enabled'));
    await fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'coinjoin' } });
    await save();
    await waitFor(() =>
      expect(t.updateSettings).toHaveBeenCalledWith({ pow_bits: 22, public_invoicing: false, sweep: { enabled: true, mode: 'coinjoin' } }),
    );
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.onChanged).toHaveBeenCalled();
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('says when there is nothing to save and refuses empty numbers', async () => {
    const t = general();
    await screen.findByLabelText('Proof of work, always (bits)');
    await save();
    expect(screen.getByText('Nothing to save.')).toBeTruthy();
    await fireEvent.input(screen.getByLabelText('Proof of work, always (bits)'), { target: { value: '' } });
    await save();
    expect(screen.getByRole('alert').textContent).toBe('Fill in every number.');
    await fireEvent.input(screen.getByLabelText('Proof of work, always (bits)'), { target: { value: '16' } });
    await fireEvent.input(screen.getByLabelText('Threshold (sats)'), { target: { value: '' } });
    await save();
    expect(screen.getByRole('alert').textContent).toBe('Fill in every number.');
    expect(t.updateSettings).not.toHaveBeenCalled();
  });

  it('adds relays, and will not remove the one this page connects through', async () => {
    const t = setup(settingsView(), {}, false);
    await screen.findByText('ws://127.0.0.1:7777');
    expect((screen.getByRole('button', { name: 'Remove ws://127.0.0.1:7777' }) as HTMLButtonElement).disabled).toBe(true);
    const add = screen.getByLabelText('Add relay');
    await fireEvent.input(add, { target: { value: 'https://nope' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toContain('starts with wss://');
    await fireEvent.input(add, { target: { value: 'ws://127.0.0.1:7777' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toContain('already listed');
    await fireEvent.input(add, { target: { value: 'wss://relay.example' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.queryByRole('alert')).toBeNull();

    // Administration cannot be switched off on the only relay this page uses.
    expect((screen.getByLabelText('ws://127.0.0.1:7777 used by Administration') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('wss://relay.example used by Administration') as HTMLInputElement).disabled).toBe(false);

    // Removing it asks for a replacement, and there is none this page could use.
    await fireEvent.click(screen.getByRole('button', { name: 'Remove ws://127.0.0.1:7777' }));
    expect(screen.getByText(/cannot be removed/)).toBeTruthy();
    expect(screen.getByText(/would lock you out/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Replace and remove' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/would lock you out/)).toBeNull();
    expect(screen.getByText('ws://127.0.0.1:7777')).toBeTruthy();

    await save();
    expect(t.confirm).toHaveBeenCalledWith(expect.stringContaining('reconnect'));
    expect(t.updateSettings).not.toHaveBeenCalled();
  });

  it('refuses a relay beside the box it was typed in, with the reason, and takes Tor, I2P and FIPS ones on mainnet', async () => {
    const mainnet = settingsView({ fixed: { ...settingsView().fixed, network: 'bitcoin' } });
    setup(mainnet);
    await screen.findByText('ws://127.0.0.1:7777');
    const add = screen.getByLabelText('Add relay');
    await fireEvent.input(add, { target: { value: 'ws://relay.example' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('On mainnet a relay must use wss://');
    expect(alert.id).toBe('relay-error');
    expect(add.getAttribute('aria-invalid')).toBe('true');
    expect(add.getAttribute('aria-describedby')).toBe('relay-error');
    expect(screen.queryByText('ws://relay.example')).toBeNull();
    // Typing again clears it.
    await fireEvent.input(add, { target: { value: 'ws://abc.onion' } });
    expect(screen.queryByRole('alert')).toBeNull();
    for (const url of ['ws://abc.onion', 'ws://node.b32.i2p', 'ws://npub1abc.fips:7777']) {
      await fireEvent.input(add, { target: { value: url } });
      await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(screen.getByText(url)).toBeTruthy();
    }
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows each relay\'s last check, and tests them all again on request', async () => {
    const check = (relay: string, over: Partial<RelayHealth>): RelayHealth => ({ relay, status: 'ok', connects: true, forwards: true, rate_limited: false, ms: 120, detail: '', checked_at: 1, ...over });
    const relays = ['ws://127.0.0.1:7777', 'wss://b.example', 'wss://c.example'];
    const before = health({
      relay_health: [
        check('ws://127.0.0.1:7777/', {}),
        check('wss://b.example', { status: 'degraded', forwards: null, rate_limited: true, ms: null, detail: 'rate-limited' }),
        check('wss://c.example', { status: 'down', connects: false, forwards: false, ms: null, detail: 'connection refused' }),
      ],
    });
    const after = health({ relay_health: [check('ws://127.0.0.1:7777', { ms: 80 })] });
    const getHealth = vi.fn().mockResolvedValueOnce(before).mockResolvedValue(after);
    const checkRelays = vi.fn().mockResolvedValueOnce({ relays: [] }).mockRejectedValue(new Error('Too many requests. Wait a minute and try again.'));
    setup(settingsView({ settings: settings({ relays }) }), { getHealth, checkRelays });
    const line = (r: string) => screen.findByRole('status', { name: `${r}: last check` });
    expect((await line(relays[0])).textContent).toContain('connects · carries events · 120 ms');
    expect((await line(relays[1])).textContent).toContain('connects · rate-limiting us');
    expect((await line(relays[1])).textContent).toContain('rate-limited');
    expect((await line(relays[2])).textContent).toContain('does not connect · does not carry events');
    expect((await line(relays[2])).textContent).toContain('connection refused');
    await fireEvent.click(screen.getByRole('button', { name: 'Test relays' }));
    await waitFor(() => expect(checkRelays).toHaveBeenCalledTimes(1));
    expect((await line(relays[0])).textContent).toContain('80 ms');
    expect(screen.queryByRole('status', { name: `${relays[2]}: last check` })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Test relays' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Too many requests. Wait a minute and try again.'));
    expect((screen.getByRole('button', { name: 'Test relays' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('forgets a refused change when it is discarded', async () => {
    const list = [
      { id: 'a', name: '', url: 'socks5://h:1' },
      { id: 'b', name: '', url: 'socks5://h:2' },
    ];
    setup(settingsView({ settings: settings({ proxies: { ...settings().proxies, list } }) }));
    await fireEvent.click(await screen.findByRole('tab', { name: /^Proxies/ }));
    await fireEvent.click(await screen.findByRole('button', { name: 'New group' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Take socks5://h:2 out of Group 1' }));
    await save();
    expect(document.querySelector('.save-text.failed')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByText('No unsaved changes.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says in the save bar when a save was refused, with the service\'s reason', async () => {
    const reason = "The service rejected the request as invalid. (relay 'ws://x' must use wss:// on mainnet)";
    setup(settingsView(), { updateSettings: vi.fn().mockRejectedValue(new Error(reason)) });
    await screen.findByText('ws://127.0.0.1:7777');
    await fireEvent.input(screen.getByLabelText('Add relay'), { target: { value: 'wss://new.example' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await save();
    await waitFor(() => expect(document.querySelector('.save-text.failed')!.textContent).toBe(`Not saved. ${reason}`));
    expect(screen.getByRole('alert').textContent).toBe(reason);
  });

  it("asks which relay takes over when a key's only relay is removed, and moves the key there", async () => {
    const t = setup(
      settingsView({
        settings: settings({ relays: ['ws://127.0.0.1:7777', 'wss://a.example', 'wss://b.example'], relay_keys: { 'ws://127.0.0.1:7777': ['admin'], 'wss://b.example': ['admin'] } }),
      }),
    );
    await screen.findByText('wss://a.example');
    // a.example is the public invoices key's only relay.
    expect((screen.getByLabelText('wss://a.example used by Public invoices') as HTMLInputElement).disabled).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Remove wss://a.example' }));
    expect(screen.getByText(/Public invoices has no other relay/)).toBeTruthy();
    await fireEvent.click(screen.getByLabelText('wss://b.example'));
    await fireEvent.click(screen.getByRole('button', { name: 'Replace and remove' }));
    expect(screen.queryByText('wss://a.example')).toBeNull();
    await save();
    await waitFor(() =>
      expect(t.updateSettings).toHaveBeenCalledWith({ relays: ['ws://127.0.0.1:7777', 'wss://b.example'], relay_keys: { 'ws://127.0.0.1:7777': ['admin'] } }),
    );
  });

  it("moves the administration key to another of this page's relays, adding it when it is not listed", async () => {
    const t = setup(settingsView(), {}, true, ['ws://127.0.0.1:7777', 'wss://page.example']);
    await screen.findByText('ws://127.0.0.1:7777');
    await fireEvent.input(screen.getByLabelText('Add relay'), { target: { value: 'wss://relay.example' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove ws://127.0.0.1:7777' }));
    expect(screen.getByText(/Administration needs a relay that this page connects through/)).toBeTruthy();
    expect(screen.getByText('not listed: it will be added')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Replace and remove' }));
    await save();
    await waitFor(() => expect(t.updateSettings).toHaveBeenCalledWith({ relays: ['wss://relay.example', 'wss://page.example'] }));
  });

  it('still asks before saving when the saved relays already leave this page without the administration key', async () => {
    const t = setup(settingsView({ settings: settings({ relays: ['wss://a.example'] }) }), {}, false);
    await screen.findByText('wss://a.example');
    expect(screen.getByRole('alert').textContent).toContain('This page signs in through the administration key');
    await fireEvent.input(screen.getByLabelText('Add relay'), { target: { value: 'wss://b.example' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await save();
    expect(t.confirm).toHaveBeenCalledWith(expect.stringContaining('would no longer use any of them'));
    expect(t.updateSettings).not.toHaveBeenCalled();
  });

  it('closes the replacement dialog on Escape', async () => {
    setup(settingsView({ settings: settings({ relays: ['ws://127.0.0.1:7777', 'wss://a.example'], relay_keys: { 'ws://127.0.0.1:7777': ['admin'] } }) }));
    await screen.findByText('wss://a.example');
    await fireEvent.click(screen.getByRole('button', { name: 'Remove wss://a.example' }));
    expect(screen.getByText(/Public invoices has no other relay/)).toBeTruthy();
    await fireEvent(document.querySelector('dialog')!, new Event('cancel'));
    expect(screen.queryByText(/Public invoices has no other relay/)).toBeNull();
  });

  it('removes a relay that no key depends on without asking', async () => {
    setup(settingsView({ settings: settings({ relays: ['ws://127.0.0.1:7777', 'wss://a.example'] }) }));
    await screen.findByText('wss://a.example');
    await fireEvent.click(screen.getByRole('button', { name: 'Remove wss://a.example' }));
    expect(screen.queryByRole('button', { name: 'Replace and remove' })).toBeNull();
    expect(screen.queryByText('wss://a.example')).toBeNull();
  });

  it('explains each key, with how many relays it uses and where everything else goes', async () => {
    setup(settingsView({ settings: settings({ relays: ['ws://127.0.0.1:7777', 'wss://b.example'], relay_keys: { 'wss://b.example': ['invoices'] } }) }));
    const keys = await screen.findByRole('list', { name: 'Keys' });
    const lines = [...keys.querySelectorAll('li')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
    // The administration key first; a key with a single relay stands out.
    expect(lines).toEqual([
      'Administration Operators sign in here. 1 relay · everything else: direct, no proxy',
      'Public invoices Customers and apps create invoices here. 2 relays · everything else: direct, no proxy',
    ]);
    expect(keys.querySelectorAll('.few')).toHaveLength(1);
  });

  it("names each key's default route", async () => {
    const proxies = { ...settings().proxies, list: [{ id: 'a', name: 'tor', url: 'socks5://h:1' }], default: { proxy: 'a' }, default_keys: { admin: 'block' as const } };
    setup(settingsView({ settings: settings({ proxies }) }));
    const keys = await screen.findByRole('list', { name: 'Keys' });
    expect([...keys.querySelectorAll('li')].map((li) => li.textContent!.replace(/\s+/g, ' ').replace(/^.*here\. /, '').trim())).toEqual(['1 relay · everything else: nowhere: blocked', '1 relay · everything else: tor']);
  });

  describe('which key uses which relay', () => {
    const two = () => settingsView({ settings: settings({ relays: ['ws://127.0.0.1:7777', 'wss://b.example'] }) });
    const chip = (relay: string, key: string) => screen.getByLabelText(`${relay} used by ${key}`) as HTMLInputElement;

    it('starts with every key on every relay, and saves only the restricted ones', async () => {
      const t = setup(two());
      await screen.findByText('wss://b.example');
      expect(chip('wss://b.example', 'Administration').checked && chip('wss://b.example', 'Public invoices').checked).toBe(true);
      expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(4);
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      expect(screen.getByText('1 change')).toBeTruthy();
      expect(screen.getByText('Relays or proxies changed: saving may reconnect the service.')).toBeTruthy();
      expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(3);
      await save();
      await waitFor(() => expect(t.updateSettings).toHaveBeenCalledWith({ relay_keys: { 'wss://b.example': ['invoices'] } }));
      expect(t.confirm).toHaveBeenCalledWith(expect.stringContaining('reconnect'));
    });

    it('does not save a restriction when the reconnect is not confirmed', async () => {
      const t = setup(two(), {}, false);
      await screen.findByText('wss://b.example');
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      await save();
      expect(t.confirm).toHaveBeenCalledWith(expect.stringContaining('reconnect'));
      expect(t.updateSettings).not.toHaveBeenCalled();
    });

    it('does not let a relay lose its last key', async () => {
      setup(two());
      await screen.findByText('wss://b.example');
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      expect(chip('wss://b.example', 'Public invoices').disabled).toBe(true);
    });

    it('going back to all keys is no change', async () => {
      setup(two());
      await screen.findByText('wss://b.example');
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      expect(screen.getByText('No unsaved changes.')).toBeTruthy();
    });

    it('refuses, before asking the service, to leave a key with no relay', async () => {
      const t = setup(two());
      await screen.findByText('wss://b.example');
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      await fireEvent.click(chip('ws://127.0.0.1:7777', 'Administration'));
      expect(screen.getByText('No relay is assigned to Administration: it could not be reached. Give it one.')).toBeTruthy();
      await save();
      expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('No relay is assigned to Administration');
      expect(t.updateSettings).not.toHaveBeenCalled();
    });

    it('lets an assignment that cannot be saved be discarded', async () => {
      setup(two());
      await screen.findByText('wss://b.example');
      await fireEvent.click(chip('wss://b.example', 'Administration'));
      await fireEvent.click(chip('ws://127.0.0.1:7777', 'Administration'));
      const discard = screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement;
      expect(discard.disabled).toBe(false);
      await fireEvent.click(discard);
      expect(screen.getByText('No unsaved changes.')).toBeTruthy();
    });

    it('warns, without blocking, when the administration key would lose this page', async () => {
      const t = setup(two());
      await screen.findByText('wss://b.example');
      await fireEvent.click(chip('ws://127.0.0.1:7777', 'Administration'));
      expect(screen.getByRole('alert').textContent).toContain('signs in through the administration key');
      await save();
      expect(t.confirm).toHaveBeenCalledWith(expect.stringContaining('administration key would no longer use'));
      await waitFor(() => expect(t.updateSettings).toHaveBeenCalledWith({ relay_keys: { 'ws://127.0.0.1:7777': ['invoices'] } }));
    });

    it('forgets a restriction when its relay is removed', async () => {
      const view = settingsView({ settings: settings({ relays: ['ws://127.0.0.1:7777', 'wss://b.example'], relay_keys: { 'wss://b.example': ['invoices'] } }) });
      const t = setup(view);
      await screen.findByText('wss://b.example');
      await fireEvent.click(screen.getByRole('button', { name: 'Remove wss://b.example' }));
      await save();
      await waitFor(() => expect(t.updateSettings).toHaveBeenCalledWith({ relays: ['ws://127.0.0.1:7777'], relay_keys: {} }));
    });

    it('refuses a default route that blocks every relay of a key', async () => {
      const t = setup(settingsView());
      await fireEvent.click(await screen.findByRole('tab', { name: /^Rules/ }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Edit the default route' }));
      await fireEvent.click(screen.getAllByLabelText(/Nowhere: block/)[0]);
      expect(screen.getByText('The rules and the default route block every relay of Public invoices: it could not be reached.')).toBeTruthy();
      await save();
      expect(t.updateSettings).not.toHaveBeenCalled();
    });
  });

  it('caps the relay list at eight', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => `wss://r${i}.example`);
    setup(settingsView({ settings: settings({ relays: eight }) }));
    await screen.findByText('wss://r7.example');
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('marks overridden values, shows warnings and resets', async () => {
    const view = settingsView({ overridden: ['name', 'pow_bits'], warnings: ['weak proof of work'], restart_pending: true });
    const t = general(view);
    await screen.findByLabelText('Name *');
    expect(screen.getByLabelText('Proof of work, always (bits) *')).toBeTruthy();
    expect(screen.getByText('weak proof of work')).toBeTruthy();
    expect(screen.getByText('Reconnecting to the relays…')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Reset to environment' }));
    await waitFor(() => expect(t.resetSettings).toHaveBeenCalled());
    expect(screen.getByText('Back to the environment values.')).toBeTruthy();
  });

  it('does not reset without confirmation, and reports failures', async () => {
    const t = general(settingsView({ overridden: ['name'] }), { updateSettings: vi.fn().mockRejectedValue(new Error('The service rejected the request as invalid.')) }, false);
    await fireEvent.click(await screen.findByRole('button', { name: 'Reset to environment' }));
    expect(t.resetSettings).not.toHaveBeenCalled();
    await fireEvent.input(screen.getByLabelText('Name *'), { target: { value: 'Shop' } });
    await save();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The service rejected the request as invalid.'));

    document.body.innerHTML = '';
    general(settingsView(), { getSettings: vi.fn().mockRejectedValue(new Error('This key is not allowed to do that.')) });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This key is not allowed to do that.'));
  });

  it('shows what is fixed on the host', async () => {
    general();
    expect(await screen.findByText('Fixed on the host')).toBeTruthy();
    expect(screen.getByText('127.0.0.1:50001')).toBeTruthy();
    expect(screen.getByText('off')).toBeTruthy();
  });

  it('shows discovery announcements when they are on', async () => {
    general(settingsView({ fixed: { ...settingsView().fixed, announce: true } }));
    await screen.findByText('on');
  });

  describe('with four keys', () => {
    const A = 'wss://a.example';
    const four = () => settingsView({ fixed: { ...settingsView().fixed, keys: fourKeys() }, settings: settings({ relays: ['ws://127.0.0.1:7777', A], relay_keys: { [A]: ['invoices', 'catering'] } }) });
    const cell = (relay: string, key: string) => screen.getByLabelText(`${relay} used by ${key}`) as HTMLInputElement;

    it('shows a column per key and a box per key, and gives a key every relay from its column', async () => {
      const t = setup(four());
      await screen.findByText(A);
      expect(screen.getAllByRole('columnheader').map((h) => h.textContent!.trim()).slice(4)).toEqual(['Relay', 'Administration', 'Storefront', 'Catering orders', 'Oven fund', 'Route']);
      const legend = screen.getByRole('list', { name: 'Keys' });
      expect([...legend.querySelectorAll('.key-tag')].map((k) => k.textContent)).toEqual(['Administration', 'Storefront', 'Catering orders', 'Oven fund']);
      expect(cell('ws://127.0.0.1:7777', 'Oven fund').disabled).toBe(true);
      await fireEvent.click(cell(A, 'Catering orders'));
      expect(cell(A, 'Catering orders').checked).toBe(false);
      for (const k of ['Oven fund', 'Administration', 'Catering orders']) await fireEvent.click(screen.getByRole('button', { name: `Use every relay for ${k}` }));
      await save();
      await waitFor(() => expect(t.updateSettings).toHaveBeenCalledWith({ relay_keys: {} }));
    });

    it('says once where a new relay would go for the keys that agree', async () => {
      const view = four();
      view.settings.proxies.rules = [{ name: '', match: ['*.shop'], keys: ['invoices', 'catering', 'oven'], to: 'block', fallback: 'offline' }];
      setup(view);
      const add = await screen.findByLabelText('Add relay');
      await fireEvent.input(add, { target: { value: 'wss://x.shop' } });
      expect(screen.getByText('Before you add it: Storefront, Catering orders and Oven fund: rule 1 (*.shop) would match: nowhere: blocked; Administration: no rule matches: the default route.')).toBeTruthy();
    });
  });
});
