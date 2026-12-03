'use client';
// The spam check: a puzzle to answer, or the device working. Shown by InvoiceCard.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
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
function Picture({ bitmap, label, turn }: { bitmap: Bitmap; label?: string; turn?: number }): ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current as HTMLCanvasElement;
    paintBitmap(el, bitmap, checkPalette(el));
  }, [bitmap]);
  return (
    <canvas
      ref={canvas}
      className="deadhop-check-picture"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={turn === undefined ? undefined : { transform: `rotate(${turn}deg)` }}
    />
  );
}

export interface ChallengeProps {
  view: ChallengeView;
  labels: Labels;
  actions: ChallengeActions;
}

export function Challenge({ view: v, labels, actions }: ChallengeProps): ReactElement {
  const [draft, setDraft] = useState<ChallengeDraft>(EMPTY_DRAFT);
  const id = useId();
  const answer = draftAnswer(v, draft);
  const edit = (over: Partial<ChallengeDraft>) => setDraft((d) => ({ ...d, ...over }));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (answer !== null) void actions.answer(answer);
  }

  return (
    <div className="deadhop-check" data-phase={v.working ? 'working' : 'challenge'}>
      <p className="deadhop-check-title">{v.title}</p>
      <p className="deadhop-check-intro">{v.intro}</p>
      {v.retry && (
        <p className="deadhop-check-retry" role="alert">
          {v.retry}
        </p>
      )}
      {v.working ? (
        <>
          <p className="deadhop-status" role="status">
            {labels.checkWorking}
          </p>
          <div
            className="deadhop-check-progress"
            role="progressbar"
            aria-label={labels.checkWorking}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={v.percent}
            aria-valuetext={v.progressText}
          >
            <div className="deadhop-check-progress-bar" style={{ width: `${v.percent}%` }} />
          </div>
          <p className="deadhop-check-note">{labels.checkWorkNote}</p>
          {v.canPuzzle && (
            <button type="button" className="deadhop-check-another" onClick={() => actions.cancel()}>
              {labels.checkPuzzle}
            </button>
          )}
        </>
      ) : (
        <>
          <form className="deadhop-check-answer" onSubmit={submit} noValidate>
            {v.input === 'choose' ? (
              <>
                <p id={`${id}-prompt`}>{v.prompt}</p>
                <div className="deadhop-check-tiles" role="group" aria-labelledby={`${id}-prompt`}>
                  {v.tiles.map((tile, i) => (
                    <button
                      key={i}
                      type="button"
                      className="deadhop-check-tile"
                      aria-pressed={draft.tiles.includes(i)}
                      aria-label={labels.checkTile(i + 1)}
                      onClick={() => edit({ tiles: toggleTile(draft.tiles, i, v.choose) })}
                    >
                      <Picture bitmap={tile} />
                    </button>
                  ))}
                </div>
              </>
            ) : v.input === 'turn' ? (
              <>
                <Picture bitmap={v.image as Bitmap} label={labels.checkPicture} turn={draft.steps * v.turnDegrees} />
                <p>{v.prompt}</p>
                <div className="deadhop-check-turn">
                  <button type="button" className="deadhop-check-rotate" aria-label={labels.checkTurnLeft} onClick={() => edit({ steps: turnBy(draft.steps, -1) })}>
                    ↺
                  </button>
                  <button type="button" className="deadhop-check-rotate" aria-label={labels.checkTurnRight} onClick={() => edit({ steps: turnBy(draft.steps, 1) })}>
                    ↻
                  </button>
                </div>
              </>
            ) : (
              <>
                <Picture bitmap={v.image as Bitmap} label={labels.checkPicture} />
                <label htmlFor={`${id}-answer`}>{v.prompt}</label>
                <input
                  id={`${id}-answer`}
                  name="answer"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  inputMode={v.input === 'number' ? 'numeric' : 'text'}
                  maxLength={v.maxLength}
                  value={draft.text}
                  onChange={(e) => edit({ text: e.target.value })}
                />
              </>
            )}
            <button type="submit" className="deadhop-check-submit" disabled={answer === null}>
              {v.submit}
            </button>
          </form>
          <button type="button" className="deadhop-check-another" onClick={() => void actions.another()}>
            {labels.checkAnother}
          </button>
          {v.canWork && (
            <>
              <button type="button" className="deadhop-check-work" onClick={() => void actions.work()}>
                {labels.checkWork}
              </button>
              <p className="deadhop-check-note">{labels.checkWorkNote}</p>
            </>
          )}
        </>
      )}
    </div>
  );
}
