'use client';
// Renders one checkout state. Shared by Invoice, InvoiceForm and PayButton.
import { useState, type ReactElement } from 'react';
import { NO_CHALLENGE_ACTIONS, challengeView, invoiceView, progressMessage, type Challenge as ChallengeData, type ChallengeActions, type CheckoutState, type Labels } from '@deadhop/client';
import { Challenge } from './Challenge.tsx';

export interface InvoiceCardProps {
  state: CheckoutState;
  labels: Labels;
  copy?: (text: string) => Promise<void>;
  /** What the spam check's buttons do: the checkout (`useCheckout`'s second value). */
  checkout?: ChallengeActions;
}


function clipboard(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}

export function InvoiceCard({ state, labels, copy = clipboard, checkout }: InvoiceCardProps): ReactElement | null {
  const [copied, setCopied] = useState(false);
  const check = challengeView(state, labels);
  if (check) {
    // Keyed by token: a new check starts with an empty answer.
    return <Challenge key={(state.challenge as ChallengeData).token} view={check} labels={labels} actions={checkout ?? NO_CHALLENGE_ACTIONS} />;
  }
  const progress = progressMessage(state);
  if (!state.invoice) {
    if (progress) {
      return (
        <div className="deadhop-invoice">
          <p className="deadhop-status" role="status">{progress}</p>
        </div>
      );
    }
    return state.error ? <p className="deadhop-error" role="alert">{state.error.message}</p> : null;
  }
  const v = invoiceView(state.invoice, state.now);
  return (
    <div className="deadhop-invoice" data-status={v.status}>
      <p className="deadhop-status" role="status">{v.statusLabel}</p>
      <p className="deadhop-amount">{v.amountBtc}</p>
      <p className="deadhop-sats">{v.amountSats}</p>
      {v.memo !== null && (
        <p className="deadhop-memo">
          <span className="deadhop-memo-label">{labels.memoNote}</span> <span>{v.memo}</span>
        </p>
      )}
      {v.payable && v.qr && (
        <>
          <a className="deadhop-qr" href={v.bip21} aria-label={labels.openInWallet}>
            <svg className="deadhop-qr-code" viewBox={`0 0 ${v.qr.size} ${v.qr.size}`} role="img" aria-label={labels.qr} shapeRendering="crispEdges">
              <rect width={v.qr.size} height={v.qr.size} fill="#ffffff" />
              <path d={v.qr.path} fill="#000000" />
            </svg>
          </a>
          <p className="deadhop-address">{v.address}</p>
          <button type="button" className="deadhop-copy" onClick={() => void copy(v.address).then(() => setCopied(true))}>
            {copied ? labels.copied : labels.copy}
          </button>
          {v.expiry && <p className="deadhop-expiry">{v.expiry}</p>}
        </>
      )}
      {v.received && <p className="deadhop-received">{v.received}</p>}
      {state.error && <p className="deadhop-error" role="alert">{state.error.message}</p>}
    </div>
  );
}
