<script lang="ts">
  // The Overview's line on the spam shield: quiet while calm, a card while it checks.
  import { SHIELD_HASH } from '../../lib/route';
  import type { ShieldView } from '../../lib/schemas';
  import { STATE_LABEL, calmLine, countsLine, isUp, reasons, upHeadline } from '../../lib/shield';
  import ShieldIcon from './ShieldIcon.svelte';

  let { view, now }: { view: ShieldView; now: number } = $props();
</script>

{#if isUp(view)}
  <section class="card shield-card up" aria-labelledby="o-shield">
    <ShieldIcon />
    <div class="shield-body">
      <span class="lbl">Spam shield</span>
      <h2 id="o-shield">{upHeadline(view, now)}</h2>
      <p>{reasons(view)}</p>
      <p class="mono soft counts-line">{countsLine(view)}</p>
      <a class="go" href={SHIELD_HASH}>See why →</a>
    </div>
    <span class="badge to_fix">{STATE_LABEL[view.status.state]}</span>
  </section>
{:else}
  <section class="card shield-card calm" aria-label="Spam shield">
    <span class="lbl">Spam shield</span>
    <span class="muted" aria-hidden="true">·</span>
    <span class="calm-line">{calmLine(view, now)}</span>
    <a class="go" href={SHIELD_HASH}>Shield details</a>
  </section>
{/if}
