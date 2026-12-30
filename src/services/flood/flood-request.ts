/**
 * @fileoverview Keyless HTTP reads for the external flood products. A throttle stops work for its
 * own origin without consuming the rest of the USGS request budget.
 * @module services/flood/flood-request
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { deadlineExceeded, type WaterDataRequest } from '@/services/waterdata/water-data-client.js';

const resumeAt = new Map<string, number>();

/** Fail fast during an upstream cooldown, including when a retry was already queued. */
export function floodRequest<S extends z.ZodType>(url: URL, schema: S, request: WaterDataRequest) {
  const { ctx, deadline, operation, signal } = request;
  signal?.throwIfAborted();
  if (deadline.remainingMs() <= 0) throw deadlineExceeded(request, 0);
  const config = getServerConfig();
  return withRetry(
    async (attempt) => {
      if (deadline.remainingMs() <= 0) throw deadlineExceeded(request, 0);
      if ((resumeAt.get(url.origin) ?? 0) > Date.now()) {
        throw serviceUnavailable('Flood data service paused after a rate limit.', {
          retryable: false,
        });
      }
      let response: Response;
      try {
        response = await fetchWithTimeout(
          url.href,
          Math.min(config.requestTimeoutMs, deadline.remainingMs()),
          ctx,
          {
            signal: attempt.signal,
            redirect: 'manual',
            expectedStatuses: [404, 429],
            headers: { Accept: 'application/json', 'User-Agent': config.userAgent },
          },
        );
      } catch (error) {
        if (!(error instanceof McpError) || error.code !== JsonRpcErrorCode.RateLimited)
          throw error;
        const wait = typeof error.data?.retryAfter === 'number' ? error.data.retryAfter : 60;
        resumeAt.set(
          url.origin,
          Math.max(resumeAt.get(url.origin) ?? 0, Date.now() + Math.max(1, wait) * 1000),
        );
        throw serviceUnavailable(
          'Flood data service rate limited the request.',
          { retryable: false },
          { cause: error },
        );
      }
      const body = await response.text();
      let data: unknown;
      try {
        data = JSON.parse(body);
      } catch (cause) {
        throw serviceUnavailable('Unreadable flood data.', { retryable: false }, { cause });
      }
      const parsed = schema.safeParse(data);
      if (!parsed.success)
        throw serviceUnavailable(
          'Unexpected flood data.',
          { retryable: false },
          { cause: parsed.error },
        );
      return { data: parsed.data, headers: response.headers };
    },
    {
      context: ctx,
      operation,
      ...(signal ? { signal } : {}),
      deadlineMs: deadline.remainingMs(),
      maxRetries: 1,
      baseDelayMs: 500,
    },
  );
}

/** Only failures of the optional source degrade. Cancellation and implementation errors escape. */
export function checkFloodFailure(error: unknown, request: WaterDataRequest) {
  if (
    request.signal?.aborted ||
    !(error instanceof McpError) ||
    error.code === JsonRpcErrorCode.RequestCancelled
  )
    throw error;
  request.ctx.log.warning('Flood context unavailable', {
    operation: request.operation,
    code: error.code,
    status: error.data?.status,
  });
}

/** A missing publication and a failed lookup require different answers. */
export const FloodStatus = z.enum(['available', 'no_record', 'unavailable']);
