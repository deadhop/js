<script lang="ts">
  // The spam shield's page: where it is and why, the holds, and what comes next.
  import Loading from '@deadhop/network-ui/components/Loading.svelte';
  import { poll } from '@deadhop/network-ui/lib/poll';
  import type { PayApi, ShieldUpdate } from '../../lib/api';
  import { nowSecs } from '../../lib/invoicekeys';
  import type { ShieldState, ShieldView } from '../../lib/schemas';
  import { MULTIPLE, STATE_LABEL, calmLine, clock, isUp, minutes, percent, reasons, upHeadline } from '../../lib/shield';
  import ShieldChart from './ShieldChart.svelte';
  import ShieldIcon from './ShieldIcon.svelte';

  let { api, refreshMs = 15000, now = nowSecs }: { api: PayApi; refreshMs?: number; now?: () => number } = $props();

  let view = $state<ShieldView | null>(null);
  /** The backstop's limit on watched addresses, from the settings. */
  let maxWatched = $state(0);
  let error = $state('');
  let notice = $state('');
  let busy = $state(false);

  async function load() {
    try {
      const [v, s] = await Promise.all([api.getShield(), api.getSettings()]);
      view = v;
      maxWatched = s.settings.max_open_invoices;
      error = '';
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $effect(() => poll(load, refreshMs));

  async function change(update: ShieldUpdate, done: string) {
    busy = true;
    notice = '';
    try {
      view = await api.updateShield(update);
      notice = done;
      error = '';
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  const n = (v: number) => v.toLocaleString('en-US');
  const SENSITIVITY = { low: 'Low', normal: 'Normal', high: 'High' };
  const STAGES: { id: ShieldState | 'backstop'; title: string; text: (v: ShieldView) => string }[] = [
    { id: 'calm', title: 'Calm', text: () => 'No checks: invoices are made as they are asked for.' },
    {
      id: 'challenging',
      title: 'Challenging',
      text: (v) => `New invoices need a puzzle or some work first. A pass lasts ${minutes(v.settings.pass_secs)} minutes or ${v.settings.pass_invoices} invoices.`,
    },
    { id: 'cooling', title: 'Cooling down', text: (v) => `The signals are quiet: checks go on for ${minutes(v.settings.cooldown_secs)} minutes, then it lowers itself.` },
    { id: 'backstop', title: 'Backstop', text: () => 'The limits refuse invoices outright, for everyone, once too many addresses are watched or the daily cap is reached.' },
  ];
</script>

<header class="page-head">
  <div>
    <p class="eyebrow">Spam shield</p>
    <h1>{view === null ? (error ? 'Not loaded.' : 'Loading…') : isUp(view) ? 'Up, and why.' : 'Calm.'}</h1>
    <p><a href="#/">← Overview</a></p>
  </div>
  {#if view}
    <div class="page-actions">
      <!-- A hold only acts while the shield decides for itself: Always and Never ignore it. -->
      <button onclick={() => change({ hold: { up: false, for_secs: 3600 } }, 'Lowered for 1 hour.')} disabled={busy || view.settings.mode !== 'auto'}>Lower for 1 hour</button>
      <button onclick={() => change({ hold: { up: true, for_secs: 86_400 } }, 'Kept up for 24 hours.')} disabled={busy || view.settings.mode !== 'auto'}>Keep up for 24 hours</button>
      {#if view.status.hold}
        <button class="primary" onclick={() => change({ release_hold: true }, 'Hold ended.')} disabled={busy}>End hold</button>
      {/if}
    </div>
  {/if}
</header>

{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if notice}<p class="note" role="status">{notice}</p>{/if}
{#if view === null && !error}<Loading label="Loading the spam shield" />{/if}

{#if view}
  {@const status = view.status}
  {@const s = status.signals}
  {@const t = now()}
  <section class={`card shield-summary ${isUp(view) ? 'up' : 'calm'}`} aria-labelledby="sh-state">
    <ShieldIcon />
    <div class="shield-body">
      <div class="card-head">
        <h2 id="sh-state">{isUp(view) ? upHeadline(view, t) : calmLine(view, t)}</h2>
        <span class={isUp(view) ? 'badge to_fix' : 'badge expired'}>{STATE_LABEL[status.state]}</span>
      </div>
      {#if isUp(view)}<p>{reasons(view)}</p>{/if}
      {#if view.settings.mode !== 'auto'}
        <p class="hint">{view.settings.mode === 'always' ? 'Set to check every new invoice, so a hold does not apply (Settings › Spam shield).' : 'Set to never check: only the limits, and a hold does not apply (Settings › Spam shield).'}</p>
      {/if}
      {#if status.level > 0}
        <p class="warn">{`Work raised by ${status.level} bit${status.level === 1 ? '' : 's'} while spam continues.`}</p>
      {/if}
    </div>
  </section>

  <section class="card" aria-labelledby="sh-chart">
    <h2 id="sh-chart">The last 6 hours</h2>
    <ShieldChart {status} now={t} />
  </section>

  <div class="shield-grid">
    <section class="card" aria-labelledby="sh-signals">
      <h2 id="sh-signals">What it is looking at</h2>
      <dl class="signals">
        <div>
          <dt>Invoices asked for</dt>
          <dd>{`${s.rate_ratio.toFixed(1)}× usual`}</dd>
          <dd><span class={s.rate_raised ? 'badge to_fix' : 'badge expired'}>{s.rate_raised ? 'raised' : 'calm'}</span></dd>
        </div>
        <div>
          <dt>Invoices left unpaid</dt>
          <dd>{s.unpaid_share === null ? 'too few to judge' : percent(s.unpaid_share)}</dd>
          <dd><span class={s.unpaid_raised ? 'badge to_fix' : 'badge expired'}>{s.unpaid_raised ? 'raised' : 'calm'}</span></dd>
        </div>
        <div>
          <dt>Addresses being watched</dt>
          <dd>{`${n(s.watched)} of ${n(maxWatched)}`}</dd>
          <dd><span class={s.watch_raised ? 'badge to_fix' : 'badge expired'}>{s.watch_raised ? 'raised' : 'calm'}</span></dd>
        </div>
      </dl>
      <p class="hint">
        {`Sensitivity ${SENSITIVITY[view.settings.sensitivity]}: requests count as raised at ${MULTIPLE[view.settings.sensitivity]}× the usual ${n(Math.round(status.baseline_per_hour))} an hour.`}
      </p>
    </section>

    <section class="card" aria-labelledby="sh-counts">
      <h2 id="sh-counts">{`Since ${clock(status.since, t)}`}</h2>
      <table class="data counts">
        <tbody>
          <tr><th scope="row">Challenged</th><td class="num">{n(status.counts.challenged)}</td></tr>
          <tr><th scope="row">Passed with a puzzle</th><td class="num">{n(status.counts.passed_puzzle)}</td></tr>
          <tr><th scope="row">Passed with work</th><td class="num">{n(status.counts.passed_work)}</td></tr>
          <tr><th scope="row">Wrong answers</th><td class="num">{n(status.counts.wrong)}</td></tr>
          <tr><th scope="row">Refused at the backstop</th><td class="num">{n(status.counts.refused)}</td></tr>
        </tbody>
      </table>
    </section>
  </div>

  <section class="card" aria-labelledby="sh-next">
    <h2 id="sh-next">What happens next</h2>
    <ol class="stages">
      {#each STAGES as stage (stage.id)}
        <li class:on={stage.id === status.state} aria-current={stage.id === status.state ? 'step' : undefined}>
          <strong>{stage.title}</strong>
          <span>{stage.text(view)}</span>
        </li>
      {/each}
    </ol>
  </section>
{/if}
