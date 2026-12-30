/**
 * @fileoverview Page through OGC series metadata and sample inventory for one monitoring location
 * with filter-bound cursors and one deadline for the call.
 * @module services/waterdata/site-data-catalog
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { SERIES_TYPES, type SeriesType } from '@/services/waterdata/types.js';
import { PEAK_COMPUTATION } from './observation-series.js';
import type { RequestDeadline } from './request-deadline.js';
import { type SampleSummary, sampleCatalog } from './sample-catalog.js';
import { type ResolvedSite, resolveSites } from './site-resolver.js';
import {
  fetchOgcPage,
  ogcItemsUrl,
  startRequest,
  type WaterDataRequest,
} from './water-data-client.js';
import { classifyWaterDataFailure } from './water-data-errors.js';

/**
 * The metadata collections the catalog lists, in paging order: `time-series` is
 * `time-series-metadata`, `field` is `field-measurements-metadata`.
 */
const COLLECTIONS = {
  'time-series': 'time-series-metadata',
  field: 'field-measurements-metadata',
} as const;
type CatalogCollection = keyof typeof COLLECTIONS;

const NullableText = z.string().nullish();
const FieldSeriesSchema = z.object({
  id: z.string().min(1),
  properties: z.object({
    parameter_code: z.string(),
    parameter_name: NullableText,
    begin: NullableText,
    end: NullableText,
    sublocation_identifier: NullableText,
    reading_type: NullableText,
  }),
});
const SeriesSchema = z.object({
  id: z.string().min(1),
  properties: z.object({
    parameter_code: z.string(),
    parameter_name: NullableText,
    unit_of_measure: NullableText,
    primary: z.unknown().optional(),
    statistic_id: NullableText,
    begin: NullableText,
    end: NullableText,
    sublocation_identifier: NullableText,
    web_description: NullableText,
    computation_period_identifier: NullableText,
    computation_identifier: NullableText,
  }),
});
const OffsetSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const CursorSchema = z
  .object({
    version: z.literal(2),
    site: z.string(),
    parameterCd: z.string().nullable(),
    seriesType: z.enum([...SERIES_TYPES, 'sample']).nullable(),
    limit: z.number().int(),
    collection: z.enum(['time-series', 'field', 'sample']),
    offset: OffsetSchema,
  })
  .strict();

/** A single catalog request; a cursor is usable only with the same filters and page size. */
export interface SiteCatalogParams {
  cursor?: string | undefined;
  /** The public catalog includes discrete samples. Series recovery reads only OGC data. */
  includeSamples?: boolean;
  limit: number;
  parameterCd?: string | undefined;
  seriesType?: SeriesType | 'sample' | undefined;
  site: string;
}

/** A sensor/statistic's metadata, preserving unavailable upstream values as null. */
export interface SiteCatalogSeries {
  beginDate: string | null;
  /** The `time-series-metadata` computation (`Mean`, `Instantaneous`, `Decumulated`, `Max At Event Time`); null on a field series. */
  computation: string | null;
  /** The `time-series-metadata` computation period (`Daily`, `Points`, `Water Year`); null on a field series. */
  computationPeriod: string | null;
  endDate: string | null;
  parameterCd: string;
  parameterName: string | null;
  /** Only an explicit null in time-series metadata establishes non-primary status. */
  primary: boolean | null;
  /** A field series' reading type (`ReferencePrimary`, `MeanGageHeight`, `Discharge`); null on the others. */
  readingType: string | null;
  /** The `water_get_series` type that reads the series; null for a computation it does not read. */
  seriesType: SeriesType | null;
  statCd: string | null;
  sublocation: string | null;
  /** The series ID: 32 hex digits from `time-series-metadata`, a UUID from `field-measurements-metadata`. */
  timeSeriesId: string;
  /** Null on a field series, whose metadata states none. */
  unit: string | null;
  webDescription: string | null;
}

/** Where a page starts: a collection and the offset into it. */
type Position = Pick<z.infer<typeof CursorSchema>, 'collection' | 'offset'>;

/** The collections a `seriesType` filter reads, in paging order. */
function collectionsFor({
  seriesType,
  includeSamples,
}: SiteCatalogParams): Position['collection'][] {
  if (seriesType === 'sample' || seriesType === 'field') return [seriesType];
  if (seriesType) return ['time-series'];
  return includeSamples ? ['time-series', 'field', 'sample'] : ['time-series', 'field'];
}

/** One page; no total or observation count is inferred from metadata. */
export interface SiteDataCatalog {
  nextCursor: string | null;
  sampleNotice?: string;
  samples?: z.infer<typeof SampleSummary>[];
  series: SiteCatalogSeries[];
  siteName: string | null;
  siteNumber: string;
}

/** Bind continuation to the exact request that generated it. */
function binding(params: SiteCatalogParams) {
  return {
    version: 2 as const,
    site: params.site,
    parameterCd: params.parameterCd ?? null,
    seriesType: params.seriesType ?? null,
    limit: params.limit,
  };
}

/** Decode only bounded data, never a URL to fetch. */
function cursorPosition(params: SiteCatalogParams): Position | undefined {
  if (!params.cursor) return undefined;
  try {
    const decoded = Buffer.from(params.cursor, 'base64url');
    if (decoded.toString('base64url') !== params.cursor) throw new Error('Invalid base64url');
    const cursor = CursorSchema.parse(JSON.parse(decoded.toString('utf8')));
    const { collection, offset, ...filters } = cursor;
    if (JSON.stringify(filters) !== JSON.stringify(binding(params)))
      throw new Error('filter mismatch');
    if (!collectionsFor(params).includes(collection)) throw new Error('collection mismatch');
    return { collection, offset };
  } catch {
    throw validationError(
      'The catalog cursor is malformed or belongs to different filters or limit.',
      { reason: 'invalid_cursor' },
    );
  }
}

function encodeCursor(params: SiteCatalogParams, { collection, offset }: Position): string {
  const cursor = { ...binding(params), collection, offset: OffsetSchema.parse(offset) };
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

/**
 * The type a `time-series-metadata` row reads as, by the collection that serves its values:
 * `daily` a Daily period, `continuous` every Points period whatever its computation (decumulated
 * precipitation, an annual maximum filed as points), `peaks` the peak computation under any other
 * period.
 */
function seriesType(
  p: z.infer<typeof SeriesSchema>['properties'],
): SiteCatalogSeries['seriesType'] {
  if (p.computation_period_identifier === 'Daily') return 'daily';
  if (p.computation_period_identifier === 'Points') return 'instantaneous';
  return p.computation_identifier === PEAK_COMPUTATION ? 'peak' : null;
}

function timeSeriesRow({ id, properties: p }: z.infer<typeof SeriesSchema>): SiteCatalogSeries {
  return {
    timeSeriesId: id,
    parameterCd: p.parameter_code,
    parameterName: p.parameter_name ?? null,
    unit: p.unit_of_measure ?? null,
    primary: p.primary === 'Primary' ? true : p.primary === null ? false : null,
    statCd: p.statistic_id ?? null,
    beginDate: p.begin ?? null,
    endDate: p.end ?? null,
    sublocation: p.sublocation_identifier ?? null,
    webDescription: p.web_description ?? null,
    computationPeriod: p.computation_period_identifier ?? null,
    computation: p.computation_identifier ?? null,
    readingType: null,
    seriesType: seriesType(p),
  };
}

function fieldRow({ id, properties: p }: z.infer<typeof FieldSeriesSchema>): SiteCatalogSeries {
  return {
    timeSeriesId: id,
    parameterCd: p.parameter_code,
    parameterName: p.parameter_name ?? null,
    unit: null,
    primary: null,
    statCd: null,
    beginDate: p.begin ?? null,
    endDate: p.end ?? null,
    sublocation: p.sublocation_identifier ?? null,
    webDescription: null,
    computationPeriod: null,
    computation: null,
    readingType: p.reading_type ?? null,
    seriesType: 'field',
  };
}

/** The `time-series-metadata` filters a `seriesType` other than `field` adds. */
function timeSeriesFilters(seriesType: SiteCatalogParams['seriesType']): [string, string][] {
  switch (seriesType) {
    case 'daily':
      return [['computation_period_identifier', 'Daily']];
    case 'instantaneous':
      return [['computation_period_identifier', 'Points']];
    case 'peak':
      // Three series nationwide carry the peak computation under Points; `continuous` serves those.
      return [
        ['computation_identifier', PEAK_COMPUTATION],
        ['filter-lang', 'cql2-text'],
        [
          'filter',
          "computation_period_identifier <> 'Points' OR computation_period_identifier IS NULL",
        ],
      ];
    default:
      return [];
  }
}

/**
 * Read up to `limit` rows of one collection's metadata for `site` from `offset`. A read the
 * caller's cursor positioned turns an upstream rejection of its offset into `invalid_cursor`.
 */
async function readPage(
  params: SiteCatalogParams,
  site: ResolvedSite,
  collection: CatalogCollection,
  offset: number,
  limit: number,
  request: WaterDataRequest,
): Promise<{ hasNext: boolean; rows: SiteCatalogSeries[] }> {
  const query = new URLSearchParams({
    monitoring_location_id: site.monitoringLocationId,
    limit: String(limit),
  });
  if (params.parameterCd) query.set('parameter_code', params.parameterCd);
  if (collection === 'time-series')
    for (const [key, value] of timeSeriesFilters(params.seriesType)) query.set(key, value);
  if (offset) query.set('offset', String(offset));
  const name = COLLECTIONS[collection];
  try {
    const url = ogcItemsUrl(name, query);
    if (collection === 'field') {
      const page = await fetchOgcPage(name, url, FieldSeriesSchema, request);
      return { hasNext: page.nextUrl !== null, rows: page.features.map(fieldRow) };
    }
    const page = await fetchOgcPage(name, url, SeriesSchema, request);
    return { hasNext: page.nextUrl !== null, rows: page.features.map(timeSeriesRow) };
  } catch (error) {
    const cursorRejected =
      offset > 0 && error instanceof McpError && error.data?.reason === 'invalid_request';
    if (cursorRejected)
      throw validationError(
        'USGS rejected the continuation cursor. Restart the catalog without cursor.',
        { reason: 'invalid_cursor' },
        { cause: error },
      );
    throw error;
  }
}

/**
 * Resolve the site and read one page of its series metadata within one deadline (45 seconds unless
 * the caller passes its own), retries and body parsing included. The pages run through `time-series-metadata`, then
 * `field-measurements-metadata` (a `seriesType` filter reads only the one that holds it): a page
 * that ends the first collection with room left fills from the second. Public pages continue into
 * sample inventory, while internal series recovery only reads OGC metadata.
 *
 * @throws {McpError} `not_found` (no location has the number), `invalid_cursor`, `upstream_timeout`,
 * `upstream_error`; a rate limit (`RateLimited`), a rejected `USGS_API_KEY`
 * (`ConfigurationError`), and caller cancellation pass through unchanged.
 */
export async function getSiteDataCatalog(
  params: SiteCatalogParams,
  ctx: Context,
  deadline?: RequestDeadline,
): Promise<SiteDataCatalog> {
  const resumed = cursorPosition(params);
  const collections = collectionsFor(params);
  const first = resumed ? collections.indexOf(resumed.collection) : 0;
  const request = startRequest(ctx, 'getSiteDataCatalog', deadline);
  try {
    const site = (await resolveSites([params.site], request)).get(params.site);
    if (!site) throw notFound(`USGS site ${params.site} was not found.`, { reason: 'not_found' });
    const result: SiteDataCatalog = {
      siteNumber: params.site,
      siteName: site.siteName,
      series: [],
      nextCursor: null,
    };
    for (const collection of collections.slice(first)) {
      const offset = resumed?.collection === collection ? resumed.offset : 0;
      const room = params.limit - result.series.length;
      if (room <= 0) {
        result.nextCursor = encodeCursor(params, { collection, offset });
        break;
      }
      if (collection === 'sample') {
        try {
          const rows = await sampleCatalog(site, params.parameterCd, request);
          const end = offset + room;
          result.samples = rows.slice(offset, end);
          if (end < rows.length)
            result.nextCursor = encodeCursor(params, { collection, offset: end });
        } catch (error) {
          // A rejected optional Samples lookup cannot invalidate OGC rows already read.
          if (ctx.signal?.aborted || !result.series.length) throw error;
          const rateLimited =
            error instanceof McpError && error.code === JsonRpcErrorCode.RateLimited;
          if (!rateLimited && !classifyWaterDataFailure(error)) throw error;
          result.sampleNotice =
            'Sample inventory unavailable on this page. Follow nextCursor to retry the sample lookup.';
          result.nextCursor = encodeCursor(params, { collection, offset });
        }
        break;
      }
      let page: Awaited<ReturnType<typeof readPage>>;
      try {
        page = await readPage(params, site, collection, offset, room, request);
      } catch (error) {
        // A failed field fill preserves the first collection. The next call reads field directly.
        if (ctx.signal?.aborted || collection === collections[first]) throw error;
        ctx.log.warning('Field-series fill failed; the page ends at the time series', {
          site: params.site,
          error: error instanceof Error ? error.message : String(error),
        });
        result.nextCursor = encodeCursor(params, { collection, offset });
        break;
      }
      result.series.push(...page.rows);
      if (page.hasNext) {
        // Offset paging keeps position stable when upstream switches continuation styles.
        result.nextCursor = encodeCursor(params, { collection, offset: offset + page.rows.length });
        break;
      }
    }
    return result;
  } catch (error) {
    if (ctx.signal?.aborted) throw error;
    if (
      error instanceof McpError &&
      (error.data?.reason === 'not_found' || error.data?.reason === 'invalid_cursor')
    )
      throw error;
    const failure = classifyWaterDataFailure(error);
    if (!failure) throw error;
    if (failure.reason === 'upstream_timeout')
      throw timeout(
        failure.message,
        { ...failure.data, reason: 'upstream_timeout' },
        { cause: error },
      );
    throw serviceUnavailable(
      failure.message,
      { ...failure.data, reason: 'upstream_error' },
      { cause: error },
    );
  }
}
