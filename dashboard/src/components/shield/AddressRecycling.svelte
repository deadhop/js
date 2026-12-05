<script lang="ts">
  // Settings › Abuse protection: giving never-paid addresses to later invoices.
  import type { AddressRecycling } from '../../lib/schemas';
  import { afterExpiry } from '../../lib/recycling';

  let {
    view,
    lateGraceSecs,
    busy = false,
    onSpam,
    onUnpaidOn,
    onUnpaidOff,
  }: {
    view: AddressRecycling;
    /** The late-payment grace in effect: an address waits for it, then the quarantine. */
    lateGraceSecs: number;
    busy?: boolean;
    onSpam: (on: boolean) => void;
    onUnpaidOn: () => void;
    onUnpaidOff: () => void;
  } = $props();

  const after = $derived(afterExpiry(lateGraceSecs + view.settings.quarantine_secs));
</script>

<section class="card recycle-card" aria-labelledby="s-recycle">
  <h3 id="s-recycle">Address recycling</h3>
  <p>
    An invoice nobody pays leaves an address nobody ever paid. Giving that address to a later invoice links nothing on the public record, and it keeps the
    number of addresses your wallet has to look through small.
  </p>
  <div class="recycle-option">
    <label class="check"
      ><input id="recycle-spam" type="checkbox" checked={view.settings.spam} disabled={busy} onchange={(e) => onSpam(e.currentTarget.checked)} /> Recycle spam
      addresses (recommended)</label
    >
    <p class="hint">Invoices made while the spam shield was up, and never paid, give their address back once the late-payment grace is over. Oldest first.</p>
    <p class="hint">{`So far: ${view.counts.handed_out} handed out again · ${view.counts.queued} waiting`}</p>
  </div>
  <div class="recycle-option">
    <h4>Recycle every unpaid address</h4>
    {#if view.settings.unpaid}
      <p>{`On: any invoice nobody paid gives its address back ${after} after it expired.`}</p>
      <button type="button" onclick={onUnpaidOff} disabled={busy}>Turn off</button>
    {:else}
      <p>{`Off. Any invoice nobody paid would give its address back ${after} after it expired: for shops where many customers walk away.`}</p>
      <button type="button" onclick={onUnpaidOn} disabled={busy}>Turn on…</button>
    {/if}
  </div>
  <p class="hint">
    An address goes back only if it still has no payment at all when its turn comes. One that gets one, however late, is never handed out again.
  </p>
</section>
