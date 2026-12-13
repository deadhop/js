import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import type { PayApi } from '../lib/api';
import type { PlatformView } from '../lib/schemas';
import Maintenance from './Maintenance.svelte';
import Operators from './Operators.svelte';
import Overview from './Overview.svelte';
import Settings from './Settings.svelte';
import { ADMIN_PUBKEY, PUBKEY, audit, health, invoiceKeyList, metrics, privacyAudit, relayHistory, series, settingsView } from '../test-helpers';

/** What a StartOS package declares: its own Fulcrum, and Relays through Tor on. */
const STARTOS: PlatformView = {
  id: 'startos',
  name: 'StartOS',
  machine: 'server',
  settings_place: 'deadhop payments, Actions, Configure',
  indexer_place: 'deadhop payments, Actions, Choose indexer',
  electrum_on_device: 'Fulcrum',
  tor_proxy: 'socks5://10.0.3.1:9050',
  use_tor: true,
};
const UMBREL: PlatformView = {
  ...STARTOS,
  id: 'umbrel',
  name: 'umbrelOS',
  machine: 'device',
  settings_place: "the app's settings in umbrelOS",
  indexer_place: null,
  electrum_on_device: 'electrs',
};

describe('on a node platform', () => {
  it("the Overview names the platform's own Electrum server", async () => {
    const api = {
      getHealth: vi.fn().mockResolvedValue(health({ platform: STARTOS, chain: { ...health().chain, backend_local: true } })),
      getRelayHistory: vi.fn().mockResolvedValue(relayHistory()),
      getMetrics: vi.fn().mockResolvedValue(metrics()),
      getSeries: vi.fn().mockResolvedValue(series()),
      getPrivacyAudit: vi.fn().mockResolvedValue(privacyAudit()),
      listInvoiceKeys: vi.fn().mockResolvedValue(invoiceKeyList()),
    };
    const fn = vi.fn();
    render(Overview, {
      props: { api: api as unknown as PayApi, serverPubkey: PUBKEY, adminPubkey: ADMIN_PUBKEY, refreshMs: 60_000, onAudit: fn, onDrops: fn, onConnectivity: fn, onKeys: fn, onRelays: fn } as never,
    });
    expect(await screen.findByText("StartOS's own Fulcrum, on this server.")).toBeTruthy();
    expect(screen.queryByText('The Electrum server is not on this machine.')).toBeNull();
  });

  it('Settings say what the platform sets and where the rest is changed', async () => {
    for (const [p, words] of [
      [STARTOS, 'StartOS sets the network and the Electrum server (deadhop payments, Actions, Choose indexer), and your account key is in deadhop payments, Actions, Configure.'],
      [UMBREL, "umbrelOS sets the network and the Electrum server, and your account key is in the app's settings in umbrelOS."],
    ] as const) {
      const view = settingsView({ platform: p });
      const api = { getSettings: vi.fn().mockResolvedValue(view), getHealth: vi.fn().mockResolvedValue(health()) };
      const { unmount } = render(Settings, { props: { api: api as unknown as PayApi, dashboardRelays: [], onChanged: vi.fn(), section: 'general' } });
      expect(await screen.findByText(`Set by ${p.name}`)).toBeTruthy();
      expect(screen.getByText(`Nothing that decides where money goes can be changed from here: ${words}`)).toBeTruthy();
      expect(screen.getByRole('button', { name: `Reset to ${p.name}'s settings` })).toBeTruthy();
      unmount();
    }
  });

  it("Operators send keys from the package's settings back there", async () => {
    const api = { getSettings: vi.fn().mockResolvedValue(settingsView({ platform: STARTOS })), getAuditLog: vi.fn().mockResolvedValue(audit()) };
    render(Operators, { props: { api: api as unknown as PayApi } });
    expect(await screen.findByText('from StartOS')).toBeTruthy();
    expect(screen.getByText('Remove in deadhop payments, Actions, Configure')).toBeTruthy();
  });

  it("Maintenance says the platform's backups include the folder", async () => {
    const api = { getHealth: vi.fn().mockResolvedValue(health({ platform: UMBREL })), getAuditLog: vi.fn().mockResolvedValue(audit()), listBackups: vi.fn().mockResolvedValue({ backups: [] }) };
    render(Maintenance, { props: { api: api as unknown as PayApi } });
    expect((await screen.findByText(/umbrelOS backups include this folder\./)).textContent).not.toContain('copy them off the host');
  });
});
