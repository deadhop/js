<script context="module">
  let checks = 0;
</script>

<script>
  // The spam check: a puzzle to answer, or the device working. Shown by InvoiceCard.
  // Svelte 4 syntax (also runs under Svelte 5 in legacy mode).
  import { draftAnswer, toggleTile, turnBy } from '@deadhop/client';
  import Picture from './Picture.svelte';

  /** @type {import('@deadhop/client').ChallengeView} */
  export let view;
  /** @type {import('@deadhop/client').Labels} */
  export let labels;
  /** @type {import('@deadhop/client').ChallengeActions} */
  export let actions;

  const uid = `deadhop-check-${++checks}`;
  let text = '';
  let steps = 0;
  /** @type {number[]} */
  let tiles = [];
  $: answer = draftAnswer(view, { text, steps, tiles });

  function submit() {
    if (answer !== null) void actions.answer(answer);
  }
</script>

<div class="deadhop-check" data-phase={view.working ? 'working' : 'challenge'}>
  <p class="deadhop-check-title">{view.title}</p>
  <p class="deadhop-check-intro">{view.intro}</p>
  {#if view.retry}<p class="deadhop-check-retry" role="alert">{view.retry}</p>{/if}
  {#if view.working}
    <p class="deadhop-status" role="status">{labels.checkWorking}</p>
    <div
      class="deadhop-check-progress"
      role="progressbar"
      aria-label={labels.checkWorking}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={view.percent}
      aria-valuetext={view.progressText}
    >
      <div class="deadhop-check-progress-bar" style:width={`${view.percent}%`}></div>
    </div>
    <p class="deadhop-check-note">{labels.checkWorkNote}</p>
    {#if view.canPuzzle}
      <button type="button" class="deadhop-check-another" on:click={() => actions.cancel()}>{labels.checkPuzzle}</button>
    {/if}
  {:else}
    <form class="deadhop-check-answer" on:submit|preventDefault={submit} novalidate>
      {#if view.input === 'choose'}
        <p id={`${uid}-prompt`}>{view.prompt}</p>
        <div class="deadhop-check-tiles" role="group" aria-labelledby={`${uid}-prompt`}>
          {#each view.tiles as tile, i}
            <button
              type="button"
              class="deadhop-check-tile"
              aria-pressed={tiles.includes(i)}
              aria-label={labels.checkTile(i + 1)}
              on:click={() => (tiles = toggleTile(tiles, i, view.choose))}
            >
              <Picture bitmap={tile} />
            </button>
          {/each}
        </div>
      {:else if view.input === 'turn'}
        <Picture bitmap={view.image} label={labels.checkPicture} turn={steps * view.turnDegrees} />
        <p>{view.prompt}</p>
        <div class="deadhop-check-turn">
          <button type="button" class="deadhop-check-rotate" aria-label={labels.checkTurnLeft} on:click={() => (steps = turnBy(steps, -1))}>↺</button>
          <button type="button" class="deadhop-check-rotate" aria-label={labels.checkTurnRight} on:click={() => (steps = turnBy(steps, 1))}>↻</button>
        </div>
      {:else}
        <Picture bitmap={view.image} label={labels.checkPicture} />
        <label for={`${uid}-answer`}>{view.prompt}</label>
        <input
          id={`${uid}-answer`}
          name="answer"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          inputmode={view.input === 'number' ? 'numeric' : 'text'}
          maxlength={view.maxLength}
          bind:value={text}
        />
      {/if}
      <button type="submit" class="deadhop-check-submit" disabled={answer === null}>{view.submit}</button>
    </form>
    <button type="button" class="deadhop-check-another" on:click={() => void actions.another()}>{labels.checkAnother}</button>
    {#if view.canWork}
      <button type="button" class="deadhop-check-work" on:click={() => void actions.work()}>{labels.checkWork}</button>
      <p class="deadhop-check-note">{labels.checkWorkNote}</p>
    {/if}
  {/if}
</div>
