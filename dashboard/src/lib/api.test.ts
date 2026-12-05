import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateKeySigner } from '@contextvm/sdk';
import { ApiError, LOOKUP_TIMEOUT_MS, POOL_ACK, PayApi, RECYCLE_UNPAID_ACK, connect, probeService, toApiError, withTimeout } from './api';
import { activity } from '@deadhop/network-ui/lib/activity.svelte';
import { CTXVM_KIND, PowError } from '@deadhop/client';
import { ADMIN_PUBKEY, PUBKEY, addressStory, adminInvoice, recyclingView, storyInvoice, invoiceKey, invoiceKeyList, shopKey, audit, health, i2pLookup, relayHistory, info, invoice, metrics, privacyAudit, proxyCheck, series, settingsView, shieldUp, shieldView, stats, toolResult } from '../test-helpers';

const mocks = vi.hoisted(() => ({
  transports: [] as Array<{ options: Record<string, unknown> }>,
  connect: vi.fn(),
  callTool: vi.fn(),
  close: vi.fn(),
}));

vi.mock('@contextvm/sdk', async (original) => {
  const actual = await original<typeof import('@contextvm/sdk')>();
  class NostrClientTransport {
    constructor(readonly options: Record<string, unknown>) {
      mocks.transports.push(this);
    }
  }
  return { ...actual, NostrClientTransport };
});

vi.mock('@contextvm/mcp-sdk/client', () => ({
  Client: class {
    connect = mocks.connect;
    callTool = mocks.callTool;
    close = mocks.close;
  },
}));

const config = { serverPubkey: PUBKEY, adminPubkey: ADMIN_PUBKEY, relays: ['ws://127.0.0.1:7777'] };

describe('PayApi', () => {
  it('calls every management tool and validates the result', async () => {
    const backup = { file: 'deadhop-001700000000-000.sqlite', size_bytes: 1, created_at: 1 };
    const results: Record<string, unknown> = {
      get_health: health(),
      get_metrics: metrics(),
      get_payment_series: series(),
      get_settings: settingsView(),
      update_settings: settingsView(),
      reset_settings: settingsView(),
      add_operator: settingsView(),
      remove_operator: settingsView(),
      control_service: { paused: true, restart_pending: false },
      backup_database: backup,
      list_backups: { backups: [backup] },
      wipe_database: { deleted: 2, backup },
      get_audit_log: audit(),
      check_proxy: proxyCheck(),
      get_privacy_audit: privacyAudit(),
      check_relays: { relays: [] },
      get_relay_history: relayHistory(),
      resolve_i2p_name: i2pLookup(),
    };
    const caller = vi.fn(async (name: string) => toolResult(results[name]));
    const api = new PayApi(caller);
    expect(await api.getHealth()).toEqual(health());
    expect(await api.getMetrics()).toEqual(metrics());
    expect(await api.getSeries('week')).toEqual(series());
    expect(await api.getSettings()).toEqual(settingsView());
    await api.updateSettings({ pow_bits: 20, sweep: { enabled: true } });
    await api.resetSettings();
    await api.addOperator(PUBKEY, 'till');
    await api.removeOperator(PUBKEY);
    expect(await api.control('stop')).toEqual({ paused: true, restart_pending: false });
    expect(await api.backup()).toEqual(backup);
    expect(await api.listBackups()).toEqual({ backups: [backup] });
    expect((await api.wipe({ confirm: 'WIPE', force: true })).deleted).toBe(2);
    expect((await api.getAuditLog()).entries).toHaveLength(2);
    await api.getAuditLog(5);
    expect((await api.checkProxy()).status).toBe('connected');
    await api.checkProxy('');
    await api.checkProxy({ id: 'p1' });
    expect((await api.getPrivacyAudit()).score).toBe(90);
    expect(await api.checkRelays()).toEqual({ relays: [] });
    expect((await api.getRelayHistory()).window).toBe('1d');
    expect((await api.getRelayHistory('15m')).relays).toHaveLength(1);
    expect(await api.resolveI2pName('nostr-not.i2p')).toEqual(i2pLookup());
    expect(caller.mock.calls).toEqual([
      ['get_health', {}],
      ['get_metrics', {}],
      ['get_payment_series', { range: 'week' }],
      ['get_settings', {}],
      ['update_settings', { patch: { pow_bits: 20, sweep: { enabled: true } } }],
      ['reset_settings', {}],
      ['add_operator', { pubkey: PUBKEY, label: 'till' }],
      ['remove_operator', { pubkey: PUBKEY }],
      ['control_service', { action: 'stop' }],
      ['backup_database', {}],
      ['list_backups', {}],
      ['wipe_database', { confirm: 'WIPE', force: true }],
      ['get_audit_log', { limit: 50 }],
      ['get_audit_log', { limit: 5 }],
      ['check_proxy', {}],
      ['check_proxy', { proxy: '' }],
      ['check_proxy', { id: 'p1' }],
      ['get_privacy_audit', {}],
      ['check_relays', {}],
      ['get_relay_history', { window: '1h' }],
      ['get_relay_history', { window: '15m' }],
      // A lookup may take a minute and a half: it waits longer than other calls.
      ['resolve_i2p_name', { name: 'nostr-not.i2p' }, LOOKUP_TIMEOUT_MS],
    ]);
  });

  it('rejects a series for another range and unexpected management fields', async () => {
    const api = new PayApi(async () => toolResult(series()));
    await expect(api.getSeries('day')).rejects.toMatchObject({ code: 'bad_response' });
    const leaky = new PayApi(async () => toolResult({ ...health(), secret: 'x' }));
    await expect(leaky.getHealth()).rejects.toMatchObject({ code: 'bad_response' });
    const badFile = new PayApi(async () => toolResult({ file: '../../etc/passwd', size_bytes: 1, created_at: 1 }));
    await expect(badFile.backup()).rejects.toMatchObject({ code: 'bad_response' });
    const badList = new PayApi(async () => toolResult({ backups: [{ file: 'notes.txt', size_bytes: 1, created_at: 1 }] }));
    await expect(badList.listBackups()).rejects.toMatchObject({ code: 'bad_response' });
    const paused = new PayApi(async () => {
      throw { data: { code: 'paused' } };
    });
    await expect(paused.createInvoice({ amount_sat: 1 })).rejects.toMatchObject({ code: 'paused', message: 'Invoicing is stopped by the operator.' });
  });

  it('calls each tool with its arguments and validates the result', async () => {
    const caller = vi.fn(async (name: string) => {
      const results: Record<string, unknown> = {
        get_info: info(),
        create_invoice: invoice(),
        get_invoice: invoice({ status: 'confirmed' }),
        list_invoices: { invoices: [adminInvoice()], next_before: null },
        get_stats: stats(),
      };
      return toolResult(results[name]);
    });
    const api = new PayApi(caller);
    expect(await api.getInfo()).toEqual(info());
    expect(await api.createInvoice({ amount_sat: 50_000, memo: 'table 4' })).toEqual(invoice());
    expect((await api.getInvoice(invoice().id)).status).toBe('confirmed');
    expect((await api.listInvoices({ status: 'pending', limit: 10 })).invoices).toHaveLength(1);
    expect((await api.listInvoices()).next_before).toBeNull();
    expect(await api.getStats()).toEqual(stats());
    expect(caller.mock.calls.map((c) => c)).toEqual([
      ['get_info', {}],
      ['create_invoice', { amount_sat: 50_000, memo: 'table 4' }],
      ['get_invoice', { id: invoice().id }],
      ['list_invoices', { status: 'pending', limit: 10 }],
      ['list_invoices', {}],
      ['get_stats', {}],
    ]);
  });

  it('calls the invoice-key tools and books an invoice to a key', async () => {
    const list = invoiceKeyList([invoiceKey(), shopKey({ archived_at: 1_700_000_000 })]);
    const caller = vi.fn(async (name: string) => {
      const results: Record<string, unknown> = {
        list_invoice_keys: list,
        add_invoice_key: list,
        update_invoice_key: list,
        archive_invoice_key: list,
        restore_invoice_key: list,
        create_invoice: invoice(),
        list_invoices: { invoices: [adminInvoice({ key: 'shop' })], next_before: null },
        get_payment_series: series(),
      };
      return toolResult(results[name]);
    });
    const api = new PayApi(caller);
    expect(await api.listInvoiceKeys()).toEqual(list);
    await api.listInvoiceKeys(1_700_000_000);
    await api.addInvoiceKey({ id: 'shop', label: 'Shop', copy_from: '' });
    await api.updateInvoiceKey('shop', { label: 'Shop 2', announce: true });
    await api.archiveInvoiceKey('shop');
    await api.restoreInvoiceKey('shop');
    await api.restoreInvoiceKey('shop', 'invoices');
    await api.createInvoice({ amount_sat: 50_000, key: 'shop' });
    expect((await api.listInvoices({ key: 'shop', with_key: true })).invoices[0].key).toBe('shop');
    await api.getSeries('week', 'shop');
    expect(caller.mock.calls).toEqual([
      ['list_invoice_keys', {}],
      ['list_invoice_keys', { since: 1_700_000_000 }],
      ['add_invoice_key', { id: 'shop', label: 'Shop', copy_from: '' }],
      ['update_invoice_key', { label: 'Shop 2', announce: true, id: 'shop' }],
      ['archive_invoice_key', { id: 'shop' }],
      ['restore_invoice_key', { id: 'shop' }],
      ['restore_invoice_key', { id: 'shop', copy_from: 'invoices' }],
      ['create_invoice', { amount_sat: 50_000, key: 'shop' }],
      ['list_invoices', { key: 'shop', with_key: true }],
      ['get_payment_series', { range: 'week', key: 'shop' }],
    ]);
  });

  it('calls the shield tools with exactly their arguments', async () => {
    const caller = vi.fn(async () => toolResult(shieldUp()));
    const api = new PayApi(caller);
    expect(await api.getShield()).toEqual(shieldUp());
    await api.updateShield({ settings: { mode: 'always', puzzles: ['odd'] } });
    await api.updateShield({ hold: { up: false, for_secs: 3600 } });
    await api.updateShield({ release_hold: true });
    await api.updateAddressPool({ enabled: true, size: 20, acknowledge: POOL_ACK });
    await api.updateAddressPool({ enabled: false });
    expect(caller.mock.calls).toEqual([
      ['get_shield', {}],
      ['update_shield', { settings: { mode: 'always', puzzles: ['odd'] } }],
      ['update_shield', { hold: { up: false, for_secs: 3600 } }],
      ['update_shield', { release_hold: true }],
      ['update_address_pool', { enabled: true, size: 20, acknowledge: 'addresses-are-public' }],
      ['update_address_pool', { enabled: false }],
    ]);
  });

  it('rejects a shield view with unexpected or malformed fields', async () => {
    const view = shieldView();
    const bad: unknown[] = [
      { ...view, extra: 1 },
      { ...view, status: { ...view.status, state: 'panicking' } },
      { ...view, status: { ...view.status, signals: { ...view.status.signals, unpaid_share: 96 } } },
      { ...view, status: { ...view.status, series: [{ at: 1, attempts: -1, admitted: 0 }] } },
      { ...view, settings: { ...view.settings, puzzles: ['riddle'] } },
      { ...view, pool: { ...view.pool, secret: 'x' } },
    ];
    for (const raw of bad) await expect(new PayApi(async () => toolResult(raw)).getShield()).rejects.toMatchObject({ code: 'bad_response' });
    // Numbers are bounded by their types, not by today's policy.
    const wide = { ...view, settings: { ...view.settings, work_bits: 40 }, status: { ...view.status, level: 30, series: Array.from({ length: 400 }, (_, i) => ({ at: i * 60, attempts: 1, admitted: 0 })) } };
    expect((await new PayApi(async () => toolResult(wide)).getShield()).settings.work_bits).toBe(40);
  });

  it('asks for the gap limit and checks what comes back', async () => {
    const gap = { addresses_created: 412, paid_addresses: 57, last_paid_index: 398, gap_limit_needed: 38 };
    const caller = vi.fn(async () => toolResult(gap));
    expect(await new PayApi(caller).getAddressGap()).toEqual(gap);
    expect(caller.mock.calls).toEqual([['get_address_gap', {}]]);
    const none = { ...gap, paid_addresses: 0, last_paid_index: null, gap_limit_needed: 413 };
    expect(await new PayApi(async () => toolResult(none)).getAddressGap()).toEqual(none);
    for (const raw of [{ ...gap, extra: 1 }, { ...gap, gap_limit_needed: -1 }, { ...gap, last_paid_index: '398' }, { addresses_created: 1 }]) {
      await expect(new PayApi(async () => toolResult(raw)).getAddressGap()).rejects.toMatchObject({ code: 'bad_response' });
    }
  });

  it('calls the recycling tools with exactly their arguments and checks what comes back', async () => {
    const view = recyclingView({ counts: { handed_out: 3, queued: 2 } });
    const story = addressStory([storyInvoice(), storyInvoice({ id: 'f'.repeat(32), status: 'pending', recycled_from: 'e'.repeat(32) })], { rule: 'spam', checked_at: null, dropped: false });
    const caller = vi.fn(async (name: string) => toolResult(name === 'get_address_story' ? story : view));
    const api = new PayApi(caller);
    expect(await api.getAddressRecycling()).toEqual(view);
    await api.updateAddressRecycling({ spam: false });
    await api.updateAddressRecycling({ unpaid: true, acknowledge: RECYCLE_UNPAID_ACK });
    expect(await api.getAddressStory(214)).toEqual(story);
    expect(caller.mock.calls).toEqual([
      ['get_address_recycling', {}],
      ['update_address_recycling', { spam: false }],
      ['update_address_recycling', { unpaid: true, acknowledge: 'late-payments-may-count-for-later-orders' }],
      ['get_address_story', { index: 214 }],
    ]);
    for (const raw of [{ ...view, extra: 1 }, { ...view, counts: { ...view.counts, handed_out: -1 } }, { ...view, settings: { ...view.settings, spam: 'yes' } }]) {
      await expect(new PayApi(async () => toolResult(raw)).getAddressRecycling()).rejects.toMatchObject({ code: 'bad_response' });
    }
    for (const raw of [{ ...story, extra: 1 }, { ...story, invoices: [{ ...storyInvoice(), status: 'lost' }] }, { invoices: [] }]) {
      await expect(new PayApi(async () => toolResult(raw)).getAddressStory(1)).rejects.toMatchObject({ code: 'bad_response' });
    }
  });

  it('rejects an invoice-key list with unexpected fields', async () => {
    const leaky = new PayApi(async () => toolResult(invoiceKeyList([{ ...invoiceKey(), secret: 'x' } as never])));
    await expect(leaky.listInvoiceKeys()).rejects.toMatchObject({ code: 'bad_response' });
    const badKey = new PayApi(async () => toolResult(invoiceKeyList([invoiceKey({ pubkey: 'nope' })])));
    await expect(badKey.listInvoiceKeys()).rejects.toMatchObject({ code: 'bad_response' });
    // A key the service has not loaded yet has an empty public key.
    const unloaded = new PayApi(async () => toolResult(invoiceKeyList([invoiceKey({ pubkey: '' })])));
    expect((await unloaded.listInvoiceKeys()).keys[0].pubkey).toBe('');
  });

  it('rejects responses that do not match the schema', async () => {
    for (const raw of [toolResult({ ...invoice(), evil: true }), toolResult(undefined), {}, null, 'text']) {
      const api = new PayApi(async () => raw);
      await expect(api.getInvoice(invoice().id)).rejects.toMatchObject({ code: 'bad_response' });
    }
  });

  it('rejects an answer about a different invoice or amount', async () => {
    const api = new PayApi(async () => toolResult(invoice()));
    await expect(api.getInvoice('f'.repeat(32))).rejects.toMatchObject({ code: 'bad_response' });
    await expect(api.createInvoice({ amount_sat: 49_999 })).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('reports tool-level errors as invalid parameters', async () => {
    const api = new PayApi(async () => ({ isError: true, content: [{ type: 'text', text: 'unknown field' }] }));
    await expect(api.createInvoice({ amount_sat: 1 })).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('maps thrown errors to stable codes', async () => {
    const thrown = (e: unknown) => new PayApi(async () => Promise.reject(e)).getStats();
    await expect(thrown({ code: -32001, data: { code: 'unauthorized' } })).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(thrown({ data: { code: 'made_up' } })).rejects.toMatchObject({ code: 'network' });
    await expect(thrown({ data: { code: 7 } })).rejects.toMatchObject({ code: 'network' });
    await expect(thrown(new Error('socket closed'))).rejects.toMatchObject({ code: 'network' });
    await expect(thrown(null)).rejects.toMatchObject({ code: 'network' });
    await expect(thrown(new PowError('too slow'))).rejects.toMatchObject({
      code: 'pow_failed',
      message: 'Could not compute the proof of work. (too slow)',
    });
  });
});

describe('ApiError', () => {
  it('carries a readable message and passes through unchanged', () => {
    const e = new ApiError('rate_limited');
    expect(e.message).toContain('Too many requests');
    expect(e.name).toBe('ApiError');
    expect(toApiError(e)).toBe(e);
    expect(new ApiError('network', 'relay down').message).toBe('Could not reach the service. (relay down)');
  });
});

describe('connect', () => {
  const create = { kind: CTXVM_KIND, tags: [], created_at: 1_700_000_000, content: JSON.stringify({ method: 'tools/call', params: { name: 'create_invoice' } }) };

  beforeEach(() => {
    mocks.transports.length = 0;
    mocks.connect.mockReset().mockResolvedValue(undefined);
    mocks.close.mockReset().mockResolvedValue(undefined);
    mocks.callTool.mockReset();
  });

  it('opens an encrypted session and mines work for the public', async () => {
    mocks.callTool.mockResolvedValue(toolResult(info({ pow_bits: 6 })));
    const signer = new PrivateKeySigner();
    const session = await connect(signer, config, { batch: 64 }, undefined, activity);
    expect(session.pubkey).toBe(await signer.getPublicKey());
    expect(session.info.pow_bits).toBe(6);
    expect(mocks.callTool).toHaveBeenCalledWith({ name: 'get_info', arguments: {} });

    const options = mocks.transports[0].options as {
      signer: PrivateKeySigner;
      relayHandler: { getRelayUrls(): string[] };
      serverPubkey: string;
      encryptionMode: string;
    };
    // The relays are watched for the status bar.
    expect(options.relayHandler.getRelayUrls()).toEqual(config.relays);
    expect(options.serverPubkey).toBe(PUBKEY);
    expect(options.encryptionMode).toBe('required');
    const signed = await options.signer.signEvent(create as never);
    expect(signed.tags.some((t) => t[0] === 'nonce' && t[2] === '6')).toBe(true);

    // Each call shows as waiting until it is answered.
    let answer: (v: unknown) => void = () => undefined;
    mocks.callTool.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const pending = session.api.getInfo();
    expect(activity.calls.map((c) => c.tool)).toEqual(['get_info']);
    answer(toolResult(info()));
    await pending;
    expect(activity.calls).toEqual([]);

    await session.close();
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('probes both keys with a throwaway key and closes the sessions', async () => {
    mocks.callTool.mockResolvedValue(toolResult(info()));
    await probeService(config);
    expect(mocks.callTool).toHaveBeenCalledWith({ name: 'get_info', arguments: {} });
    // Not watched unless asked: a probe is not shown in the status bar.
    const asked = mocks.transports.map((t) => (t.options as { serverPubkey: string }).serverPubkey);
    expect(asked).toEqual([config.serverPubkey, config.adminPubkey]);
    expect((mocks.transports[0].options as { relayHandler: { getRelayUrls(): string[] } }).relayHandler.getRelayUrls()).toEqual(config.relays);
    expect(mocks.close).toHaveBeenCalledTimes(2);
  });

  it('counts the service online when either key answers, a refusal included', async () => {
    const silentPublic = (answer: () => Promise<never> | ReturnType<typeof session>) =>
      vi.fn((_signer: unknown, target: { serverPubkey: string }) =>
        target.serverPubkey === config.serverPubkey ? Promise.reject(new ApiError('timeout')) : answer(),
      );
    const session = () => Promise.resolve({ close: vi.fn().mockResolvedValue(undefined) });
    // Only the administration key answers (its own relays, a direct one).
    await expect(probeService(config, silentPublic(session) as never)).resolves.toBeUndefined();
    // It refuses a throwaway key: still an answer.
    await expect(probeService(config, silentPublic(() => Promise.reject(new ApiError('unauthorized'))) as never)).resolves.toBeUndefined();
  });

  it('counts the service offline only when neither key answers', async () => {
    await expect(probeService(config, vi.fn().mockRejectedValue(new ApiError('timeout')))).rejects.toMatchObject({ code: 'timeout' });
    await expect(probeService(config, vi.fn().mockRejectedValue(new ApiError('network')))).rejects.toMatchObject({ code: 'network' });
    await expect(probeService(config, vi.fn().mockRejectedValue(new Error('no answer')))).rejects.toThrow('no answer');
  });

  it('does not mine for operators', async () => {
    mocks.callTool.mockResolvedValue(toolResult(info({ is_admin: true, pow_bits: 20 })));
    await connect(new PrivateKeySigner(), config);
    const options = mocks.transports[0].options as { signer: PrivateKeySigner };
    const signed = await options.signer.signEvent(create as never);
    expect(signed.tags.some((t) => t[0] === 'nonce')).toBe(false);
  });

  it('closes the client and reports a typed error when connecting fails', async () => {
    mocks.connect.mockRejectedValue(new Error('no relay'));
    await expect(connect(new PrivateKeySigner(), config)).rejects.toMatchObject({ code: 'network' });
    expect(mocks.close).toHaveBeenCalledTimes(1);

    // A failing close must not mask the original problem.
    mocks.connect.mockResolvedValue(undefined);
    mocks.callTool.mockResolvedValue(toolResult({ nonsense: true }));
    mocks.close.mockRejectedValue(new Error('already closed'));
    await expect(connect(new PrivateKeySigner(), config)).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('gives up with a timeout when the service never answers', async () => {
    mocks.close.mockReset().mockResolvedValue(undefined);
    mocks.connect.mockReturnValue(new Promise(() => undefined));
    await expect(connect(new PrivateKeySigner(), config, {}, 10)).rejects.toMatchObject({
      code: 'timeout',
      message: expect.stringContaining('did not answer'),
    });
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});

describe('withTimeout', () => {
  it('passes the result through when the work finishes first', async () => {
    expect(await withTimeout(Promise.resolve(7), 1000)).toBe(7);
  });
});
