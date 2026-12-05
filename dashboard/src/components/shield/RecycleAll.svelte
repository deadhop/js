<script lang="ts">
  // Turning on recycling of every unpaid address: what changes, and one box to tick.
  let {
    after,
    busy = false,
    error = '',
    onConfirm,
    onCancel,
  }: {
    /** How long after expiry an address goes out again, in words ("8 days"). */
    after: string;
    busy?: boolean;
    /** Why turning it on failed, shown in the dialog (the page behind it is covered). */
    error?: string;
    onConfirm: () => void;
    onCancel: () => void;
  } = $props();

  let understood = $state(false);
  let dialog = $state<HTMLDialogElement | null>(null);

  // Modal from the start: the page behind is inert, focus stays inside.
  $effect(() => {
    const d = dialog!;
    d.showModal();
    return () => d.close();
  });
</script>

<dialog
  class="reuse-dialog recycle-dialog"
  bind:this={dialog}
  aria-modal="true"
  aria-labelledby="recycle-title"
  aria-describedby="recycle-intro"
  oncancel={(e) => {
    e.preventDefault();
    onCancel();
  }}
>
  <p class="recycle-kicker">Address recycling</p>
  <h2 id="recycle-title" class="recycle-head">Give every unpaid address to a later invoice?</h2>
  <p id="recycle-intro">
    {`An invoice nobody paid hands its address to a new invoice ${after} after it expired, if the address still has no payment then. Nothing about your shop becomes public on-chain: nobody ever paid that address. Two things change:`}
  </p>
  <div class="risks">
    <div class="risk">
      <strong>A very late payment can count for the wrong order.</strong>
      <span
        >{`If the first customer pays more than ${after} late, after the address went to someone else, the money counts toward the new invoice. You still get it; the invoice page says which order had the address first, so you can sort it out.`}</span
      >
    </div>
    <div class="risk">
      <strong>The first customer has seen the address.</strong>
      <span>If they look it up later on a public website, they can see that someone paid it, how much and when. Not who.</span>
    </div>
  </div>
  <label class="check"
    ><input type="checkbox" bind:checked={understood} /> {`I understand that a payment more than ${after} late can count for a later order.`}</label
  >
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="test-row">
    <button type="button" class="primary" onclick={onCancel}>Keep it off</button>
    <button type="button" disabled={!understood || busy} onclick={onConfirm}>Recycle unpaid addresses</button>
  </div>
  <p class="hint">{understood ? 'Recorded in the audit log. Turning it off stops new recycling at once.' : 'Tick the box to continue.'}</p>
</dialog>
