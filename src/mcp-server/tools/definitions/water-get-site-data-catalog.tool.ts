/**
 * @fileoverview Discover per-site parameters, sensors, statistics, and UTC record bounds.
 * @module mcp-server/tools/definitions/water-get-site-data-catalog.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeHtml } from '@cyanheads/mcp-ts-core/utils';
import {
  canonicalSiteNumber,
  ParameterCdSchema,
  SITE_ALIASES,
  SiteNumberNoticeSchema,
  SiteNumberSchema,
  siteNumberNotice,
} from '@/services/waterdata/input-schemas.js';
import { SampleSummary } from '@/services/waterdata/sample-catalog.js';
import { getSiteDataCatalog } from '@/services/waterdata/site-data-catalog.js';

/** Escape Markdown syntax without changing values; entities preserve embedded line breaks. */
function scalar(value: string | boolean | number | null): string {
  if (value === null) return '`null`';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (value === '') return '`""`';
  let text = escapeHtml(value).replaceAll('\\', '\\\\');
  for (const punctuation of ['`', '*', '_', '[', ']'])
    text = text.replaceAll(punctuation, `\\${punctuation}`);
  text = text.replaceAll('\r', '&#13;').replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
  return value === value.trim() ? text : text.replaceAll(' ', '&#32;');
}

/** Per-site series metadata for planning a subsequent water_get_series call. */
export const waterGetSiteDataCatalog = tool('water_get_site_data_catalog', {
  description:
    'Discover a USGS site’s parameters, sensors, statistics, and UTC record bounds before calling water_get_series. Find site numbers with water_find_sites. Each row is a distinct series; metadata bounds may contain gaps and lag observations. For water_get_series, take YYYY-MM-DD from beginDate/endDate, pass the row’s seriesType, pass statCd only for daily rows, and pass a row’s timeSeriesId as methodId to request that exact series (water_get_readings and water_get_series report the same ID as methodId). Field-measurement series (hand-measured values, such as the levels of a well with no continuous sensor) list as seriesType "field" and annual-peak series as "peak". Rows with null seriesType are other computations, such as a water-year mean or maximum, and cannot be requested with water_get_series. Sample inventories follow OGC series in samples. Use seriesType "sample" to read them directly, then pass characteristicGroup or parameterCd to water_get_samples. Follow nextCursor with the same filters and limit until null.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    site: SiteNumberSchema,
    parameterCd: z
      .preprocess((value) => (value === '' ? undefined : value), ParameterCdSchema.optional())
      .describe('Optional 5-digit parameter code from water_list_parameters, e.g. "00060".'),
    seriesType: z
      .preprocess(
        (value) => (value === '' ? undefined : value),
        z.enum(['daily', 'instantaneous', 'field', 'peak', 'sample']).optional(),
      )
      .describe(
        'Limit to one series type: daily (computation period Daily), instantaneous (computation period Points), field-measurement series, or annual-peak series (computation Max At Event Time) under any period but Points. Use sample for discrete results grouped by characteristic. Omit to include all series and samples.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(100)
      .describe(
        'Maximum metadata rows per page (1–1000; default 100). Keep unchanged when using cursor.',
      ),
    cursor: z
      .string()
      .max(10_000)
      .optional()
      .describe(
        'Opaque nextCursor from the previous page; keep site, parameterCd, seriesType, and limit unchanged.',
      ),
  }),
  inputAliases: SITE_ALIASES,
  output: z.object({
    siteNumber: z.string().describe('USGS site number, preserving leading zeros.'),
    siteName: z.string().nullable().describe('Upstream site name, or null when unavailable.'),
    series: z
      .array(
        z
          .object({
            timeSeriesId: z
              .string()
              .describe(
                'Distinct series identifier — the OGC time-series ID (32 hexadecimal characters), or on a field row its field-measurement series ID (a hyphenated UUID); pass it as the water_get_series methodId, with this row’s seriesType.',
              ),
            parameterCd: z.string().describe('USGS parameter code for this series.'),
            parameterName: z.string().nullable().describe('Upstream parameter name, or null.'),
            primary: z
              .boolean()
              .nullable()
              .describe(
                'True for a USGS primary series, false for a non-primary series, null for field measurements or an absent or unrecognized flag. USGS retains provisional non-primary data for 120 days, so beginDate can reflect retention.',
              ),
            unit: z
              .string()
              .nullable()
              .describe(
                'Upstream unit of measure, or null; always null on a field row, whose metadata states none.',
              ),
            statCd: z
              .string()
              .nullable()
              .describe(
                'Statistic identifier, or null; pass only for daily water_get_series calls.',
              ),
            beginDate: z
              .string()
              .nullable()
              .describe(
                'Full UTC first-observation bound, or null; take YYYY-MM-DD for startDate.',
              ),
            endDate: z
              .string()
              .nullable()
              .describe(
                'Full UTC latest-observation bound, or null; take YYYY-MM-DD for endDate. May lag observations.',
              ),
            sublocation: z
              .string()
              .nullable()
              .describe('Upstream sensor/sublocation description, or null.'),
            webDescription: z.string().nullable().describe('Upstream series description, or null.'),
            computationPeriod: z
              .string()
              .nullable()
              .describe(
                'Raw upstream computation period (e.g. Daily, Points, Water Year), or null; null on a field row.',
              ),
            computation: z
              .string()
              .nullable()
              .describe(
                'Raw upstream computation (e.g. Mean, Instantaneous, Decumulated, Max At Event Time), or null; null on a field row.',
              ),
            readingType: z
              .string()
              .nullable()
              .describe(
                'Field rows only: the upstream reading type, one field series per type (e.g. ReferencePrimary for staff-gage readings, MeanGageHeight for the mean gage height of each discharge measurement, Discharge); null on every other row.',
              ),
            seriesType: z
              .enum(['daily', 'instantaneous', 'field', 'peak'])
              .nullable()
              .describe(
                'daily for the Daily period; instantaneous for the Points period, whatever the computation (Decumulated precipitation included); field for a field-measurement series; peak for the Max At Event Time computation (annual peaks) under any other period; null otherwise. Pass it as the water_get_series seriesType.',
              ),
          })
          .describe('One distinct sensor/statistic metadata record.'),
      )
      .describe(
        'One metadata page; distinct sensors/statistics remain separate. Empty when a known site has no matching rows.',
      ),
    samples: z
      .array(SampleSummary)
      .optional()
      .describe(
        'Sample summaries on this page. Continue after the OGC series or select seriesType "sample".',
      ),
    sampleNotice: z
      .string()
      .optional()
      .describe('Why sample discovery could not finish and how to retry.'),
    nextCursor: z
      .string()
      .nullable()
      .describe('Continuation for the same filters and limit, or null when no next page exists.'),
  }),
  enrichment: { notice: SiteNumberNoticeSchema },
  errors: [
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The monitoring location does not exist.',
      recovery: 'Find a valid site number with water_find_sites, then retry.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed or belongs to different filters or page size.',
      recovery: 'Omit cursor to restart, or reuse the original filters and limit.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The upstream request or shared 45-second deadline expired.',
      recovery: 'Retry after a short backoff; keep the same filters and cursor.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_error',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'USGS failed or returned malformed location, series or sample data.',
      recovery:
        'A server error usually clears: retry after a short backoff. An error marked not retryable means the upstream sent a response this server cannot read, and the same request will fail again.',
      retryable: true,
      thrownBy: 'service',
    },
  ],
  handler(input, ctx) {
    const notice = siteNumberNotice([input.site]);
    if (notice) ctx.enrich.notice(notice);
    return getSiteDataCatalog(
      { ...input, site: canonicalSiteNumber(input.site), includeSamples: true },
      ctx,
    );
  },
  format(result) {
    const lines = [
      `**siteNumber:** ${scalar(result.siteNumber)}`,
      `**siteName:** ${scalar(result.siteName)}`,
    ];
    for (const [index, row] of result.series.entries()) {
      lines.push('', `### Series ${index + 1}`);
      for (const [key, value] of Object.entries(row)) lines.push(`- **${key}:** ${scalar(value)}`);
    }
    if (result.series.length === 0) lines.push('', '**series:** []');
    if (result.samples?.length === 0) lines.push('', '**samples:** []');
    for (const [index, sample] of result.samples?.entries() ?? []) {
      lines.push('', `### Sample ${index + 1}`);
      for (const [key, value] of Object.entries(sample))
        lines.push(`- **${key}:** ${scalar(value)}`);
    }
    if (result.sampleNotice) lines.push('', `**sampleNotice:** ${scalar(result.sampleNotice)}`);
    lines.push('', `**nextCursor:** ${scalar(result.nextCursor)}`);
    return [{ type: 'text', text: lines.join('\n\n') }];
  },
});
