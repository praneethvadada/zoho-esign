import { useEffect, useRef } from 'react';

/** sessionStorage keys that bring a signer back after signing in the full window (see SigningComplete). */
export const SIGNING_TOKEN_KEY = 'signing-token'; // personal-link page: /sign#<token>
export const SIGNING_RETURN_KEY = 'signing-return'; // My documents: /my-documents?signer=<id>

/** Fired by My documents after a signature, so the sidebar count updates at once. */
export const MY_DOCUMENTS_CHANGED = 'my-documents:changed';

/**
 * Remember where to come back to if signing ends outside this page (the
 * "Open it in this window" fallback). Only one of the two is kept.
 */
export function rememberSigningReturn({ token, path }) {
  sessionStorage.removeItem(token ? SIGNING_RETURN_KEY : SIGNING_TOKEN_KEY);
  if (token) sessionStorage.setItem(SIGNING_TOKEN_KEY, token);
  else sessionStorage.setItem(SIGNING_RETURN_KEY, path);
}

/** The completion page inside the signing frame posts {type:'signing-finished', result} to this window. */
export function useSigningFinished(onFinished) {
  const callback = useRef(onFinished);
  useEffect(() => {
    callback.current = onFinished;
  });
  useEffect(() => {
    function onMessage(e) {
      if (e.origin !== window.location.origin || e.data?.type !== 'signing-finished') return;
      callback.current(e.data.result || 'signed');
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
}
