<script lang="ts">
  // The spam check: a puzzle to answer, or the device working. Shown by InvoiceCard.
  import { draftAnswer, toggleTile, turnBy, type Bitmap, type ChallengeActions, type ChallengeDraft, type ChallengeView, type Labels } from '@deadhop/client';
  import Picture from './Picture.svelte';

  let { view: v, labels, actions }: { view: ChallengeView; labels: Labels; actions: ChallengeActions } = $props();

  let draft = $state<ChallengeDraft>({ text: '', steps: 0, tiles: [] });
  const uid = $props.id();
  const answer = $derived(draftAnswer(v, draft));

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (answer !== null) void actions.answer(answer);
  }
</script>

<div class="deadhop-check" data-phase={v.working ? 'working' : 'challenge'}>
  <p class="deadhop-check-title">{v.title}</p>
  <p class="deadhop-check-intro">{v.intro}</p>
  {#if v.retry}<p class="deadhop-check-retry" role="alert">{v.retry}</p>{/if}
  {#if v.working}
    <p class="deadhop-status" role="status">{labels.checkWorking}</p>
    <div
      class="deadhop-check-progress"
      role="progressbar"
      aria-label={labels.checkWorking}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={v.percent}
      aria-valuetext={v.progressText}
    >
      <div class="deadhop-check-progress-bar" style:width={`${v.percent}%`}></div>
    </div>
    <p class="deadhop-check-note">{labels.checkWorkNote}</p>
    {#if v.canPuzzle}
      <button type="button" class="deadhop-check-another" onclick={() => actions.cancel()}>{labels.checkPuzzle}</button>
    {/if}
  {:else}
    <form class="deadhop-check-answer" onsubmit={submit} novalidate>
      {#if v.input === 'choose'}
        <p id={`${uid}-prompt`}>{v.prompt}</p>
        <div class="deadhop-check-tiles" role="group" aria-labelledby={`${uid}-prompt`}>
          {#each v.tiles as tile, i}
            <button
              type="button"
              class="deadhop-check-tile"
              aria-pressed={draft.tiles.includes(i)}
              aria-label={labels.checkTile(i + 1)}
              onclick={() => (draft.tiles = toggleTile(draft.tiles, i, v.choose))}
            >
              <Picture bitmap={tile} />
            </button>
          {/each}
        </div>
      {:else if v.input === 'turn'}
        <Picture bitmap={v.image as Bitmap} label={labels.checkPicture} turn={draft.steps * v.turnDegrees} />
        <p>{v.prompt}</p>
        <div class="deadhop-check-turn">
          <button type="button" class="deadhop-check-rotate" aria-label={labels.checkTurnLeft} onclick={() => (draft.steps = turnBy(draft.steps, -1))}>↺</button>
          <button type="button" class="deadhop-check-rotate" aria-label={labels.checkTurnRight} onclick={() => (draft.steps = turnBy(draft.steps, 1))}>↻</button>
        </div>
      {:else}
        <Picture bitmap={v.image as Bitmap} label={labels.checkPicture} />
        <label for={`${uid}-answer`}>{v.prompt}</label>
        <input
          id={`${uid}-answer`}
          name="answer"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          inputmode={v.input === 'number' ? 'numeric' : 'text'}
          maxlength={v.maxLength}
          bind:value={draft.text}
        />
      {/if}
      <button type="submit" class="deadhop-check-submit" disabled={answer === null}>{v.submit}</button>
    </form>
    <button type="button" class="deadhop-check-another" onclick={() => void actions.another()}>{labels.checkAnother}</button>
    {#if v.canWork}
      <button type="button" class="deadhop-check-work" onclick={() => void actions.work()}>{labels.checkWork}</button>
      <p class="deadhop-check-note">{labels.checkWorkNote}</p>
    {/if}
  {/if}
</div>
