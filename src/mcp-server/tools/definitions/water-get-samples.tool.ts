/**
 * @fileoverview Read discrete USGS water-quality measurements and laboratory reporting limits.
 * @module mcp-server/tools/definitions/water-get-samples.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  ParameterCdListSchema,
  ParameterCdSchema,
  SITES_ALIASES,
  SiteNumberNoticeSchema,
  SiteNumberSchema,
} from '@/services/waterdata/input-schemas.js';
import { SAMPLE_GROUPS, sampleGroup, sampleResults } from '@/services/waterdata/sample-results.js';
import { SITE_BATCH_SIZE, SITE_LIST_MAX, splitSiteBatch } from '@/services/waterdata/site-batch.js';
import { resolveSites } from '@/services/waterdata/site-resolver.js';
import { startRequest } from '@/services/waterdata/water-data-client.js';
import { classifyWaterDataFailure } from '@/services/waterdata/water-data-errors.js';

const text = z.string().nullable();
const reportingLimit = z
  .object({
    type: text.describe('Limit type as reported.'),
    value: text.describe('Limit with reported precision.'),
    unit: text.describe('Unit of this limit.'),
  })
  .nullable();
const Sample = z
  .object({
    siteNumber: z.string().describe('Site number with leading zeros.'),
    monitoringLocationIdentifier: z.string().describe('Agency-prefixed location ID.'),
    activityId: z.string().describe('Sample activity ID shared by results from one collection.'),
    resultId: z.string().describe('USGS result measure ID.'),
    dateTime: text.describe(
      'Activity start with recorded offset, bare date without a time, or null for an unknown zone or missing date.',
    ),
    date: text.describe('Activity start date as recorded.'),
    time: text.describe('Local activity start time as recorded.'),
    timeZone: text.describe('Recorded time-zone abbreviation.'),
    activityType: text.describe('Activity type, including routine samples, blanks and replicates.'),
    medium: text.describe('Sample medium.'),
    mediumSubdivision: text.describe('Medium subdivision such as groundwater or surface water.'),
    parameterCd: text.describe('USGS parameter code.'),
    name: text.describe('Characteristic name as supplied by the provider.'),
    characteristic: text.describe('Standard characteristic name.'),
    characteristicGroup: text.describe('Group for a subsequent water_get_samples query.'),
    fraction: text.describe('Reported sample fraction, e.g. unfiltered.'),
    speciation: text.describe('Chemical basis, e.g. as N.'),
    value: text.describe('Reported result with original precision, null when blank.'),
    unit: text.describe('Result unit or, for a non-detect without one, the censoring unit.'),
    detection: text.describe(
      'Detection condition as reported. Only an explicit Not Detected marks a non-detect.',
    ),
    censoringLevel: text.describe('Value of the limit labeled Censoring Level.'),
    displayValue: text.describe(
      'Result with units, or a non-detect expressed with its censoring level when available.',
    ),
    qualifier: text.describe('Result qualifier codes.'),
    status: text.describe('Result status.'),
    measureType: text.describe('Result measure type.'),
    comment: text.describe('Result quality comment.'),
    methodId: text.describe('Analytical method identifier, unrelated to a sensor ID.'),
    methodContext: text.describe('Authority for the analytical method identifier.'),
    method: text.describe('Analytical method name.'),
    limitA: reportingLimit.describe('First detection or quantitation limit.'),
    limitB: reportingLimit.describe('Second detection or quantitation limit.'),
  })
  .describe('One discrete result, including quality-control samples. Missing fields are null.');

const siteList = z.array(z.string().describe('Site number with leading zeros.'));

/** Discrete samples are independent of continuous sensor and field-measurement series. */
export const waterGetSamples = tool('water_get_samples', {
  description:
    'Read discrete USGS water-quality sample results, including non-detects, field blanks and replicates. Find sites with water_find_sites hasDataTypeCd="qw". Choose either parameterCd or one characteristicGroup from water_get_site_data_catalog (seriesType="sample"). Use displayValue for reporting and activityType to distinguish quality controls. Page with nextOffset and unchanged filters. Narrow dates for large downloads.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    sites: z
      .array(SiteNumberSchema)
      .min(1)
      .max(SITE_LIST_MAX)
      .describe(
        `Up to ${SITE_LIST_MAX} site numbers. Reads the first ${SITE_BATCH_SIZE} distinct sites. Resubmit deferredSites separately.`,
      ),
    parameterCd: z
      .union([
        z
          .array(ParameterCdSchema.describe('One five-digit parameter code.'))
          .min(1)
          .describe('One or more codes.'),
        ParameterCdListSchema.describe('Comma-separated five-digit codes, e.g. "54117, 01049".'),
      ])
      .optional()
      .describe(
        'One or more codes from water_list_parameters as an array or comma-separated string, e.g. ["01049","54117"]. Omit when using characteristicGroup.',
      ),
    characteristicGroup: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        `One group instead of parameterCd. PFAS means Organics, PFAS. Groups: ${SAMPLE_GROUPS.join('; ')}.`,
      ),
    startDate: z.iso.date().optional().describe('First activity date, inclusive (YYYY-MM-DD).'),
    endDate: z.iso.date().optional().describe('Last activity date, inclusive (YYYY-MM-DD).'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(25)
      .describe('Results per page (default 25, maximum 500).'),
    offset: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe('Number of results to skip. Start at zero.'),
  }),
  inputAliases: { ...SITES_ALIASES, usgsPCode: 'parameterCd' },
  output: z.object({
    results: z.array(Sample).describe('Page in activity date, time and result ID order.'),
    total: z.number().int().describe('Matching results before paging for sites read.'),
    nextOffset: z
      .number()
      .int()
      .nullable()
      .describe('Pass as offset with the same filters, or null at the end.'),
    unknownSites: siteList.describe('Numbers absent from the monitoring location registry.'),
    noResultSites: siteList.describe(
      'Resolved sites with no matching results. Broaden the dates or check the sample catalog.',
    ),
    deferredSites: siteList.describe('Sites to resubmit in another call.'),
  }),
  enrichment: { notice: SiteNumberNoticeSchema },
  errors: [
    {
      reason: 'invalid_request',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The analyte selection or date range is invalid, or USGS rejected the query.',
      recovery:
        'Send either parameterCd or one characteristicGroup and check that startDate is no later than endDate.',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'A request or the shared 45-second deadline expired.',
      recovery: 'Retry after a pause with fewer sites or narrower dates.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_error',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'USGS failed or returned malformed sample data.',
      recovery: 'Retry after a short pause unless marked non-retryable.',
      retryable: true,
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const { parameterCd, characteristicGroup, startDate, endDate, limit, offset } = input;
    if (Boolean(parameterCd) === Boolean(characteristicGroup))
      throw ctx.fail(
        'invalid_request',
        'Choose exactly one of parameterCd and characteristicGroup.',
      );
    if (startDate && endDate && endDate < startDate)
      throw ctx.fail('invalid_request', 'endDate precedes startDate.');
    let filters: Parameters<typeof sampleResults>[1];
    if (parameterCd)
      filters = {
        codes: typeof parameterCd === 'string' ? parameterCd.split(',') : parameterCd,
        startDate,
        endDate,
      };
    else {
      const group = characteristicGroup && sampleGroup(characteristicGroup);
      if (!group)
        throw ctx.fail(
          'invalid_request',
          `Unknown characteristicGroup. Choose one of ${SAMPLE_GROUPS.join('; ')}.`,
        );
      filters = { group, startDate, endDate };
    }
    const { read, deferred, notice } = splitSiteBatch(input.sites);
    const request = startRequest(ctx, 'getSamples');
    try {
      const resolved = await resolveSites(read, request);
      const ids = new Map(
        Array.from(resolved.values(), (s) => [s.monitoringLocationId, s.siteNumber]),
      );
      const rows = ids.size ? await sampleResults(ids, filters, request) : [];
      rows.sort(
        (a, b) =>
          (a.date ?? '').localeCompare(b.date ?? '') ||
          (a.time ?? '').localeCompare(b.time ?? '') ||
          a.resultId.localeCompare(b.resultId),
      );
      const found = new Set(rows.map((row) => row.siteNumber));
      const total = rows.length;
      const messages = notice ? [notice] : [];
      if (!total)
        messages.push(
          'No matching results for the sites read. Check unknownSites or broaden the dates and consult water_get_site_data_catalog with seriesType="sample".',
        );
      else if (offset >= total)
        messages.push(
          `Offset ${offset} is past the last result. Use an offset from 0 to ${total - 1}.`,
        );
      if (messages.length) ctx.enrich.notice(messages.join(' '));
      return {
        results: rows.slice(offset, offset + limit),
        total,
        nextOffset: offset + limit < total ? offset + limit : null,
        unknownSites: read.filter((n) => !resolved.has(n)),
        noResultSites: read.filter((n) => resolved.has(n) && !found.has(n)),
        deferredSites: deferred,
      };
    } catch (error) {
      if (ctx.signal?.aborted) throw error;
      const failure = classifyWaterDataFailure(error);
      if (!failure) throw error;
      throw ctx.fail(failure.reason, failure.message, failure.data, { cause: error });
    }
  },
  format(result) {
    return [{ type: 'text', text: JSON.stringify(result) }];
  },
});
