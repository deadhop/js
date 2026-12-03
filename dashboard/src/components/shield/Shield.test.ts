import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import Shield from './Shield.svelte';
import type { PayApi } from '../../lib/api';
import { settings, settingsView, shieldSettings, shieldUp, shieldView } from '../../test-helpers';

const NOW = 1_700_000_000; // 2023-11-14 22:13:20 UTC

function setup(view = shieldUp(), over: Record<string, ReturnType<typeof vi.fn>> = {}) {
  const api = {
    getShield: vi.fn().mockResolvedValue(view),
    getSettings: vi.fn().mockResolvedValue(settingsView({ settings: settings({ max_open_invoices: 5000 }) })),
    updateShield: vi.fn().mockResolvedValue(view),
    ...over,
  };
  render(Shield, { props: { api: api as unknown as PayApi, refreshMs: 60_000, now: () => NOW } });
  return api;
}

const flat = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

describe('Shield page', () => {
  it('shows why it is up: the signals, the counts, the chart and the stage', async () => {
    setup(shieldUp({ level: 2 }));
    await screen.findByRole('heading', { level: 1, name: 'Up, and why.' });
    expect(screen.getByRole('link', { name: '← Overview' }).getAttribute('href')).toBe('#/');
    expect(screen.getByRole('heading', { name: 'Up since 22:13: new invoices need a check' })).toBeTruthy();
    expect(screen.getByText(/^Invoices are being asked for 7.1× faster than usual/)).toBeTruthy();
    expect(screen.getByText('Work raised by 2 bits while spam continues.')).toBeTruthy();

    const signals = screen.getByRole('region', { name: 'What it is looking at' });
    expect([...signals.querySelectorAll('dl > div')].map(flat)).toEqual([
      'Invoices asked for 7.1× usual raised',
      "Invoices left unpaid 96% raised",
      'Addresses being watched 1,300 of 5,000 calm',
    ]);
    expect(within(signals).getByText('Sensitivity Normal: requests count as raised at 5× the usual 60 an hour.')).toBeTruthy();

    const counts = screen.getByRole('region', { name: 'Since 22:13' });
    expect([...counts.querySelectorAll('tr')].map((tr) => [...tr.children].map(flat).join(' '))).toEqual([
      'Challenged 1,284',
      'Passed with a puzzle 30',
      'Passed with work 11',
      'Wrong answers 7',
      'Refused at the backstop 0',
    ]);

    // The minutes it left out are drawn as zero; the highest one is named.
    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')).toBe('Requests a minute over the last 6 hours, from 16:14: highest 420 at 22:12; usual 1.0 a minute.');
    expect(chart.querySelector('polyline')!.getAttribute('points')!.split(' ')).toHaveLength(360);

    const stages = screen.getByRole('region', { name: 'What happens next' });
    const items = [...stages.querySelectorAll('li')];
    expect(items.map((li) => li.querySelector('strong')!.textContent)).toEqual(['Calm', 'Challenging', 'Cooling down', 'Backstop']);
    expect(items.map((li) => li.getAttribute('aria-current'))).toEqual([null, 'step', null, null]);
    expect(flat(items[1])).toBe('Challenging New invoices need a puzzle or some work first. A pass lasts 10 minutes or 3 invoices.');
    expect(flat(items[2])).toBe('Cooling down The signals are quiet: checks go on for 30 minutes, then it lowers itself.');
    expect(screen.queryByRole('button', { name: 'End hold' })).toBeNull();
  });

  it('says when it is calm, with no signal raised and nothing drawn', async () => {
    setup(shieldView({ level: 0 }));
    await screen.findByRole('heading', { level: 1, name: 'Calm.' });
    expect(screen.getByRole('heading', { name: 'Calm — no checks' })).toBeTruthy();
    expect(screen.getByText('calm', { selector: '.card-head .badge' }).className).toBe('badge expired');
    const signals = screen.getByRole('region', { name: 'What it is looking at' });
    expect([...signals.querySelectorAll('dl > div')].map(flat)).toEqual([
      'Invoices asked for 0.8× usual calm',
      'Invoices left unpaid too few to judge calm',
      'Addresses being watched 12 of 5,000 calm',
    ]);
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Requests a minute over the last 6 hours, from 16:14: none; usual 1.0 a minute.');
    expect(screen.queryByText(/Work raised/)).toBeNull();
    const current = screen.getByRole('region', { name: 'What happens next' }).querySelector('[aria-current="step"]')!;
    expect(current.querySelector('strong')!.textContent).toBe('Calm');
  });

  it('names a mode that is not automatic, and the watch signal when raised', async () => {
    const signals = { ...shieldUp().status.signals, watch_raised: true, rate_raised: false, unpaid_raised: false, unpaid_share: 0.5 };
    setup(shieldUp({ signals, level: 1 }, { settings: shieldSettings({ mode: 'always', sensitivity: 'high' }) }));
    await screen.findByText('Set to check every new invoice, so a hold does not apply (Settings › Spam shield).');
    // Holds only act while it decides for itself.
    expect((screen.getByRole('button', { name: 'Lower for 1 hour' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Keep up for 24 hours' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Work raised by 1 bit while spam continues.')).toBeTruthy();
    const rows = [...screen.getByRole('region', { name: 'What it is looking at' }).querySelectorAll('dl > div')].map(flat);
    expect(rows).toEqual(['Invoices asked for 7.1× usual calm', 'Invoices left unpaid 50% calm', 'Addresses being watched 1,300 of 5,000 raised']);
    expect(screen.getByText(/^Sensitivity High: requests count as raised at 3×/)).toBeTruthy();

    document.body.innerHTML = '';
    setup(shieldView({}, { settings: shieldSettings({ mode: 'never' }) }));
    await screen.findByText('Set to never check: only the limits, and a hold does not apply (Settings › Spam shield).');
    expect(screen.getByRole('heading', { name: 'Off — only the limits' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Keep up for 24 hours' }) as HTMLButtonElement).disabled).toBe(true);

    // A hold left from before can still be ended.
    document.body.innerHTML = '';
    setup(shieldUp({ hold: { up: true, until: NOW + 60 } }, { settings: shieldSettings({ mode: 'always' }) }));
    expect((await screen.findByRole('button', { name: 'End hold' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Lower for 1 hour' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('holds it lowered or up, and ends a hold', async () => {
    const held = shieldUp({ hold: { up: true, until: NOW + 86_400 } });
    const api = setup(shieldUp(), { updateShield: vi.fn().mockResolvedValueOnce(shieldView({ hold: { up: false, until: NOW + 3600 } })).mockResolvedValueOnce(held).mockResolvedValue(shieldUp()) });
    await fireEvent.click(await screen.findByRole('button', { name: 'Lower for 1 hour' }));
    await screen.findByText('Lowered for 1 hour.');
    expect(api.updateShield).toHaveBeenLastCalledWith({ hold: { up: false, for_secs: 3600 } });
    expect(screen.getByRole('heading', { name: 'Calm — lowered until 23:13' })).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Keep up for 24 hours' }));
    await screen.findByText('Kept up for 24 hours.');
    expect(api.updateShield).toHaveBeenLastCalledWith({ hold: { up: true, for_secs: 86_400 } });
    expect(screen.getByRole('heading', { name: 'Held up until 11-15 22:13: new invoices need a check' })).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'End hold' }));
    await screen.findByText('Hold ended.');
    expect(api.updateShield).toHaveBeenLastCalledWith({ release_hold: true });
    expect(screen.queryByRole('button', { name: 'End hold' })).toBeNull();
  });

  it('reports a change that fails and keeps the page', async () => {
    setup(shieldUp(), { updateShield: vi.fn().mockRejectedValue(new Error('Not allowed.')) });
    await fireEvent.click(await screen.findByRole('button', { name: 'Lower for 1 hour' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not allowed.');
    expect(screen.getByRole('heading', { level: 1, name: 'Up, and why.' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Lower for 1 hour' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says it could not load, as on a service without a shield', async () => {
    setup(shieldUp(), { getShield: vi.fn().mockRejectedValue(new Error('Unknown tool: get_shield')) });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Loading…');
    expect((await screen.findByRole('alert')).textContent).toBe('Unknown tool: get_shield');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Not loaded.');
    expect(screen.queryByRole('button', { name: 'Lower for 1 hour' })).toBeNull();
  });

  it('refreshes on its own and clears an old error', async () => {
    vi.useFakeTimers();
    try {
      const getShield = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(shieldUp());
      const api = {
        getShield,
        getSettings: vi.fn().mockResolvedValue(settingsView()),
        updateShield: vi.fn(),
      };
      render(Shield, { props: { api: api as unknown as PayApi, refreshMs: 1000 } });
      await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toBe('timeout'));
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Up, and why.');
    } finally {
      vi.useRealTimers();
    }
  });
});
