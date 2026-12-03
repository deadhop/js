<script lang="ts">
  // Requests a minute over the last 6 hours, against the usual rate: inline SVG, nothing executed from data.
  import type { ShieldStatus } from '../../lib/schemas';
  import { clock } from '../../lib/shield';

  let { status, now }: { status: ShieldStatus; now: number } = $props();

  const W = 600;
  const H = 160;
  const PAD = 8;
  const MINUTES = 360;

  /** The first minute drawn; the last is the current one. */
  const start = $derived(Math.floor(now / 60) * 60 - (MINUTES - 1) * 60);
  // The service leaves out minutes with nothing: they are zero.
  const values = $derived.by(() => {
    const v = new Array<number>(MINUTES).fill(0);
    for (const p of status.series) {
      const i = Math.round((p.at - start) / 60);
      if (i >= 0 && i < MINUTES) v[i] = p.attempts;
    }
    return v;
  });
  const usual = $derived(status.baseline_per_hour / 60);
  const peak = $derived(Math.max(...values));
  const max = $derived(Math.max(1, peak, usual) * 1.1);
  const step = (W - 2 * PAD) / (MINUTES - 1);
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const line = $derived(values.map((v, i) => `${(PAD + i * step).toFixed(1)},${y(v).toFixed(1)}`).join(' '));
  const at = $derived(start + values.indexOf(peak) * 60);
  const summary = $derived(
    `Requests a minute over the last 6 hours, from ${clock(start, now)}: ${
      peak === 0 ? 'none' : `highest ${peak.toLocaleString('en-US')} at ${clock(at, now)}`
    }; usual ${usual.toFixed(1)} a minute.`,
  );
</script>

<div class="chart shield-chart">
  <figure>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} preserveAspectRatio="none">
      <line class="axis" x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} />
      <line class="usual" x1={PAD} y1={y(usual)} x2={W - PAD} y2={y(usual)} />
      <polyline class="line" points={line} />
    </svg>
    <figcaption class="row spread muted">
      <span>{clock(start, now)}</span>
      <span><span class="key attempts" aria-hidden="true"></span> requests a minute · <span class="key usual" aria-hidden="true"></span> usual</span>
      <span>now</span>
    </figcaption>
  </figure>
</div>
