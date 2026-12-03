<script lang="ts">
  // Turning address reuse on: what it gives away, ticked one by one before it can be done.
  let {
    busy = false,
    error = '',
    onConfirm,
    onCancel,
  }: {
    busy?: boolean;
    /** Why turning it on failed, shown in the dialog (the page behind it is covered). */
    error?: string;
    onConfirm: (size: number) => void;
    onCancel: () => void;
  } = $props();

  const RISKS = [
    {
      title: 'Customers can add up your sales.',
      text: 'Anyone who paid you once can type the address into a public website and see every other payment to it: how much, and when. With 20 addresses, a few customers between them see most of your income.',
    },
    {
      title: 'Your customers get linked to each other.',
      text: 'Everyone who paid the same address is tied together on the public record, for good. Tracking companies use exactly this.',
    },
    {
      title: 'A very late payment can count for the wrong order.',
      text: "If someone pays an old invoice after its address went to a new customer, the money is counted for the new customer's invoice. You still get the money; your records get it wrong.",
    },
    {
      title: 'Turning it off later does not hide what was seen.',
      text: 'New invoices go back to new addresses, but payments already made to reused ones stay public.',
    },
  ];
  const MIN = 5;
  const MAX = 1000;

  let ticked = $state(RISKS.map(() => false));
  let size = $state<number | null>(20);
  let dialog = $state<HTMLDialogElement | null>(null);

  const all = $derived(ticked.every(Boolean));
  const sized = $derived(size !== null && Number.isInteger(size) && size >= MIN && size <= MAX);

  // Modal from the start: the page behind is inert, focus stays inside.
  $effect(() => {
    const d = dialog!;
    d.showModal();
    return () => d.close();
  });
</script>

<dialog class="reuse-dialog" bind:this={dialog} aria-modal="true" aria-labelledby="reuse-title" aria-describedby="reuse-intro" oncancel={(e) => { e.preventDefault(); onCancel(); }}>
  <h2 id="reuse-title" class="reuse-head">Reusing addresses makes your shop's money public</h2>
  <p id="reuse-intro">
    Right now every invoice gets a brand-new address. If you turn this on, the same small set of addresses is handed out again and again. Bitcoin payments
    are public forever, so this is what that means:
  </p>
  <div class="risks">
    {#each RISKS as risk, i (risk.title)}
      <label class="risk" class:ticked={ticked[i]}>
        <input type="checkbox" bind:checked={ticked[i]} />
        <span><strong>{risk.title}</strong> <span>{risk.text}</span></span>
      </label>
    {/each}
  </div>
  <p class="reuse-when">
    <strong>When it can make sense:</strong> a donation page where the amounts are public anyway, or a shop under so much spam that restoring the wallet in another
    app has become impractical. The spam shield usually makes this unnecessary.
  </p>
  <div class="field">
    <label for="pool-size">Addresses in the pool</label>
    <input id="pool-size" type="number" min={MIN} max={MAX} bind:value={size} />
    <p class="hint">Each address has one open invoice at a time and goes back to the pool a day after its invoice ends. When all are busy, new invoices get new addresses.</p>
    {#if !sized}<p class="error">{`Between ${MIN} and ${MAX} addresses.`}</p>{/if}
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="test-row">
    <button type="button" class="primary" onclick={onCancel}>Keep addresses private</button>
    <button type="button" class="danger" disabled={!all || !sized || busy} onclick={() => onConfirm(size!)}>Reuse addresses anyway</button>
  </div>
  <p class="hint">{all ? 'The dashboard will show a red “addresses reused” badge while this is on.' : 'Tick all four to continue.'}</p>
</dialog>
