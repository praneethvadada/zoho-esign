import { logger } from '../../utils/logger.js';

/** Lets other modules follow signing progress without the signing engine knowing about them. */
const listeners = new Set();
export const onSigningChange = (listener) => listeners.add(listener);

/** Never throws; listeners also reconcile on a schedule, so a missed event is recovered. */
export async function signingChanged(documentId, status) {
  for (const listener of listeners) {
    try {
      await listener(Number(documentId), status);
    } catch (err) {
      logger.error({ err, documentId, status }, 'A signing listener failed');
    }
  }
}
