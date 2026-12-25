import { useEffect } from 'react';
import { SIGNING_RETURN_KEY, SIGNING_TOKEN_KEY } from '../lib/signing.js';

const RESULTS = new Set(['signed', 'completed', 'declined', 'later']);

/**
 * Where the signing service sends a signer when they finish (see redirect_pages).
 * - Inside the signing frame: tell the parent page, which shows the outcome.
 * - In the full window: go back to the page the signer started from (My
 *   documents, or their personal-link page), which refreshes status.
 */
export function SigningComplete() {
  const raw = new URLSearchParams(window.location.search).get('result');
  const result = RESULTS.has(raw) ? raw : 'signed';
  const framed = window.self !== window.top;

  useEffect(() => {
    if (framed) {
      window.parent.postMessage({ type: 'signing-finished', result }, window.location.origin);
      return;
    }
    const back = sessionStorage.getItem(SIGNING_RETURN_KEY);
    const token = sessionStorage.getItem(SIGNING_TOKEN_KEY);
    sessionStorage.removeItem(SIGNING_RETURN_KEY);
    sessionStorage.removeItem(SIGNING_TOKEN_KEY);
    // Only a path on this site (never another origin).
    if (back && /^\/my-documents(\?|$)/.test(back)) window.location.replace(`${back}${back.includes('?') ? '&' : '?'}result=${result}`);
    else if (token) window.location.replace(`/sign?result=${result}#${token}`);
  }, [framed, result]);

  const text = {
    signed: 'Thank you. Your signature has been recorded.',
    completed: 'Thank you. The document has been signed by everyone.',
    declined: 'You declined to sign. The sender has been told.',
    later: 'No problem. Use the link in your email whenever you are ready to sign.',
  }[result];

  return (
    <div className="public-shell">
      <main className="public-main">
        <section className="card public-card">
          <div className="public-message">
            <h1>{framed ? 'Finishing…' : text}</h1>
            {!framed && <p className="muted">You can close this window.</p>}
          </div>
        </section>
      </main>
    </div>
  );
}
