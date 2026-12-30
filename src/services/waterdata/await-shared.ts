/**
 * @fileoverview Bound one caller's wait without cancelling the other callers' load.
 * @module services/waterdata/await-shared
 */
import { timeout } from '@cyanheads/mcp-ts-core/errors';
import type { WaterDataRequest } from './water-data-client.js';

/** The service that started the load owns cancellation and retries. Each waiter owns its deadline. */
export async function awaitShared<T>(
  load: Promise<T>,
  { deadline, operation, signal }: WaterDataRequest,
  what: string,
): Promise<T> {
  const { promise: over, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    reject(
      timeout(
        `${operation} ran out of the ${deadline.budgetMs} ms budget for this call waiting for ${what}.`,
        {
          reason: 'retry_deadline_exceeded',
          deadlineMs: deadline.budgetMs,
          elapsedMs: deadline.elapsedMs(),
          retryAttempts: 0,
          operation,
        },
      ),
    );
  }, deadline.remainingMs());
  try {
    /** Even an already-cancelled waiter must observe a later rejection of the load it started. */
    return await Promise.race([over, load]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
