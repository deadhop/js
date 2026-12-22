// Each framework's PayButton, built from the published files, in a real
// (headless) Chrome under a strict Content-Security-Policy, paying a real
// invoice on the local regtest stack. Requires `just up` and `just server`.
// Set CHROME_PATH to use a different Chromium-based browser.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, secretKeySigner } from '@deadhop/client';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
// This repository, and the stack directory containing it (the regtest stack,
// data/dev and the server and lnaddr builds): set DEADHOP_WORKSPACE when it is elsewhere.
const js = resolve(here, '../..');
const root = process.env.DEADHOP_WORKSPACE ?? resolve(js, '..');
// The regtest stack's compose file: deadhop/stack, a submodule of the workspace, or the
// workspace itself when the components were cloned into a deadhop/stack checkout.
const devStack = [resolve(root, 'stack/dev/docker-compose.yml'), resolve(root, 'dev/docker-compose.yml')].find((f) => existsSync(f)) ?? resolve(root, 'stack/dev/docker-compose.yml');
const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

function bitcoinCli(...args: string[]): string {
  return execFileSync(
    'docker',
    ['compose', '-f', devStack, 'exec', '-T', 'bitcoind', 'bitcoin-cli', '-regtest', '-rpcuser=deadhop', '-rpcpassword=deadhop-dev-only', ...args],
    { encoding: 'utf8' },
  ).trim();
}
const mine = (n: number) => bitcoinCli('generatetoaddress', String(n), bitcoinCli('-rpcwallet=miner', 'getnewaddress'));

describe.skipIf(!existsSync(chrome))('components in a real browser', () => {
  let server: Server;
  let browser: Browser;
  let base: string;
  const app = resolve(here, 'app');

  beforeAll(async () => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production' };
    execFileSync('node', ['build.mjs'], { cwd: app, stdio: 'inherit', env });
    copyFileSync(resolve(js, 'dashboard/public/config.json'), resolve(app, 'dist/config.json'));
    server = createServer((req, res) => {
      const path = join(app, 'dist', decodeURIComponent(new URL(req.url!, 'http://x').pathname));
      const file = path.endsWith('/') ? join(path, 'index.html') : path;
      if (!file.startsWith(join(app, 'dist')) || !existsSync(file)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const address = server.address() as { port: number };
    base = `http://127.0.0.1:${address.port}`;
    browser = await puppeteer.launch({ executablePath: chrome, headless: true });
    // These tests pay; they do not test the spam shield. After the other
    // suites' invoices the dev service (shield on auto, baseline 20 an hour)
    // sees spam and would check every request, so it is off until the
    // shield's own tests below.
    await operator('update_shield', { settings: { mode: 'never' } });
  });

  afterAll(async () => {
    await operator('update_shield', { reset: true }).catch(() => undefined);
    await browser?.close();
    await new Promise((done) => server?.close(() => done(undefined)));
  });

  /**
   * The framework pages forbid Blob workers (script-src 'self'), so the proof of
   * work runs on the main thread instead: the browser's refusal is expected.
   */
  const refusedWorker = (text: string) => /Creating a worker from 'blob:.*Content Security Policy/s.test(text);

  /** Open `path`, pay its PayButton's invoice and wait until it is confirmed. */
  async function payThrough(path: string, memo: string): Promise<{ page: Page; problems: string[] }> {
    const page: Page = await browser.newPage();
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${(e as Error).message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console: ${m.text()}`);
    });
    await page.goto(`${base}/${path}`);
    const button = await page.waitForSelector('button.deadhop-pay');
    expect(await button!.evaluate((b) => b.textContent)).toBe('Pay 5,000 sats');
    await button!.click();

    await page.waitForSelector('.deadhop-invoice[data-status="pending"]', { timeout: 60_000 });
    const address = await page.$eval('.deadhop-address', (el) => el.textContent!.trim());
    expect(address).toMatch(/^bcrt1q/);
    expect(await page.$eval('.deadhop-qr', (el) => el.getAttribute('href'))).toBe(`bitcoin:${address}?amount=0.00005000`);
    expect(await page.$eval('.deadhop-memo', (el) => el.textContent)).toContain(memo);
    // The stylesheet applied (and was allowed by the CSP).
    expect(await page.$eval('.deadhop-pay, .deadhop-invoice', (el) => getComputedStyle(el).borderRadius)).toBe('4px');

    bitcoinCli('-rpcwallet=miner', 'sendtoaddress', address, '0.00005000');
    await page.waitForSelector('body[data-detected]', { timeout: 60_000 });
    mine(1);
    await page.waitForSelector('.deadhop-invoice[data-status="confirmed"]', { timeout: 60_000 });
    const id = await page.$eval('body', (b) => b.getAttribute('data-paid'));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await page.$('.deadhop-qr')).toBeNull();
    return { page, problems };
  }

  for (const fw of ['react', 'solid', 'svelte5', 'svelte4']) {
    it(`${fw}: PayButton takes a payment from click to paid`, async () => {
      const { page, problems } = await payThrough(`${fw}/`, `browser e2e (${fw})`);
      expect(problems.filter((p) => !refusedWorker(p))).toEqual([]);
      await page.close();
    });
  }

  it('notemine mines the proof of work in Web Workers when the policy allows them', async () => {
    const { page, problems } = await payThrough('notemine/', 'browser e2e (notemine)');
    expect(await page.$eval('body', (b) => [b.getAttribute('data-mined'), b.getAttribute('data-fallback')])).toEqual(['1', null]);
    expect(problems).toEqual([]);
    await page.close();
  });

  it('notemine falls back to the built-in miner under the strict policy', async () => {
    const { page, problems } = await payThrough('notemine/strict.html', 'browser e2e (notemine)');
    expect(await page.$eval('body', (b) => [b.getAttribute('data-mined'), b.getAttribute('data-fallback')])).toEqual(['1', '1']);
    // The only complaints are the policy refusing notemine's worker.
    expect(problems.length).toBeGreaterThan(0);
    for (const p of problems) expect(p).toMatch(/Content Security Policy|worker/i);
    await page.close();
  });

  // --- spam-shield checks: the server must be built with its test-only
  // `e2e-answers` feature (`DEADHOP_E2E_ANSWERS=1 just server`), which writes
  // each puzzle's answer to the data directory. Screenshots go to PROOF_DIR.
  const answerFile = resolve(root, 'data/dev/server/e2e-last-answer');
  const proofs = process.env.PROOF_DIR;

  /** Call an operator tool over the administration key, as the dashboard does. */
  async function operator(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const config = JSON.parse(readFileSync(resolve(js, 'dashboard/public/config.json'), 'utf8')) as { adminPubkey: string; relays: string[] };
    const nsec = readFileSync(resolve(root, 'data/dev/operator.nsec'), 'utf8').trim();
    const session = await connect(secretKeySigner(nsec), { serverPubkey: config.adminPubkey, relays: config.relays });
    const anything = { safeParse: (data: unknown) => ({ success: true as const, data }) };
    try {
      return await session.api.call(tool, args, anything as never);
    } finally {
      await session.close();
    }
  }

  async function shot(page: Page, name: string): Promise<void> {
    if (!proofs) return;
    mkdirSync(proofs, { recursive: true });
    await page.screenshot({ path: join(proofs, `${name}.png`) });
  }

  /** Open a framework's page and ask for an invoice; the check must appear. */
  async function challenged(fw: string, dark = false): Promise<{ page: Page; problems: string[] }> {
    const page: Page = await browser.newPage();
    await page.setViewport({ width: 480, height: 860, deviceScaleFactor: 2 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${(e as Error).message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !refusedWorker(m.text())) problems.push(`console: ${m.text()}`);
    });
    await page.goto(`${base}/${fw}/`);
    // The widgets follow the host page's color-scheme (light-dark()); a dark
    // host declares it, before the picture is painted.
    if (dark) await page.evaluate(() => (document.documentElement.style.colorScheme = 'dark'));
    await (await page.waitForSelector('button.deadhop-pay'))!.click();
    await page.waitForSelector('.deadhop-check[data-phase="challenge"]', { timeout: 60_000 });
    return { page, problems };
  }

  /** Pay the invoice the page shows and wait until it is confirmed. */
  async function payShown(page: Page): Promise<void> {
    await page.waitForSelector('.deadhop-invoice[data-status="pending"]', { timeout: 60_000 });
    const address = await page.$eval('.deadhop-address', (el) => el.textContent!.trim());
    bitcoinCli('-rpcwallet=miner', 'sendtoaddress', address, '0.00005000');
    mine(1);
    await page.waitForSelector('.deadhop-invoice[data-status="confirmed"]', { timeout: 60_000 });
  }

  describe('while the spam shield checks every request', () => {
    beforeAll(async () => {
      await operator('update_shield', { settings: { mode: 'always', puzzles: ['characters'], random: false, work_bits: 16 } });
    });
    afterAll(async () => {
      await operator('update_shield', { reset: true });
    });

    for (const fw of ['react', 'solid', 'svelte5', 'svelte4']) {
      it(`${fw}: a customer passes the puzzle, then pays`, async () => {
        const { page, problems } = await challenged(fw);
        // The picture is painted on a canvas, never inserted as markup.
        expect(await page.$eval('canvas.deadhop-check-picture', (c) => [(c as HTMLCanvasElement).width, (c as HTMLCanvasElement).height])).toEqual([200, 72]);
        if (fw === 'react') await shot(page, 'check-characters-light');
        const answer = readFileSync(answerFile, 'utf8').trim();
        await page.type('.deadhop-check-answer input', answer.toLowerCase());
        await page.click('.deadhop-check-submit');
        await payShown(page);
        if (fw === 'react') await shot(page, 'check-passed-paid');
        expect(problems).toEqual([]);
        await page.close();
      });
    }

    it('a wrong answer gets a new picture and says so', async () => {
      const { page, problems } = await challenged('react');
      await page.type('.deadhop-check-answer input', 'AAAAA');
      await page.click('.deadhop-check-submit');
      await page.waitForSelector('.deadhop-check-retry', { timeout: 60_000 });
      await shot(page, 'check-retry');
      expect(problems).toEqual([]);
      await page.close();
    });

    it("a customer who can't see the puzzle lets the device do the work", async () => {
      const { page, problems } = await challenged('svelte5');
      await page.click('.deadhop-check-work');
      await payShown(page);
      expect(problems).toEqual([]);
      await page.close();
    });

    it('every kind of puzzle, light and dark (screenshots)', async () => {
      for (const kind of ['characters', 'upright', 'odd', 'count']) {
        await operator('update_shield', { settings: { puzzles: [kind] } });
        for (const dark of [false, true]) {
          const { page, problems } = await challenged('react', dark);
          await shot(page, `check-${kind}-${dark ? 'dark' : 'light'}`);
          expect(problems).toEqual([]);
          await page.close();
        }
      }
    });
  });
});
