// Address recycling in a real browser against a private service: a guest's
// invoice made while the shield is up expires unpaid, its address goes to the
// next invoice, and the Overview, the Settings card, the turn-on dialog and the
// drop detail say so. It runs on a random account key, so no address has
// history. Requires `just up` (relay and Electrum) and a service
// binary built with the test-only `e2e-answers` feature, as the shield e2e
// does. Set PROOF_DIR to also write screenshots there, light and dark.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, secretKeySigner } from '@deadhop/client';
import { HDKey } from '@scure/bip32';
import puppeteer, { type Browser, type ElementHandle, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverBinary, startPoolStack, type PoolStack } from './pool-stack';

const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const binary = serverBinary();
const proofs = process.env.PROOF_DIR;

const hasText = (page: Page, text: string, timeout = 90_000) =>
  page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t), { timeout }, text.toLowerCase());
const button = async (page: Page, name: string) => (await page.waitForSelector(`::-p-xpath(//button[normalize-space()="${name}"])`))!.click();
const dark = (page: Page, on: boolean) => page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }]);

type Recycling = { counts: { handed_out: number; queued: number; armed: number; dropped: number } };
type Listed = { invoices: { id: string; index: number; address: string }[] };

describe.skipIf(!existsSync(chrome) || binary === null)('address recycling in a real browser', () => {
  let stack: PoolStack;
  let browser: Browser;
  let page: Page;
  let guestAddress = '';
  const problems: string[] = [];

  /** One element, light then dark. */
  async function both(p: Page, name: string, target: () => Promise<ElementHandle | null>) {
    if (!proofs) return;
    mkdirSync(proofs, { recursive: true });
    for (const on of [false, true]) {
      await dark(p, on);
      await new Promise((r) => setTimeout(r, 500));
      await (await target())!.screenshot({ path: join(proofs, `${name}-${on ? 'dark' : 'light'}.png`) as `${string}.png` });
    }
    await dark(p, false);
  }

  async function operator<T>(tool: string, args: Record<string, unknown>): Promise<T> {
    const session = await connect(secretKeySigner(stack.nsec), { serverPubkey: stack.adminPubkey, relays: ['ws://127.0.0.1:7777'] });
    const anything = { safeParse: (data: unknown) => ({ success: true as const, data }) };
    try {
      return (await session.api.call(tool, args, anything as never)) as T;
    } finally {
      await session.close();
    }
  }
  const answer = () => readFileSync(join(stack.dataDir, 'e2e-last-answer'), 'utf8').trim();

  beforeAll(async () => {
    // A new account of its own: the shared dev key's first addresses are paid on
    // this chain, and an address with any history is never recycled.
    const account = HDKey.fromMasterSeed(randomBytes(32), { private: 0x04358394, public: 0x043587cf }).derive("m/84'/1'/0'");
    // A 10-second late grace and the shortest expiry, so an address can come back within the test.
    stack = await startPoolStack(binary!, {
      DEADHOP_XPUB: account.publicExtendedKey,
      DEADHOP_LATE_GRACE_SECS: '10',
      DEADHOP_DEFAULT_EXPIRY_SECS: '60',
      DEADHOP_POW_BITS: '8',
    });
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1280, height: 1000, deviceScaleFactor: 2 } });
    page = await browser.newPage();
    page.on('pageerror', (e) => problems.push(`pageerror: ${(e as Error).message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Creating a worker from 'blob:.*Content Security Policy/s.test(m.text())) problems.push(`console: ${m.text()}`);
    });
    page.on('dialog', (d) => void d.accept());
  }, 180_000);

  afterAll(async () => {
    await browser?.close();
    await stack?.stop();
  });

  it('gives the address of a guest invoice made under the shield to the next invoice once it expires unpaid', async () => {
    await operator('update_shield', { settings: { puzzles: ['characters'], random: false }, hold: { up: true, for_secs: 3600 } });
    const context = await browser.createBrowserContext();
    const guest = await context.newPage();
    try {
      await guest.goto(stack.url);
      await button(guest, 'Continue as guest');
      await guest.waitForSelector('#amount');
      await guest.type('#amount', '18000');
      await button(guest, 'Create invoice');
      await guest.waitForSelector('.check[data-phase="challenge"]', { timeout: 60_000 });
      await guest.type('.check-answer input', answer().toLowerCase());
      await (await guest.waitForSelector('.check-answer button[type="submit"]'))!.click();
      await hasText(guest, 'bcrt1');
    } finally {
      await context.close();
    }
    const listed = await operator<Listed>('list_invoices', {});
    expect(listed.invoices).toHaveLength(1);
    guestAddress = listed.invoices[0].address;

    // It expires after a minute; after the grace, the poller queues it and finds it unpaid.
    let recycling: Recycling | null = null;
    for (let i = 0; i < 90; i++) {
      recycling = await operator<Recycling>('get_address_recycling', {});
      if (recycling.counts.armed > 0) break;
      await new Promise((r) => setTimeout(r, 2_000));
    }
    expect(recycling!.counts, JSON.stringify(recycling)).toMatchObject({ armed: 1, dropped: 0 });

    const next = await operator<{ address: string }>('create_invoice', { amount_sat: 25_000, memo: 'after the flood' });
    expect(next.address).toBe(guestAddress);
    expect((await operator<Recycling>('get_address_recycling', {})).counts.handed_out).toBe(1);
  }, 360_000);

  it('says so on the Overview', async () => {
    await page.goto(stack.url);
    await page.waitForSelector('#secret');
    await page.type('#secret', stack.nsec);
    await button(page, 'Sign in');
    await hasText(page, 'Addresses created');
    await hasText(page, '1 handed out again, never paid');
    await both(page, 'recycle-overview', () => page.$('::-p-xpath(//span[@class="lbl" and normalize-space()="Addresses created"]/ancestor::section[1])'));
  }, 120_000);

  it('shows the card in Settings, and asks before recycling every unpaid address', async () => {
    await button(page, 'Settings');
    await page.waitForSelector('section.recycle-card');
    await hasText(page, 'So far: 1 handed out again');
    await both(page, 'recycle-settings', () => page.$('section.recycle-card'));
    await button(page, 'Turn on…');
    const dialog = await page.waitForSelector('dialog.recycle-dialog[open]');
    const go = () => page.$eval('::-p-xpath(//button[normalize-space()="Recycle unpaid addresses"])', (b) => (b as HTMLButtonElement).disabled);
    expect(await go()).toBe(true);
    await (await page.$('dialog.recycle-dialog input[type="checkbox"]'))!.click();
    expect(await go()).toBe(false);
    await both(page, 'recycle-dialog', async () => dialog);
    await button(page, 'Keep it off');
    await page.waitForFunction(() => document.querySelector('dialog.recycle-dialog') === null);
  }, 120_000);

  it('names the earlier invoice in the drop detail', async () => {
    await button(page, 'Invoices');
    const note = await page.waitForSelector('aside.drop-detail .recycled-note', { timeout: 60_000 });
    expect(await note!.evaluate((n) => n.textContent)).toContain('An earlier invoice had it first');
    await both(page, 'recycle-drop', () => page.$('aside.drop-detail'));
  }, 120_000);

  it('raised no errors in the page', () => {
    expect(problems).toEqual([]);
  });
});
