<script lang="ts">
  // The spam check on the create page: a puzzle to answer, or the device working.
  // What it shows comes from @deadhop/client's `challengeView`; the checkout does the rest.
  import { draftAnswer, toggleTile, turnBy, type Bitmap, type ChallengeActions, type ChallengeDraft, type ChallengeView, type Labels } from '@deadhop/client';
  import Picture from './Picture.svelte';

  let { view: v, labels, actions }: { view: ChallengeView; labels: Labels; actions: ChallengeActions } = $props();

  let draft = $state<ChallengeDraft>({ text: '', steps: 0, tiles: [] });
  const answer = $derived(draftAnswer(v, draft));

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (answer !== null) void actions.answer(answer);
  }
</script>

<div class="check" data-phase={v.working ? 'working' : 'challenge'}>
  <div class="check-head">
    <h3>{v.title}</h3>
    <button type="button" class="link" onclick={() => actions.cancel()}>{v.working && v.canPuzzle ? labels.checkPuzzle : 'Cancel'}</button>
  </div>
  <p class="muted">{v.intro}</p>
  {#if v.retry}<p class="warn" role="alert">{v.retry}</p>{/if}
  {#if v.working}
    <p role="status">{labels.checkWorking}</p>
    <div class="check-progress" role="progressbar" aria-label={labels.checkWorking} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v.percent} aria-valuetext={v.progressText}>
      <div style:width={`${v.percent}%`}></div>
    </div>
    <p class="hint">{`${v.progressText}. ${labels.checkWorkNote}`}</p>
  {:else}
    <form class="check-answer" onsubmit={submit} novalidate>
      {#if v.input === 'choose'}
        <p id="check-prompt">{v.prompt}</p>
        <div class="check-tiles" role="group" aria-labelledby="check-prompt">
          {#each v.tiles as tile, i (i)}
            <button type="button" class="check-tile" aria-pressed={draft.tiles.includes(i)} aria-label={labels.checkTile(i + 1)} onclick={() => (draft.tiles = toggleTile(draft.tiles, i, v.choose))}>
              <Picture bitmap={tile} />
            </button>
          {/each}
        </div>
      {:else if v.input === 'turn'}
        <Picture bitmap={v.image as Bitmap} label={labels.checkPicture} turn={draft.steps * v.turnDegrees} />
        <p>{v.prompt}</p>
        <div class="check-turn">
          <button type="button" aria-label={labels.checkTurnLeft} onclick={() => (draft.steps = turnBy(draft.steps, -1))}>↺</button>
          <button type="button" aria-label={labels.checkTurnRight} onclick={() => (draft.steps = turnBy(draft.steps, 1))}>↻</button>
        </div>
      {:else}
        <Picture bitmap={v.image as Bitmap} label={labels.checkPicture} />
        <label for="check-answer">{v.prompt}</label>
        <input
          id="check-answer"
          class="mono"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          inputmode={v.input === 'number' ? 'numeric' : 'text'}
          maxlength={v.maxLength}
          bind:value={draft.text}
        />
      {/if}
      <div class="test-row">
        <button type="submit" class="primary" disabled={answer === null}>{v.submit}</button>
        <button type="button" onclick={() => void actions.another()}>{labels.checkAnother}</button>
      </div>
    </form>
    {#if v.canWork}
      <button type="button" class="link" onclick={() => void actions.work()}>{labels.checkWork}</button>
      <p class="hint">{labels.checkWorkNote}</p>
    {/if}
  {/if}
</div>
