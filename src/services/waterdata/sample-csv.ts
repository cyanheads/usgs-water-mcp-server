/**
 * @fileoverview Validate Samples Data CSVs, including empty downloads with headers only.
 * @module services/waterdata/sample-csv
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { CsvError, parse } from 'csv-parse/sync';
import { sampleZoneOffset } from './site-local-time.js';

/** A deterministic schema or filter mismatch must not be retried or reported as an empty result. */
export function invalidSampleData(detail: string, cause?: unknown) {
  return serviceUnavailable(
    `USGS Samples Data API returned ${detail}.`,
    { reason: 'upstream_error', retryable: false },
    { cause },
  );
}

/** Select named columns at parse time. Preserve significant zeros and quoted commas and line breaks. */
export function sampleCsv<T extends z.ZodRawShape>(body: string, schema: z.ZodObject<T>) {
  let header = false;
  try {
    const rows = parse(body, {
      bom: true,
      cast: false,
      skip_empty_lines: true,
      columns: (names: string[]) => {
        const columns = new Set(names);
        if (columns.size !== names.length || Object.keys(schema.shape).some((k) => !columns.has(k)))
          throw invalidSampleData('unexpected CSV columns');
        header = true;
        return names.map((name) => (Object.hasOwn(schema.shape, name) ? name : false));
      },
    });
    if (!header) throw invalidSampleData('no CSV header');
    const parsed = z.array(schema).safeParse(rows);
    if (!parsed.success) throw invalidSampleData('an invalid CSV row', parsed.error);
    return parsed.data;
  } catch (error) {
    if (error instanceof CsvError) throw invalidSampleData('malformed CSV', error);
    throw error;
  }
}

/** Local clock components stay visible even when no UTC instant can be reconstructed. */
export const ActivityTimeSchema = z.object({
  Activity_StartDate: z.union([z.iso.date(), z.literal('')]),
  Activity_StartTime: z.union([z.iso.time(), z.literal('')]),
  Activity_StartTimeZone: z.string(),
});

/** No time implies a date only. No recognized offset implies an unresolved local clock. */
export function activityTime(row: z.infer<typeof ActivityTimeSchema>): string | null {
  const { Activity_StartDate: date, Activity_StartTime: time, Activity_StartTimeZone: zone } = row;
  if (!date || !time) return date || null;
  const offset = sampleZoneOffset(zone);
  return offset ? `${date}T${time}${offset}` : null;
}
