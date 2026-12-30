/**
 * @fileoverview Why a series query matched no records, read from the site's series catalog: an
 * unknown site, a parameter the site has no series of, one it holds under another series type or
 * statistic, dates outside the listed range, or a gap inside it.
 * @module services/waterdata/empty-series
 */
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { startDeadline } from './request-deadline.js';
import {
  getSiteDataCatalog,
  type SiteCatalogSeries,
  type SiteDataCatalog,
} from './site-data-catalog.js';
import { SERIES_TYPES, type SeriesType } from './types.js';
import type { WaterDataRequest } from './water-data-client.js';

/**
 * The catalog read's own budget. The caller already has its answer (no records) and waits only for
 * the reason, so a hung catalog must not hold it for the rest of the call's budget.
 */
const CATALOG_BUDGET_MS = 10_000;

/** One page holds every series a site has of one parameter: the most listed for any site is 36. */
const CATALOG_PAGE_LIMIT = 1_000;

const HOUR_MS = 3_600_000;

/** The query that matched no records, its site number canonical. */
export interface EmptySeriesQuery {
  /** Last site-local day requested (YYYY-MM-DD). */
  endDate: string;
  methodId?: string | undefined;
  parameterCd: string;
  seriesType: SeriesType;
  site: string;
  /** First site-local day requested (YYYY-MM-DD). */
  startDate: string;
  /** The daily statistic requested; other series types carry none to compare. */
  statCd?: string | undefined;
}

/** What to tell the caller: why nothing matched, and what to send instead. */
export interface EmptySeriesReason {
  hint: string;
  message: string;
}

/** Catalog series a caller requests the same way: one series type, and one statistic if daily. */
interface SeriesGroup {
  rows: [SiteCatalogSeries, ...SiteCatalogSeries[]];
  /** Null for the computations water_get_series does not read. */
  seriesType: SeriesType | null;
  /** Null for every type but daily: the catalog states a statistic on instantaneous rows that the tool does not select by. */
  statCd: string | null;
}

/** A catalog row's record bounds as written (UTC); undefined unless both are recorded. */
function bounds(row: SiteCatalogSeries): { begin: string; end: string } | undefined {
  const { beginDate: begin, endDate: end } = row;
  if (!begin || !end || Number.isNaN(Date.parse(begin)) || Number.isNaN(Date.parse(end))) return;
  return { begin, end };
}

/**
 * Whether no record of `row` can fall in the requested days. The days are site-local and the bounds
 * UTC, so the request is widened by the furthest offsets in use, UTC+14 to UTC-12; a row without
 * bounds is never outside.
 */
function isOutside(row: SiteCatalogSeries, { startDate, endDate }: EmptySeriesQuery): boolean {
  const range = bounds(row);
  if (!range) return false;
  const from = Date.parse(`${startDate}T00:00:00Z`) - 14 * HOUR_MS;
  const until = Date.parse(`${endDate}T00:00:00Z`) + 36 * HOUR_MS;
  return Date.parse(range.end) < from || Date.parse(range.begin) >= until;
}

/** Whether the dates a caller sees listed for `row` overlap the dates they requested. */
function overlaps(row: SiteCatalogSeries, { startDate, endDate }: EmptySeriesQuery): boolean {
  const range = bounds(row);
  return !!range && range.begin.slice(0, 10) <= endDate && range.end.slice(0, 10) >= startDate;
}

/** The rows' dates as text: overlapping ranges merged, and rows without both bounds counted apart. */
function describeDates(rows: SiteCatalogSeries[]): string {
  const ranges = rows.flatMap((row) => bounds(row) ?? []);
  ranges.sort((a, b) => (a.begin < b.begin ? -1 : 1));
  const merged: { begin: string; end: string }[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (!last || range.begin > last.end) merged.push({ ...range });
    else if (range.end > last.end) last.end = range.end;
  }
  const parts = merged.map(({ begin, end }) => `${begin.slice(0, 10)} to ${end.slice(0, 10)}`);
  const undated = rows.length - ranges.length;
  if (undated > 0)
    parts.push(`${merged.length > 0 ? `${undated} with ` : ''}dates not recorded in the catalog`);
  return parts.join(', ');
}

function groupOf(row: SiteCatalogSeries): SeriesGroup {
  const { seriesType } = row;
  return { seriesType, statCd: seriesType === 'daily' ? row.statCd : null, rows: [row] };
}

/** Rows as the groups a caller can request, in {@link SERIES_TYPES} order, unreadable ones last. */
function groupSeries(rows: SiteCatalogSeries[]): SeriesGroup[] {
  const groups = new Map<string, SeriesGroup>();
  for (const row of rows) {
    const single = groupOf(row);
    const key = row.seriesType ? `${row.seriesType} ${single.statCd}` : computationName(row);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, single);
  }
  const rank = ({ seriesType }: SeriesGroup) =>
    seriesType ? SERIES_TYPES.indexOf(seriesType) : SERIES_TYPES.length;
  return [...groups.values()].sort(
    (a, b) => rank(a) - rank(b) || (a.statCd ?? '').localeCompare(b.statCd ?? ''),
  );
}

function computationName({ computationPeriod, computation }: SiteCatalogSeries): string {
  return [computationPeriod, computation].filter(Boolean).join(' ') || 'unnamed';
}

/** The inputs that request a readable group. */
function selector({ seriesType, statCd }: SeriesGroup): string {
  return `seriesType="${seriesType}"${statCd ? ` with statCd="${statCd}"` : ''}`;
}

/** A group with its statistic name, series count, and dates. */
function describeGroup(group: SeriesGroup): string {
  const { rows, seriesType } = group;
  const statistic = seriesType === 'daily' ? rows[0].computation : null;
  const count = rows.length > 1 ? `${rows.length} series` : null;
  const facts = [statistic, count, describeDates(rows)].filter(Boolean).join(', ');
  return seriesType
    ? `${selector(group)} (${facts})`
    : `a computation water_get_series does not read (${computationName(rows[0])}, ${facts})`;
}

const either = new Intl.ListFormat('en-US', { type: 'disjunction' });

/** The selectors the caller sent that would stop `groups` from being selected. */
function omissions(query: EmptySeriesQuery, groups: SeriesGroup[]): string {
  const method = query.methodId ? ' Omit methodId.' : '';
  if (!query.statCd || !groups.some((group) => group.statCd === null)) return method;
  const mixed = groups.some((group) => group.statCd !== null);
  return ` Omit statCd${mixed ? ' for any type but daily' : ''}.${method}`;
}

/**
 * A live sensor's listed end can trail its readings by more than a week. Allow two weeks for a
 * suggestion only, never as evidence of coverage. The last possible local day uses UTC+14.
 */
function mayLag(row: SiteCatalogSeries, query: EmptySeriesQuery): boolean {
  if (row.seriesType !== 'instantaneous') return false;
  const range = bounds(row);
  if (!range || range.end.slice(0, 10) >= query.endDate) return false;
  const now = Date.now();
  return (
    Date.parse(range.end) >= now - 14 * 24 * HOUR_MS &&
    Date.parse(query.startDate) <= now + 14 * HOUR_MS
  );
}

const LAG_NOTE = 'The catalog’s end date can lag live readings.';

/** Distinguish listed overlap from possible lag. An undated series is a last resort. */
function reachingHint(query: EmptySeriesQuery, groups: SeriesGroup[]): string | undefined {
  const readable = groups.filter((group) => group.seriesType);
  const reaching = readable.filter(({ rows }) => rows.some((row) => overlaps(row, query)));
  const recent = readable.find(({ rows }) => rows.some((row) => mayLag(row, query)));
  const advice: string[] = [];
  if (reaching.length > 0)
    advice.push(
      `For these dates, try ${either.format(reaching.map(selector))}: the listed dates overlap the request, though a series can have gaps.`,
    );
  if (recent) {
    if (!reaching.includes(recent)) {
      advice.push(`Try ${selector(recent)} for recent readings.`);
      reaching.push(recent);
    }
    advice.push(LAG_NOTE);
  }
  if (advice.length > 0) return `${advice.join(' ')}${omissions(query, reaching)}`;
  const undated = readable.filter(({ rows }) => rows.some((row) => !bounds(row)));
  if (undated.length > 0)
    return `For these dates, try ${either.format(undated.map(selector))}, though the catalog records no dates for it, so it may hold no records.${omissions(query, undated)}`;
  return;
}

/** Whether `row` is a series the query asked for. */
function matches(row: SiteCatalogSeries, query: EmptySeriesQuery): boolean {
  return (
    row.seriesType === query.seriesType &&
    (query.seriesType !== 'daily' || !query.statCd || row.statCd === query.statCd) &&
    (!query.methodId || row.timeSeriesId === query.methodId)
  );
}

/**
 * Name the reason a query matched no records, given the site's catalog of the parameter. Undefined
 * when the catalog was read only in part and what it holds settles nothing.
 */
export function describeEmptySeries(
  query: EmptySeriesQuery,
  { series, siteName, nextCursor }: SiteDataCatalog,
): EmptySeriesReason | undefined {
  const { endDate, methodId, parameterCd, seriesType, site, startDate } = query;
  const statCd = seriesType === 'daily' ? query.statCd : undefined;
  /** A partial list omits rows it does not name, the field series above all, so nothing is absent from it. */
  const partial = nextCursor !== null;
  const readable = series.filter((row) => row.seriesType !== null);
  if (partial && (readable.length === 0 || seriesType === 'field')) return;

  const lead = `No ${seriesType} records of parameter ${parameterCd}${statCd ? `, statistic ${statCd},` : ''}${methodId ? ` with methodId ${methodId}` : ''} at site ${site}${siteName ? ` (${siteName})` : ''} from ${startDate} to ${endDate}.`;
  const partialNote = partial
    ? ' The site’s catalog could only be read in part, so other series may exist.'
    : '';
  const reason = (cause: string, hint: string): EmptySeriesReason => ({
    message: `${lead} ${cause}${partialNote}`,
    hint,
  });
  const listed = (rows: SiteCatalogSeries[]) => groupSeries(rows).map(describeGroup).join('; ');

  if (series.length === 0) {
    return reason(
      'The catalog lists no series of this parameter at the site.',
      `List what the site publishes with water_get_site_data_catalog (omit parameterCd), or find sites that report this parameter with water_find_sites: parameterCd="${parameterCd}" and one of bbox, stateCd, countyCd, or huc.`,
    );
  }
  if (readable.length === 0) {
    return reason(
      `The catalog lists only ${listed(series)}.`,
      'No seriesType returns this parameter at the site. List the site’s other parameters with water_get_site_data_catalog (omit parameterCd).',
    );
  }

  const matching = series.filter((row) => matches(row, query));
  if (matching.length > 0) {
    const others = groupSeries(series.filter((row) => !matching.includes(row)));
    const elsewhere = reachingHint(query, others);
    if (!matching.some(bounds)) {
      return reason(
        `The catalog lists this series, but it holds no records in these dates: ${listed(matching)}.`,
        `The catalog records no dates for this series, so it may hold no records at all. ${elsewhere ?? 'List the site’s other series with water_get_site_data_catalog (omit parameterCd).'}`,
      );
    }
    /** Dates already inside a listed range fell in a gap, which only a wider request gets past. */
    const range = matching.some((row) => bounds(row) && !isOutside(row, query))
      ? 'Request a wider range of dates: a listed range can have gaps.'
      : 'Request dates inside a listed range.';
    return reason(
      matching.every((row) => isOutside(row, query))
        ? `The dates fall outside every listed series that matches the request: ${listed(matching)}.`
        : `The catalog lists this series, but it holds no records in these dates: ${listed(matching)}.`,
      elsewhere ? `${range} ${elsewhere}` : range,
    );
  }

  const named = methodId ? readable.find((row) => row.timeSeriesId === methodId) : undefined;
  if (named) {
    const group = groupOf(named);
    const dates = mayLag(named, query)
      ? `. ${LAG_NOTE}`
      : isOutside(named, query)
        ? ', and dates inside its range.'
        : '.';
    return reason(
      `methodId ${methodId} names a series of another kind: ${describeGroup(group)}.`,
      `Pass ${selector(group)} with this methodId${dates}${omissions({ ...query, methodId: undefined }, [group])}`,
    );
  }

  const asked = statCd ? `daily statistic ${statCd}` : `${seriesType} series`;
  const absence = partial
    ? 'The catalog lists:'
    : `The catalog lists no ${asked} of this parameter at the site, only:`;
  const groups = groupSeries(readable);
  return reason(
    `${absence} ${listed(series)}.`,
    reachingHint(query, groups) ??
      `None of the listed dates overlaps the request. Request one of the listed series, with dates inside its range.${omissions(query, groups)}`,
  );
}

/**
 * Read the site's catalog of the parameter, one to three requests on a budget of its own inside the
 * call's, and name the reason a query matched no records. Undefined when the catalog cannot be read
 * or settles nothing: the reason is a courtesy, so the caller then reports the empty result without
 * one.
 *
 * @throws the caller's cancellation, unchanged.
 */
export async function explainEmptySeries(
  query: EmptySeriesQuery,
  { ctx, deadline }: WaterDataRequest,
): Promise<EmptySeriesReason | undefined> {
  const { parameterCd, site } = query;
  try {
    const catalog = await getSiteDataCatalog(
      { site, parameterCd, limit: CATALOG_PAGE_LIMIT },
      ctx,
      startDeadline(Math.min(CATALOG_BUDGET_MS, deadline.remainingMs())),
    );
    return describeEmptySeries(query, catalog);
  } catch (error) {
    if (ctx.signal?.aborted) throw error;
    if (error instanceof McpError && error.data?.reason === 'not_found') {
      return {
        message: `No USGS monitoring location has site number ${site}.`,
        hint: 'Check the site number, or find the site with water_find_sites (by bbox, stateCd, countyCd, or huc).',
      };
    }
    ctx.log.warning('Catalog read failed; the empty result is reported without its cause', {
      site,
      parameterCd,
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
}
