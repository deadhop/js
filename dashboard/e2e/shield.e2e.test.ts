// The spam shield in a real browser against a private service: the Overview
// card calm (and the gap limit line), held up from the shield page, a guest passing the check on the
// create page, the Abuse protection settings, and the address-reuse dialog.
// Requires `just up` (relay and Electrum) and a service binary built with the
// test-only `e2e-answers` feature (`DEADHOP_E2E_ANSWERS=1 just server` builds
// one), which writes each puzzle's answer to the data directory. Set PROOF_DIR
// to also write screenshots there, light and dark.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, secretKeySigner } from '@deadhop/client';
import puppeteer, { type Browser, type BrowserContext, type ElementHandle, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverBinary, startPoolStack, type PoolStack } from './pool-stack';

const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const binary = serverBinary();
const proofs = process.env.PROOF_DIR;

const hasText = (page: Page, text: string, timeout = 90_000) =>
  page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t), { timeout }, text.toLowerCase());

async function click(page: Page, selector: string) {
  const handle = await page.waitForSelector(selector);
  await handle!.click();
}
const button = (page: Page, name: string) => click(page, `::-p-xpath(//button[normalize-space()="${name}"])`);
const dark = (page: Page, on: boolean) => page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }]);

describe.skipIf(!existsSync(chrome) || binary === null)('the spam shield in a real browser', () => {
  let stack: PoolStack;
  let browser: Browser;
  let page: Page;
  const problems: string[] = [];
  const watch = (p: Page) => {
    p.on('pageerror', (e) => problems.push(`pageerror: ${(e as Error).message}`));
    p.on('console', (m) => {
      // The dashboard's policy (script-src 'self') forbids Blob workers, so a
      // check's work runs on the main thread: the browser's refusal is expected.
      if (m.type() === 'error' && !/Creating a worker from 'blob:.*Content Security Policy/s.test(m.text())) problems.push(`console: ${m.text()}`);
    });
  };

  /** Screenshot a page (the top 1000 px, or all of it) or one element. */
  async function shot(p: Page, name: string, target?: ElementHandle | null | 'full') {
    if (!proofs) return;
    mkdirSync(proofs, { recursive: true });
    await new Promise((r) => setTimeout(r, 400));
    const path = join(proofs, `${name}.png`) as `${string}.png`;
    if (target) {
      // A viewport as tall as the page keeps the fixed status bar and the
      // sticky save bar at its foot, off the part being shot.
      const height = await p.evaluate(() => document.documentElement.scrollHeight);
      await p.setViewport({ width: 1280, height, deviceScaleFactor: 2 });
      await new Promise((r) => setTimeout(r, 300));
      if (target === 'full') await p.screenshot({ path });
      else await target.screenshot({ path });
      await p.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 2 });
    } else await p.screenshot({ path, clip: { x: 0, y: 0, width: 1280, height: 1000 } });
  }
  /** The same screenshot in light, then dark. */
  async function both(p: Page, name: string, target?: (() => Promise<ElementHandle | null>) | 'full') {
    for (const on of [false, true]) {
      await dark(p, on);
      await shot(p, `${name}-${on ? 'dark' : 'light'}`, typeof target === 'function' ? await target() : target);
    }
    await dark(p, false);
  }

  /** Call an operator tool over the administration key, as the dashboard does. */
  async function operator(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const session = await connect(secretKeySigner(stack.nsec), { serverPubkey: stack.adminPubkey, relays: ['ws://127.0.0.1:7777'] });
    const anything = { safeParse: (data: unknown) => ({ success: true as const, data }) };
    try {
      return await session.api.call(tool, args, anything as never);
    } finally {
      await session.close();
    }
  }
  const answer = () => readFileSync(join(stack.dataDir, 'e2e-last-answer'), 'utf8').trim();
  const go = async (p: Page, hash: string) => {
    await p.evaluate((h) => (location.hash = h), hash);
  };

  beforeAll(async () => {
    stack = await startPoolStack(binary!);
    browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1280, height: 1000, deviceScaleFactor: 2 } });
    page = await browser.newPage();
    watch(page);
    page.on('dialog', (d) => void d.accept());
  }, 180_000);

  afterAll(async () => {
    await browser?.close();
    await stack?.stop();
  });

  it('signs the operator in, and the Overview shows the shield calm', async () => {
    await page.goto(stack.url);
    await page.waitForSelector('#secret');
    await page.type('#secret', stack.nsec);
    await button(page, 'Sign in');
    await hasText(page, 'Addresses created');
    await page.waitForSelector('section.shield-card.calm');
    await hasText(page, 'never reused');
    // A new service has handed out no address yet: the usual gap limit is enough.
    await hasText(page, 'wallet gap limit: 20 is enough');
    await both(page, '01-overview-calm');
    await both(page, '02-shield-card-calm', () => page.$('section.shield-card'));
  }, 180_000);

  it('holds the shield up from its page', async () => {
    // Only the characters puzzle, so the answer file is what a person types.
    await operator('update_shield', { settings: { puzzles: ['characters'], random: false } });
    await go(page, '#/shield');
    await hasText(page, 'Calm.');
    await shot(page, '03-shield-page-calm', 'full');
    await click(page, '::-p-xpath(//button[starts-with(normalize-space(), "Keep up for 24 hours")])');
    await hasText(page, 'Kept up for 24 hours.');
    await hasText(page, 'Up, and why.');
  }, 120_000);

  it('takes a guest through the check on the create page', async () => {
    const guestContext: BrowserContext = await browser.createBrowserContext();
    const guest = await guestContext.newPage();
    watch(guest);
    try {
      await guest.goto(stack.url);
      await button(guest, 'Continue as guest');
      await guest.waitForSelector('#amount');
      await guest.type('#amount', '5000');
      await guest.type('#memo', 'shield e2e');
      await button(guest, 'Create invoice');
      await guest.waitForSelector('.check[data-phase="challenge"]', { timeout: 60_000 });
      await both(guest, '04-guest-check');
      // The check is the service answering: the status bar must not call it a failure.
      expect(await guest.evaluate(() => document.body.innerText)).not.toContain('Creating the invoice failed');
      // A wrong answer: a new picture, and the page says so.
      await guest.type('.check-answer input', 'AAAAA');
      await click(guest, '.check-answer button[type="submit"]');
      await guest.waitForSelector('.check p.warn[role="alert"]', { timeout: 60_000 });
      await shot(guest, '05-guest-check-retry-light');
      // The right one: the invoice.
      await guest.type('.check-answer input', answer().toLowerCase());
      await click(guest, '.check-answer button[type="submit"]');
      await guest.waitForFunction(() => document.querySelector('.check') === null, { timeout: 90_000 });
      await hasText(guest, 'bcrt1');
      await shot(guest, '06-guest-invoice-after-check-light');
    } finally {
      await guestContext.close();
    }
  }, 240_000);

  it('shows the shield up on the Overview and on its page, with what it counted', async () => {
    await go(page, '#/');
    await page.waitForSelector('section.shield-card.up', { timeout: 60_000 });
    await both(page, '07-overview-challenging');
    await both(page, '08-shield-card-challenging', () => page.$('section.shield-card'));
    await go(page, '#/shield');
    await hasText(page, 'Up, and why.');
    await hasText(page, 'What happens next');
    await both(page, '09-shield-page-up', 'full');
  }, 120_000);

  it('shows the Abuse protection settings', async () => {
    await go(page, '#/');
    await button(page, 'Settings');
    await page.waitForSelector('section.abuse');
    await hasText(page, 'Checks offered');
    await both(page, '10-settings-abuse-protection', () => page.$('section.abuse'));
  }, 120_000);

  it('asks for all four risks before reusing addresses, then shows them reused', async () => {
    await button(page, 'Reuse addresses…');
    const dialog = await page.waitForSelector('dialog.reuse-dialog[open]');
    const anyway = () => page.$eval('::-p-xpath(//button[normalize-space()="Reuse addresses anyway"])', (b) => (b as HTMLButtonElement).disabled);
    expect(await anyway()).toBe(true);
    await hasText(page, 'Tick all four to continue.');
    await both(page, '11-reuse-dialog-unticked', async () => dialog);
    const boxes = await page.$$('dialog.reuse-dialog .risk input[type="checkbox"]');
    expect(boxes).toHaveLength(4);
    for (const [i, b] of boxes.entries()) {
      await b.click();
      if (i < 3) expect(await anyway()).toBe(true);
    }
    expect(await anyway()).toBe(false);
    await hasText(page, 'addresses reused” badge');
    await both(page, '12-reuse-dialog-ticked', async () => dialog);
    await button(page, 'Reuse addresses anyway');
    await hasText(page, 'Addresses are reused now');
    await page.waitForSelector('section[aria-labelledby="s-pool"] .badge.fail');
    await both(page, '13-settings-addresses-reused', () => page.$('section[aria-labelledby="s-pool"]'));
    await button(page, 'Overview');
    await page.waitForSelector('.note-line.reused', { timeout: 60_000 });
    await both(page, '14-overview-addresses-reused', () => page.$('::-p-xpath(//span[contains(@class, "reused")]/ancestor::section[1])'));
  }, 180_000);

  it('raised no errors in the page', () => {
    expect(problems).toEqual([]);
  });
});
