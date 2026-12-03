// The create page under the spam shield: the check, its routes, and the request sent again with the answer.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { toApiError, type SolveOptions, type Solver } from '@deadhop/client';
import CreateInvoice from './CreateInvoice.svelte';
import type { PayApi } from '../lib/api';
import { info, invoice } from '../test-helpers';
import { CHALLENGE_TOKEN, capacityError, challenge, puzzle } from '../../../packages/shared/test/challenge.ts';
import type { Challenge } from '@deadhop/client/schemas';

// jsdom paints nothing; the picture is checked by its size and turn.
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});

/** The error the service's `capacity` answer becomes. */
const checkError = (c: Challenge) => toApiError(capacityError(c));

type Work = { resolve: (nonce: string) => void; reject: (e: unknown) => void; opts: SolveOptions };

function setup(createInvoice: ReturnType<typeof vi.fn>, solve: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue('2')) {
  const onCreated = vi.fn();
  render(CreateInvoice, { props: { api: { createInvoice } as unknown as PayApi, info: info(), onCreated, solve: solve as unknown as Solver } });
  return { createInvoice, onCreated, solve };
}

/** A solver whose every job waits to be finished by hand. */
function manualSolver() {
  const jobs: Work[] = [];
  const solve = vi.fn((_token: string, _bits: number, opts: SolveOptions) => new Promise<string>((resolve, reject) => jobs.push({ resolve, reject, opts })));
  return { solve, jobs };
}

async function ask(amount = '5000') {
  await fireEvent.input(screen.getByLabelText('Amount (sats)'), { target: { value: amount } });
  await fireEvent.submit(screen.getByLabelText('Amount (sats)').closest('form')!);
}

const checkButton = (name = 'Check') => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('CreateInvoice under the spam shield', () => {
  it('shows the puzzle, works in the background, and sends the answer with the same request', async () => {
    const t = setup(vi.fn().mockRejectedValueOnce(checkError(challenge())).mockResolvedValue(invoice()));
    await ask();
    await screen.findByRole('heading', { name: 'One quick check' });
    expect(screen.getByText(/getting a lot of fake orders/)).toBeTruthy();
    const picture = screen.getByRole('img', { name: 'Picture to check' }) as HTMLCanvasElement;
    expect([picture.width, picture.height]).toEqual([120, 40]);
    // The puzzle's work starts as soon as it arrives.
    expect(t.solve).toHaveBeenCalledWith(CHALLENGE_TOKEN, 8, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.queryByLabelText('Amount (sats)')).toBeNull();
    expect(checkButton().disabled).toBe(true);
    const field = screen.getByLabelText('Type the five characters') as HTMLInputElement;
    expect(field.maxLength).toBe(5);
    await fireEvent.input(field, { target: { value: 'ab c1' } });
    await fireEvent.click(checkButton());
    await waitFor(() => expect(t.onCreated).toHaveBeenCalledWith(invoice()));
    expect(t.createInvoice.mock.calls).toEqual([[{ amount_sat: 5000 }], [{ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: '2', answer: 'ABC1' } }]]);
    // Back to an empty form, and nothing follows the invoice from here.
    expect(((await screen.findByLabelText('Amount (sats)')) as HTMLInputElement).value).toBe('');
  });

  it('offers no work route when the check has none, and sends nothing incomplete', async () => {
    const t = setup(vi.fn().mockRejectedValue(checkError(challenge({ work_bits: undefined }))));
    await ask();
    await screen.findByRole('heading', { name: 'One quick check' });
    expect(screen.queryByRole('button', { name: "Can't see it? Let this device do the work" })).toBeNull();
    await fireEvent.submit(screen.getByLabelText('Type the five characters').closest('form')!);
    expect(t.createInvoice).toHaveBeenCalledTimes(1);
  });

  it('says when an answer was wrong and shows the new check', async () => {
    const t = setup(vi.fn().mockRejectedValueOnce(checkError(challenge())).mockRejectedValueOnce(checkError(challenge({ retry: true, token: `B${CHALLENGE_TOKEN.slice(1)}` }))));
    await ask();
    await fireEvent.input(await screen.findByLabelText('Type the five characters'), { target: { value: 'WRONG' } });
    await fireEvent.click(checkButton());
    expect((await screen.findByRole('alert')).textContent).toBe("That wasn't right. Here's a new one.");
    // A new check starts empty.
    expect((screen.getByLabelText('Type the five characters') as HTMLInputElement).value).toBe('');
    expect(t.solve).toHaveBeenCalledTimes(2);
  });

  it('turns a picture upright, picks the odd ones, and counts', async () => {
    const cases: [Challenge, (c: ReturnType<typeof within>) => Promise<void>, string, string][] = [
      [
        challenge({ puzzle: puzzle('upright') }),
        async () => {
          expect(screen.getByText('Turn it until it is upright')).toBeTruthy();
          await fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
          await fireEvent.click(screen.getByRole('button', { name: 'Turn right' }));
          await fireEvent.click(screen.getByRole('button', { name: 'Turn left' }));
          expect((screen.getByRole('img', { name: 'Picture to check' }) as HTMLElement).style.transform).toBe('rotate(15deg)');
        },
        'Done',
        '1',
      ],
      [
        challenge({ puzzle: puzzle('odd') }),
        async () => {
          const group = screen.getByRole('group', { name: 'Pick the two that are different' });
          const tiles = within(group).getAllByRole('button');
          expect(tiles).toHaveLength(12);
          for (const i of [9, 0, 2]) await fireEvent.click(tiles[i]);
          // Choosing a third drops the first.
          expect(tiles.map((b) => b.getAttribute('aria-pressed')).filter((p) => p === 'true')).toHaveLength(2);
          expect(tiles[9].getAttribute('aria-pressed')).toBe('false');
          expect(screen.getByRole('button', { name: 'Tile 1' }).getAttribute('aria-pressed')).toBe('true');
        },
        'Check',
        '0,2',
      ],
      [
        challenge({ puzzle: puzzle('count') }),
        async () => {
          const field = screen.getByLabelText('How many filled circles?') as HTMLInputElement;
          expect(field.inputMode).toBe('numeric');
          expect(field.maxLength).toBe(3);
          await fireEvent.input(field, { target: { value: ' 7 ' } });
        },
        'Check',
        '7',
      ],
    ];
    for (const [c, act, submit, answer] of cases) {
      const t = setup(vi.fn().mockRejectedValueOnce(checkError(c)).mockResolvedValue(invoice()));
      await ask();
      await screen.findByRole('heading', { name: 'One quick check' });
      await act(within(document.body));
      await fireEvent.click(checkButton(submit));
      await waitFor(() => expect(t.onCreated).toHaveBeenCalled());
      expect(t.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: '2', answer } });
      document.body.innerHTML = '';
    }
  });

  it('lets the device do the work instead, with progress, and goes back to the puzzle', async () => {
    const { solve, jobs } = manualSolver();
    const t = setup(vi.fn().mockRejectedValueOnce(checkError(challenge())).mockResolvedValue(invoice()), solve);
    await ask();
    await fireEvent.click(await screen.findByRole('button', { name: "Can't see it? Let this device do the work" }));
    expect(solve).toHaveBeenLastCalledWith(CHALLENGE_TOKEN, 16, expect.anything());
    const bar = screen.getByRole('progressbar', { name: 'Your device is working' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    jobs[1].opts.onProgress!(2 ** 16);
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('63'));
    expect(bar.getAttribute('aria-valuetext')).toBe('63% done');
    expect(screen.getByText(/^63% done\. Your device computes/)).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Solve a puzzle instead' }));
    expect(screen.getByLabelText('Type the five characters')).toBeTruthy();
    expect(jobs[1].opts.signal!.aborted).toBe(true);

    await fireEvent.click(screen.getByRole('button', { name: "Can't see it? Let this device do the work" }));
    jobs.at(-1)!.resolve('2');
    await waitFor(() => expect(t.onCreated).toHaveBeenCalled());
    expect(t.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 5000, challenge: { token: CHALLENGE_TOKEN, nonce: '2' } });
  });

  it('shows the puzzle work finishing after the answer, and can stop it', async () => {
    const { solve, jobs } = manualSolver();
    const t = setup(vi.fn().mockRejectedValueOnce(checkError(challenge())).mockResolvedValue(invoice()), solve);
    await ask();
    await fireEvent.input(await screen.findByLabelText('Type the five characters'), { target: { value: 'ABCDE' } });
    await fireEvent.click(checkButton());
    await screen.findByRole('progressbar');
    // No puzzle to go back to from here but this one: Cancel returns to it.
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Type the five characters')).toBeTruthy();
    expect(t.createInvoice).toHaveBeenCalledTimes(1);
    jobs[0].resolve('2');
  });

  it('asks for a new picture with the original request, and gives up on cancel', async () => {
    const t = setup(vi.fn().mockRejectedValue(checkError(challenge())));
    await ask('7000');
    await fireEvent.click(await screen.findByRole('button', { name: 'New picture' }));
    await waitFor(() => expect(t.createInvoice).toHaveBeenCalledTimes(2));
    expect(t.createInvoice).toHaveBeenLastCalledWith({ amount_sat: 7000 });
    await screen.findByRole('heading', { name: 'One quick check' });
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Amount (sats)')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('works through a check without a puzzle at once, and reports work that fails', async () => {
    const { solve, jobs } = manualSolver();
    setup(vi.fn().mockRejectedValue(checkError(challenge({ puzzle: undefined }))), solve);
    await ask();
    await screen.findByRole('progressbar');
    expect(screen.queryByRole('button', { name: 'Solve a puzzle instead' })).toBeNull();
    jobs[0].reject(new Error('A worker returned work that does not check out.'));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the service.');
    // The form is back, and a new attempt starts over.
    await ask();
    await screen.findByRole('progressbar');
    expect(screen.queryByRole('alert')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Amount (sats)')).toBeTruthy();
  });
});
