// The spam check: a puzzle to answer, or the device working. Shown by InvoiceCard.
import { For, Match, Show, Switch, createEffect, createSignal, createUniqueId, type JSX } from 'solid-js';
import {
  EMPTY_DRAFT,
  checkPalette,
  draftAnswer,
  paintBitmap,
  toggleTile,
  turnBy,
  type Bitmap,
  type ChallengeActions,
  type ChallengeDraft,
  type ChallengeView,
  type Labels,
} from '@deadhop/client';

/** A puzzle picture, painted pixel by pixel. */
function Picture(props: { bitmap: Bitmap; label?: string; turn?: number }): JSX.Element {
  let canvas!: HTMLCanvasElement;
  createEffect(() => paintBitmap(canvas, props.bitmap, checkPalette(canvas)));
  return (
    <canvas
      ref={(el) => (canvas = el)}
      class="deadhop-check-picture"
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : 'true'}
      style={props.turn === undefined ? undefined : { transform: `rotate(${props.turn}deg)` }}
    />
  );
}

export interface ChallengeProps {
  view: ChallengeView;
  labels: Labels;
  actions: ChallengeActions;
}

export function Challenge(props: ChallengeProps): JSX.Element {
  const [draft, setDraft] = createSignal<ChallengeDraft>(EMPTY_DRAFT);
  const id = createUniqueId();
  const answer = () => draftAnswer(props.view, draft());
  const edit = (over: Partial<ChallengeDraft>) => setDraft((d) => ({ ...d, ...over }));

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const a = answer();
    if (a !== null) void props.actions.answer(a);
  }

  return (
    <div class="deadhop-check" data-phase={props.view.working ? 'working' : 'challenge'}>
      <p class="deadhop-check-title">{props.view.title}</p>
      <p class="deadhop-check-intro">{props.view.intro}</p>
      <Show when={props.view.retry}>
        {(retry) => (
          <p class="deadhop-check-retry" role="alert">
            {retry()}
          </p>
        )}
      </Show>
      <Show
        when={!props.view.working}
        fallback={
          <>
            <p class="deadhop-status" role="status">
              {props.labels.checkWorking}
            </p>
            <div
              class="deadhop-check-progress"
              role="progressbar"
              aria-label={props.labels.checkWorking}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={props.view.percent}
              aria-valuetext={props.view.progressText}
            >
              <div class="deadhop-check-progress-bar" style={{ width: `${props.view.percent}%` }} />
            </div>
            <p class="deadhop-check-note">{props.labels.checkWorkNote}</p>
            <Show when={props.view.canPuzzle}>
              <button type="button" class="deadhop-check-another" onClick={() => props.actions.cancel()}>
                {props.labels.checkPuzzle}
              </button>
            </Show>
          </>
        }
      >
        <form class="deadhop-check-answer" onSubmit={submit} novalidate>
          <Switch
            fallback={
              <>
                <Picture bitmap={props.view.image as Bitmap} label={props.labels.checkPicture} />
                <label for={`${id}-answer`}>{props.view.prompt}</label>
                <input
                  id={`${id}-answer`}
                  name="answer"
                  autocomplete="off"
                  autocapitalize="characters"
                  spellcheck={false}
                  inputmode={props.view.input === 'number' ? 'numeric' : 'text'}
                  maxLength={props.view.maxLength}
                  value={draft().text}
                  onInput={(e) => edit({ text: e.currentTarget.value })}
                />
              </>
            }
          >
            <Match when={props.view.input === 'choose'}>
              <p id={`${id}-prompt`}>{props.view.prompt}</p>
              <div class="deadhop-check-tiles" role="group" aria-labelledby={`${id}-prompt`}>
                <For each={props.view.tiles}>
                  {(tile, i) => (
                    <button
                      type="button"
                      class="deadhop-check-tile"
                      aria-pressed={draft().tiles.includes(i())}
                      aria-label={props.labels.checkTile(i() + 1)}
                      onClick={() => edit({ tiles: toggleTile(draft().tiles, i(), props.view.choose) })}
                    >
                      <Picture bitmap={tile} />
                    </button>
                  )}
                </For>
              </div>
            </Match>
            <Match when={props.view.input === 'turn'}>
              <Picture bitmap={props.view.image as Bitmap} label={props.labels.checkPicture} turn={draft().steps * props.view.turnDegrees} />
              <p>{props.view.prompt}</p>
              <div class="deadhop-check-turn">
                <button type="button" class="deadhop-check-rotate" aria-label={props.labels.checkTurnLeft} onClick={() => edit({ steps: turnBy(draft().steps, -1) })}>
                  ↺
                </button>
                <button type="button" class="deadhop-check-rotate" aria-label={props.labels.checkTurnRight} onClick={() => edit({ steps: turnBy(draft().steps, 1) })}>
                  ↻
                </button>
              </div>
            </Match>
          </Switch>
          <button type="submit" class="deadhop-check-submit" disabled={answer() === null}>
            {props.view.submit}
          </button>
        </form>
        <button type="button" class="deadhop-check-another" onClick={() => void props.actions.another()}>
          {props.labels.checkAnother}
        </button>
        <Show when={props.view.canWork}>
          <button type="button" class="deadhop-check-work" onClick={() => void props.actions.work()}>
            {props.labels.checkWork}
          </button>
          <p class="deadhop-check-note">{props.labels.checkWorkNote}</p>
        </Show>
      </Show>
    </div>
  );
}
