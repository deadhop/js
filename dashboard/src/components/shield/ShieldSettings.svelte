<script lang="ts">
  // Settings › Abuse protection: when the shield checks, and what a check offers.
  import type { PuzzleKind } from '../../lib/schemas';
  import { PUZZLES, WORK_BITS, type ShieldForm } from '../../lib/shield';

  let { form = $bindable() }: { form: ShieldForm } = $props();

  const MODES: { value: ShieldForm['mode']; label: string; hint: string }[] = [
    { value: 'auto', label: 'Automatically (recommended)', hint: 'Only while spam is seen, and for a quiet time after it.' },
    { value: 'always', label: 'Always', hint: 'Every new public invoice needs a check.' },
    { value: 'never', label: 'Never', hint: 'Only the limits below. One spammer can then stop invoicing for everyone.' },
  ];
  const SENSITIVITIES: { value: ShieldForm['sensitivity']; label: string }[] = [
    { value: 'low', label: 'Low' },
    { value: 'normal', label: 'Normal' },
    { value: 'high', label: 'High' },
  ];

  /** Tick or untick a puzzle kind (a new form, so the page sees the change). */
  function toggle(kind: PuzzleKind) {
    const on = form.puzzles.includes(kind);
    form = { ...form, puzzles: on ? form.puzzles.filter((k) => k !== kind) : [...form.puzzles, kind] };
  }

  const noCheck = $derived(form.mode !== 'never' && form.puzzles.length === 0 && !form.work);
</script>

<section class="card" aria-labelledby="s-shield">
  <h3 id="s-shield">Spam shield</h3>
  <p class="hint">When spam comes in, new invoices need a quick check first: a puzzle for people, or some work for apps. Nobody is turned away.</p>
  <fieldset class="shield-modes">
    <legend>When to check</legend>
    {#each MODES as m (m.value)}
      <div class="shield-mode">
        <label class="check"><input type="radio" name="shield-mode" checked={form.mode === m.value} onchange={() => (form.mode = m.value)} aria-describedby={`mode-${m.value}`} /><span>{m.label}</span></label>
        <p class="hint" id={`mode-${m.value}`}>{m.hint}</p>
      </div>
    {/each}
  </fieldset>
  <fieldset class="shield-sensitivity">
    <legend id="sensitivity-title">Sensitivity</legend>
    <div class="segmented" role="radiogroup" aria-labelledby="sensitivity-title">
      {#each SENSITIVITIES as s (s.value)}
        <label class:on={form.sensitivity === s.value}><input type="radio" name="shield-sensitivity" checked={form.sensitivity === s.value} onchange={() => (form.sensitivity = s.value)} />{s.label}</label>
      {/each}
    </div>
    <p class="hint">How far above the shop's usual traffic counts as spam: 10× at Low, 5× at Normal, 3× at High.</p>
  </fieldset>
  <div class="grid2">
    <div class="field">
      <label for="cooldown">Quiet time before lowering (minutes)</label>
      <input id="cooldown" type="number" min="1" max="1440" step="any" bind:value={form.cooldown_min} />
    </div>
    <div class="field">
      <label for="pass-min">A pass lasts (minutes)</label>
      <input id="pass-min" type="number" min="0" max="60" step="any" bind:value={form.pass_min} />
    </div>
    <div class="field">
      <label for="pass-invoices">…or this many invoices</label>
      <input id="pass-invoices" type="number" min="1" max="100" bind:value={form.pass_invoices} />
    </div>
  </div>
</section>

<section class="card" aria-labelledby="s-checks">
  <h3 id="s-checks">Checks offered</h3>
  <div class="grid2">
    <fieldset>
      <legend>Puzzles, for people</legend>
      <label class="check"><input type="checkbox" bind:checked={form.random} /> Pick one at random for each check (recommended)</label>
      <div class="puzzle-kinds">
        {#each PUZZLES as p (p.kind)}
          <label class="check"><input type="checkbox" checked={form.puzzles.includes(p.kind)} onchange={() => toggle(p.kind)} /><span>{p.label}</span></label>
        {/each}
      </div>
    </fieldset>
    <fieldset>
      <legend>Work, for apps and agents</legend>
      <label class="check"><input type="checkbox" bind:checked={form.work} /> Accept work instead of a puzzle</label>
      <div class="field">
        <label for="work-bits">Work asked for (bits)</label>
        <input id="work-bits" type="number" min={WORK_BITS.min} max={WORK_BITS.max} bind:value={form.work_bits} disabled={!form.work} />
        <p class="hint">About 10 seconds on a phone at 24; it rises while spam continues, never above 28.</p>
      </div>
    </fieldset>
  </div>
  {#if noCheck}
    <p class="field-error" role="alert">A check needs something to offer: tick a puzzle or accept work, or set “When to check” to Never.</p>
  {/if}
</section>
