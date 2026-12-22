import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplesauceRelayPool, PrivateKeySigner } from '@contextvm/sdk';
import { ApiError, PayApi, connect, toApiError, withTimeout } from './api.ts';
import { CTXVM_KIND, PowError, PowTimeoutError } from './pow.ts';
import { InvoiceSchema } from './schemas.ts';
import { PUBKEY, info, invoice, toolResult } from './test-helpers.ts';
import { CHALLENGE_TOKEN, capacityError, challenge } from '../../shared/test/challenge.ts';

const mocks = vi.hoisted(() => ({
  transports: [] as Array<{ options: Record<string, unknown> }>,
  clients: [] as Array<{ info: Record<string, unknown> }>,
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
    constructor(readonly info: Record<string, unknown>) {
      mocks.clients.push(this);
    }
    connect = mocks.connect;
    callTool = mocks.callTool;
    close = mocks.close;
  },
}));

const config = { serverPubkey: PUBKEY, relays: ['ws://127.0.0.1:7777'] };

describe('PayApi', () => {
  it('calls each tool with its arguments and validates the result', async () => {
    const caller = vi.fn(async (name: string) => {
      const results: Record<string, unknown> = {
        get_info: info(),
        create_invoice: invoice(),
        get_invoice: invoice({ status: 'confirmed' }),
      };
      return toolResult(results[name]);
    });
    const api = new PayApi(caller);
    expect(await api.getInfo()).toEqual(info());
    expect(await api.createInvoice({ amount_sat: 50_000, memo: 'table 4' })).toEqual(invoice());
    expect((await api.getInvoice(invoice().id)).status).toBe('confirmed');
    expect(await api.call('get_invoice', { id: invoice().id }, InvoiceSchema)).toMatchObject({ status: 'confirmed' });
    // A longer wait is passed on only when one is asked for.
    await api.call('get_invoice', { id: invoice().id }, InvoiceSchema, 120_000);
    expect(caller.mock.calls.map((c) => c)).toEqual([
      ['get_info', {}],
      ['create_invoice', { amount_sat: 50_000, memo: 'table 4' }],
      ['get_invoice', { id: invoice().id }],
      ['get_invoice', { id: invoice().id }],
      ['get_invoice', { id: invoice().id }, 120_000],
    ]);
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
    const thrown = (e: unknown) => new PayApi(async () => Promise.reject(e)).getInfo();
    await expect(thrown({ code: -32001, data: { code: 'unauthorized' } })).rejects.toMatchObject({ code: 'unauthorized' });
    // A refused request says why, in the service's words, without the protocol's prefixes.
    const why = "relay 'ws://x.example' must use wss:// on mainnet";
    await expect(thrown({ message: `MCP error -32602: invalid parameters: ${why}`, data: { code: 'invalid_params' } })).rejects.toMatchObject({
      code: 'invalid_params',
      message: `The service rejected the request as invalid. (${why})`,
    });
    await expect(thrown({ message: 'MCP error -32602: invalid parameters: ', data: { code: 'invalid_params' } })).rejects.toMatchObject({
      message: 'The service rejected the request as invalid.',
    });
    await expect(thrown({ data: { code: 'invalid_params' } })).rejects.toMatchObject({ message: 'The service rejected the request as invalid.' });
    await expect(thrown({ message: 'x'.repeat(500), data: { code: 'invalid_params' } })).rejects.toMatchObject({
      message: expect.stringMatching(/^The service rejected the request as invalid\. \(x{300}\)$/),
    });
    // Other codes keep their fixed text: nothing else the service says is shown.
    await expect(thrown({ message: 'MCP error -32001: secret detail', data: { code: 'unauthorized' } })).rejects.toMatchObject({
      message: 'This key is not allowed to do that.',
    });
    await expect(thrown({ data: { code: 'made_up' } })).rejects.toMatchObject({ code: 'network' });
    await expect(thrown({ data: { code: 7 } })).rejects.toMatchObject({ code: 'network' });
    await expect(thrown(new Error('socket closed'))).rejects.toMatchObject({ code: 'network' });
    await expect(thrown(null)).rejects.toMatchObject({ code: 'network' });
    await expect(thrown(new PowError('too slow'))).rejects.toMatchObject({
      code: 'pow_failed',
      message: 'Could not compute the proof of work. (too slow)',
    });
    // Too slow a device is told apart from a miner that does not work.
    await expect(thrown(new PowTimeoutError())).rejects.toMatchObject({
      code: 'pow_timeout',
      message: 'This device could not finish the proof of work in time. Try again.',
    });
  });
});

describe('spam checks', () => {
  it('carries a well-formed check on a capacity error, with the usual message', () => {
    const e = toApiError(capacityError());
    expect(e.code).toBe('capacity');
    expect(e.message).toBe('The service is busy. Try again later.');
    expect(e.challenge).toEqual(challenge());
  });

  it('ignores a malformed check, or a check on another error', () => {
    for (const c of [null, 'x', { ...challenge(), v: 2 }, { ...challenge(), token: 'short' }, { ...challenge(), extra: 1 }]) {
      const e = toApiError(capacityError(c));
      expect(e.code).toBe('capacity');
      expect(e.challenge).toBeUndefined();
    }
    expect(toApiError({ data: { code: 'capacity' } }).challenge).toBeUndefined();
    expect(toApiError({ data: { code: 'rate_limited', challenge: challenge() } }).challenge).toBeUndefined();
    expect(new ApiError('capacity')).not.toHaveProperty('challenge', expect.anything());
  });

  it('sends the answer with the same request', async () => {
    const caller = vi.fn(async () => toolResult(invoice()));
    const answer = { token: CHALLENGE_TOKEN, nonce: '2', answer: 'ABCDE' };
    await new PayApi(caller).createInvoice({ amount_sat: 50_000, challenge: answer });
    expect(caller).toHaveBeenCalledWith('create_invoice', { amount_sat: 50_000, challenge: answer });
    const refused = new PayApi(async () => Promise.reject(capacityError()));
    await expect(refused.createInvoice({ amount_sat: 1 })).rejects.toMatchObject({ code: 'capacity', challenge: challenge() });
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
    mocks.clients.length = 0;
    mocks.connect.mockReset().mockResolvedValue(undefined);
    mocks.close.mockReset().mockResolvedValue(undefined);
    mocks.callTool.mockReset();
  });

  it('opens an encrypted session and mines work for the public', async () => {
    mocks.callTool.mockResolvedValue(toolResult(info({ pow_bits: 6 })));
    const signer = new PrivateKeySigner();
    const session = await connect(signer, config, { mining: { batch: 64 }, clientName: 'shop' });
    expect(session.pubkey).toBe(await signer.getPublicKey());
    expect(session.info.pow_bits).toBe(6);
    expect(mocks.callTool).toHaveBeenCalledWith({ name: 'get_info', arguments: {} });
    expect(mocks.clients[0].info).toMatchObject({ name: 'shop' });

    const options = mocks.transports[0].options as {
      signer: PrivateKeySigner;
      relayHandler: { getRelayUrls(): string[] };
      serverPubkey: string;
      encryptionMode: string;
      giftWrapMode: string;
    };
    // A relay pool that answers NIP-42 AUTH, on the configured relays.
    expect(options.relayHandler).toBeInstanceOf(ApplesauceRelayPool);
    expect(options.relayHandler.getRelayUrls()).toEqual(config.relays);
    expect(options.serverPubkey).toBe(PUBKEY);
    expect(options.encryptionMode).toBe('required');
    expect(options.giftWrapMode).toBe('ephemeral');
    const signed = await options.signer.signEvent(create as never);
    expect(signed.tags.some((t) => t[0] === 'nonce' && t[2] === '6')).toBe(true);

    // The raw caller reaches the same connection.
    await session.callTool('get_info', {});
    expect(mocks.callTool).toHaveBeenLastCalledWith({ name: 'get_info', arguments: {} });
    await session.callTool('get_info', {}, 120_000);
    expect(mocks.callTool).toHaveBeenLastCalledWith({ name: 'get_info', arguments: {} }, undefined, { timeout: 120_000 });
    await session.close();
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('does not mine for operators', async () => {
    mocks.callTool.mockResolvedValue(toolResult(info({ is_admin: true, pow_bits: 20 })));
    await connect(new PrivateKeySigner(), config);
    expect(mocks.clients[0].info).toMatchObject({ name: 'deadhop-client' });
    const options = mocks.transports[0].options as { signer: PrivateKeySigner };
    const signed = await options.signer.signEvent(create as never);
    expect(signed.tags.some((t) => t[0] === 'nonce')).toBe(false);
  });

  it('reports activity from the signer and the relays when asked', async () => {
    mocks.callTool.mockResolvedValue(toolResult(info()));
    const seen: string[] = [];
    await connect(new PrivateKeySigner(), config, { onActivity: (e) => seen.push(e.type === 'receive' ? e.type : `${e.type} ${e.step}`) });
    const options = mocks.transports[0].options as { signer: PrivateKeySigner; relayHandler: { getRelayUrls(): string[] } };
    // Its own relay pool, watched, on the same relays.
    expect(options.relayHandler.getRelayUrls()).toEqual(config.relays);
    await options.signer.signEvent(create as never);
    expect(seen).toEqual(['start sign', 'end sign']);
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
    mocks.connect.mockReturnValue(new Promise(() => undefined));
    await expect(connect(new PrivateKeySigner(), config, { timeoutMs: 10 })).rejects.toMatchObject({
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
