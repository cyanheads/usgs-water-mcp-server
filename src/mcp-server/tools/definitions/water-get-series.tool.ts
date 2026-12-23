/**
 * @fileoverview Get a time series of daily values, instantaneous values, field measurements, or
 * annual peaks for a USGS site and parameter over a date range. Large result sets (>500 rows)
 * spill to DataCanvas when available.
 * @module mcp-server/tools/definitions/water-get-series.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  CanvasIdSchema,
  type CanvasInstance,
  type ColumnSchema,
  spillover,
} from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { acquireCanvas } from '@/services/canvas/acquire-canvas.js';
import { getCanvas } from '@/services/canvas/canvas-accessor.js';
import {
  assertCanvasTableName,
  sanitizeIdentifierToken,
  shortHash,
} from '@/services/canvas/canvas-table-name.js';
import { explainEmptySeries } from '@/services/waterdata/empty-series.js';
import {
  canonicalSiteNumber,
  ParameterCdSchema,
  SITE_ALIASES,
  SiteNumberSchema,
  siteNumberNotice,
} from '@/services/waterdata/input-schemas.js';
import { QualifierSchema } from '@/services/waterdata/observation-series.js';
import { carriesValues, getSeries } from '@/services/waterdata/observations.js';
import { startDeadline } from '@/services/waterdata/request-deadline.js';
import { type ObservedSeries, SERIES_TYPES, type SeriesType } from '@/services/waterdata/types.js';
import { startRequest } from '@/services/waterdata/water-data-client.js';
import { classifyWaterDataFailure } from '@/services/waterdata/water-data-errors.js';

/**
 * Each series type's token in a staged table name, two characters each so the longest name still
 * fits the 63-character identifier cap.
 */
const SERIES_TYPE_TOKENS = {
  daily: 'dv',
  instantaneous: 'iv',
  field: 'fm',
  peak: 'pk',
} as const satisfies Record<SeriesType, string>;

/** Threshold above which results spill to canvas. */
const SPILLOVER_THRESHOLD = 500;

/** Preview character budget — ~25k tokens. */
const PREVIEW_CHARS = 100_000;

/** Daily-mean statistic code — the statistic returned when the caller names none. */
const MEAN_STAT_CD = '00003';

/** The only statistic an instantaneous series carries. */
const INSTANTANEOUS_STAT_CD = '00000';

/**
 * The statistic the OGC time-series metadata, and so water_get_site_data_catalog, lists on
 * instantaneous rows; it names the same series as {@link INSTANTANEOUS_STAT_CD}.
 */
const CATALOG_INSTANTANEOUS_STAT_CD = '00011';

/**
 * A methodId of digits only: the numeric method IDs WaterServices used. Time-series IDs are 32
 * hexadecimal characters, so such an ID matches no series.
 */
const NUMERIC_METHOD_ID = /^\d+$/;

/**
 * The columns of a staged daily table, declared rather than sniffed: the sniffer types a column off
 * its first rows, so an all-integer head would stage `value` as BIGINT and truncate a later
 * fraction, and text values would stage as VARCHAR and compare as strings.
 */
const DAILY_COLUMNS: ColumnSchema[] = [
  { name: 'date_time', type: 'VARCHAR' },
  { name: 'value', type: 'DOUBLE' },
  { name: 'qualifiers', type: 'VARCHAR' },
  { name: 'site_number', type: 'VARCHAR' },
  { name: 'parameter_cd', type: 'VARCHAR' },
  { name: 'unit_code', type: 'VARCHAR' },
  { name: 'stat_cd', type: 'VARCHAR' },
  { name: 'method_id', type: 'VARCHAR' },
];

/**
 * Every table but a daily one ends with `time_utc`. It stays text: the canvas has no TIMESTAMPTZ
 * column and its session zone follows the host, so a TIMESTAMP compared with `now()` would be off
 * by the host's offset without an error, while `CAST(time_utc AS TIMESTAMPTZ)` reads the trailing
 * `Z` on every host and the fixed width sorts chronologically as text.
 */
const TIME_UTC_COLUMN: ColumnSchema = { name: 'time_utc', type: 'VARCHAR' };

/** Each series type's staged columns, in row order. */
const STAGED_COLUMNS = {
  daily: DAILY_COLUMNS,
  instantaneous: [...DAILY_COLUMNS, TIME_UTC_COLUMN],
  field: [
    ...DAILY_COLUMNS,
    { name: 'observing_procedure', type: 'VARCHAR' },
    { name: 'measurement_rated', type: 'VARCHAR' },
    { name: 'control_condition', type: 'VARCHAR' },
    { name: 'unknown_date_part', type: 'VARCHAR' },
    TIME_UTC_COLUMN,
  ],
  peak: [
    ...DAILY_COLUMNS,
    { name: 'water_year', type: 'INTEGER' },
    { name: 'peak_since', type: 'INTEGER' },
    { name: 'unknown_date_part', type: 'VARCHAR' },
    TIME_UTC_COLUMN,
  ],
} satisfies Record<SeriesType, ColumnSchema[]>;

/**
 * A timestamp that names its UTC offset. A daily value's site-local day (`…T00:00:00.000`) and a
 * field or peak record with no time of day (a bare `YYYY-MM-DD`) name none.
 */
const ZONED_TIMESTAMP = /(?:Z|[+-]\d{2}:\d{2})$/;

/** The UTC instant of a record's timestamp in `toISOString()` form, or null when it names no offset. */
function utcInstant(dateTime: string): string | null {
  return ZONED_TIMESTAMP.test(dateTime) ? new Date(dateTime).toISOString() : null;
}

/**
 * The staged rows of `ts`, in {@link STAGED_COLUMNS} order. `value` stages as a number; a record
 * the upstream reported as no data stages as NULL, so SQL aggregates skip it instead of meeting an
 * empty string. Every record past a daily one — a no-data one included — carries its UTC instant.
 */
function stagedRows(ts: ObservedSeries, seriesType: SeriesType): Record<string, unknown>[] {
  const base = (v: { dateTime: string; qualifiers: readonly string[]; value: string }) => ({
    date_time: v.dateTime,
    value: v.value === '' ? null : Number(v.value),
    qualifiers: v.qualifiers.join(','),
    site_number: ts.siteNumber,
    parameter_cd: ts.parameterCd,
    unit_code: ts.unitCode,
    stat_cd: ts.statCd,
    method_id: ts.methodId,
  });
  if (!('seriesType' in ts)) {
    return ts.values.map((v) =>
      seriesType === 'daily' ? base(v) : { ...base(v), time_utc: utcInstant(v.dateTime) },
    );
  }
  if (ts.seriesType === 'field') {
    return ts.values.map((v) => ({
      ...base(v),
      observing_procedure: v.observingProcedure,
      measurement_rated: v.measurementRated,
      control_condition: v.controlCondition,
      unknown_date_part: v.unknownDatePart,
      time_utc: utcInstant(v.dateTime),
    }));
  }
  return ts.values.map((v) => ({
    ...base(v),
    water_year: v.waterYear,
    peak_since: v.peakSince,
    unknown_date_part: v.unknownDatePart,
    time_utc: utcInstant(v.dateTime),
  }));
}

/** True when a YYYY-MM-DD string is a real calendar date; JS rollover (Feb 30 → Mar 1) and NaN both fail. */
function isCalendarDate(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}` ===
      date
  );
}

/** A form client submits an untouched optional text field as "" — treat it as omitted. */
function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Pick the one series this tool returns from every statistic × method the service sent back.
 *
 * A requested statCd and methodId narrow the pool first. Among what remains, series carrying a
 * value win over the rest — an empty series, or one whose every record the upstream reported as
 * no data (see {@link carriesValues}) — the daily mean (00003) wins over other statistics, and
 * within the chosen statistic the method with the most records wins. A tie goes to the site's
 * default sensor (methodDescription null) over a labeled one such as an auxiliary gage — the
 * service orders by ID after the first observation, so a base and an auxiliary gage that began
 * together would otherwise tie on an arbitrary ID — and then to the earlier series in the
 * service's order (the one that began first). When no series carries a value, the same order runs
 * over the whole pool.
 * Keep the measured pool for the daily comparison so it needn't scan the records again.
 */
function selectSeries(
  seriesList: ObservedSeries[],
  wanted: { methodId: string | undefined; statCd: string | undefined },
): { selected: ObservedSeries | undefined; withValues: ObservedSeries[] } {
  const pool = seriesList.filter(
    (s) =>
      (!wanted.statCd || s.statCd === wanted.statCd) &&
      (!wanted.methodId || s.methodId === wanted.methodId),
  );
  const withValues = pool.filter(carriesValues);
  const candidates = withValues.length > 0 ? withValues : pool;
  const statCd = candidates.some((s) => s.statCd === MEAN_STAT_CD)
    ? MEAN_STAT_CD
    : candidates[0]?.statCd;
  const selected = candidates
    .filter((s) => s.statCd === statCd)
    .reduce<ObservedSeries | undefined>(
      (best, s) =>
        !best ||
        s.values.length > best.values.length ||
        (s.values.length === best.values.length &&
          s.methodDescription === null &&
          best.methodDescription !== null)
          ? s
          : best,
      undefined,
    );
  return { selected, withValues };
}

/** The first and last days a series carries a value on; undefined when it carries none. */
function measuredSpan(series: ObservedSeries): { first: string; last: string } | undefined {
  const measured = (v: { value: string }) => v.value !== '';
  const first = series.values.find(measured)?.dateTime.slice(0, 10);
  const last = series.values.findLast(measured)?.dateTime.slice(0, 10);
  return first && last ? { first, last } : undefined;
}

/** "2 records in this range, with values from 2024-01-01 to 2024-01-02", as the notice counts a series. */
function countAndSpan(
  series: ObservedSeries,
  where: string,
  span: { first: string; last: string },
) {
  const count = series.values.length;
  const days =
    span.first === span.last
      ? `a value only on ${span.first}`
      : `values from ${span.first} to ${span.last}`;
  return `${count} ${count === 1 ? 'record' : 'records'}${where}, with ${days}`;
}

/**
 * Point at another daily statistic when the default stops short of it: more records, and values
 * before the default's first or after its last. A statistic that only fills days inside the
 * default's span adds no coverage worth switching statistics for. Among those that reach past it the
 * most records wins, in service order on a tie. Unknown statistics can't establish a difference.
 */
function dailySelectionNotice(
  selected: ObservedSeries,
  withValues: ObservedSeries[],
): string | undefined {
  const span = measuredSpan(selected);
  if (!selected.statCd || !span) return;
  let alternative: { series: ObservedSeries; span: { first: string; last: string } } | undefined;
  for (const series of withValues) {
    if (
      !series.statCd ||
      series.statCd === selected.statCd ||
      !series.methodId ||
      series.values.length <= (alternative?.series ?? selected).values.length
    )
      continue;
    const reach = measuredSpan(series);
    if (reach && (reach.first < span.first || reach.last > span.last))
      alternative = { series, span: reach };
  }
  if (!alternative) return;
  const { series } = alternative;
  return `Default daily ${statisticLabel(selected)} has ${countAndSpan(selected, ' in this range', span)}. ${statisticLabel(series)} has ${countAndSpan(series, '', alternative.span)}. Counts include no-data records and do not imply continuous coverage. To select it, pass statCd="${series.statCd}" and methodId="${series.methodId}".`;
}

/** One-line label for a series, used when listing what a query offered. */
function describeSeries(s: {
  methodDescription: string | null;
  methodId: string | null;
  statCd: string | null;
}): string {
  const method = `methodId ${s.methodId ?? 'none'} (${s.methodDescription ?? 'no description'})`;
  return s.statCd === null ? method : `statCd ${s.statCd}, ${method}`;
}

/**
 * Field measurements and peaks carry no statistic: any statCd selects nothing for them, and a
 * methodId alone names one of their series.
 */
function isStatless(seriesType: SeriesType): boolean {
  return seriesType === 'field' || seriesType === 'peak';
}

/** The inputs that re-request one series of a type, as the error hints and content[] name them. */
function reRequestInputs(seriesType: SeriesType): string {
  return isStatless(seriesType) ? 'methodId' : 'statCd and methodId';
}

/** A series' statistic as the formatted response names it; a field or peak series has none. */
function statisticLabel(s: { statCd: string | null; statName: string | null }): string {
  return s.statCd === null
    ? 'none (statCd null)'
    : `${s.statName ?? 'unnamed'} (statCd ${s.statCd})`;
}

/** A single value record in the series output. */
const ValueRecordSchema = z.object({
  dateTime: z
    .string()
    .describe(
      'ISO 8601 date or date-time of this observation. A field or peak record carries the measurement’s UTC instant on the site’s clock (e.g. "2026-08-05T09:15:00.000-04:00") when the upstream records a time of day, and otherwise the bare date the upstream records (e.g. "2000-09-08"), a UTC date that can fall a day after the site-local date of an evening measurement.',
    ),
  value: z
    .string()
    .describe(
      'Measured value as a string. Empty string when the upstream reported no value for that interval — qualifiers then give the reason (e.g. "Ssn" seasonal, "Dis" discontinued, "Dry", "Eqp" equipment malfunction). A staged canvas table holds NULL for these.',
    ),
  qualifiers: z
    .array(QualifierSchema)
    .describe(
      'Data qualifier codes for this value: the approval code first, then one per qualifier. Peak records carry no approval code.',
    ),
  unknownDatePart: z
    .enum(['month', 'day'])
    .nullable()
    .optional()
    .describe(
      'Field and peak records only: the coarsest part of the date the upstream does not know, which dateTime fills with 01 — "month" when only the year is known (e.g. "1958-01-01"), "day" when the year and month are. Null when the whole date is known.',
    ),
  observingProcedure: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Field records only: how the value was measured (e.g. "GW level, calib electric tape"); null when unstated.',
    ),
  measurementRated: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Field records only: rating of the discharge measurement the value comes from, for its discharge or mean gage height (e.g. "Good", "Fair", "Poor"); null otherwise.',
    ),
  controlCondition: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Field records only: stream-channel control condition at the visit (e.g. "Clear", "Debris - Light"); null when unrecorded, as at wells.',
    ),
  waterYear: z
    .number()
    .int()
    .nullable()
    .optional()
    .describe(
      'Peak records only: water year of the peak (October through September, named for the year it ends in); null when unstated.',
    ),
  peakSince: z
    .number()
    .int()
    .nullable()
    .optional()
    .describe(
      'Peak records only: the year since which this is the highest peak, when the upstream states one (e.g. 1889); null otherwise.',
    ),
});

/**
 * A record's field- or peak-specific facts as format() appends them, each non-null one named; empty
 * for a daily or instantaneous record, which carries none.
 */
function recordDetails(v: z.infer<typeof ValueRecordSchema>): string {
  const parts = [
    v.waterYear != null ? `water year ${v.waterYear}` : '',
    v.peakSince != null ? `highest since ${v.peakSince}` : '',
    v.observingProcedure != null ? `procedure: ${v.observingProcedure}` : '',
    v.measurementRated != null ? `measurement rated ${v.measurementRated}` : '',
    v.controlCondition != null ? `control: ${v.controlCondition}` : '',
    v.unknownDatePart != null ? `${v.unknownDatePart} unknown` : '',
  ].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

export const waterGetSeries = tool('water_get_series', {
  description:
    'Get a time series for one USGS site and parameter over a date range, as time-ordered value records: daily values, instantaneous (~15-minute) readings, field measurements (values measured by hand on a site visit, such as a well’s groundwater level or a discharge measurement), or annual peaks. A site can hold several series for one query — one per daily statistic (mean, maximum, minimum), one per sensor (method), and one per field reading type; this returns one, reporting its statCd and methodId (its time-series ID), and lists the rest in otherSeries so any can be re-requested with the statCd and methodId inputs (methodId alone for a field or peak series). By default it returns the daily mean when one carries values, and the method with the most records. When both selectors are omitted, a notice flags a different daily statistic that has more records and values before the default’s first or after its last. Large sets (>500 records) return the most recent records inline with truncated=true — the last 500 without DataCanvas, and with DataCanvas enabled the complete series also spills to a canvas (canvas_id/table_name): inspect the staged table with water_dataframe_describe, then read the full series with water_dataframe_query. Use water_find_sites and water_list_parameters to resolve inputs; water_get_site_data_catalog lists a site’s series with their record bounds (beginDate/endDate), and a row’s timeSeriesId works as methodId.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    site: SiteNumberSchema,
    parameterCd: ParameterCdSchema.describe(
      'A single 5-digit USGS parameter code (e.g. "00060" for discharge, "00065" for gage height). One code per call — this tool returns one series. Use water_list_parameters to discover available codes.',
    ),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'startDate must be in YYYY-MM-DD format (e.g. "2024-01-01").')
      .describe('Start date in YYYY-MM-DD format (e.g. "2024-01-01").'),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'endDate must be in YYYY-MM-DD format (e.g. "2024-12-31").')
      .describe('End date in YYYY-MM-DD format (e.g. "2024-12-31").'),
    seriesType: z
      .enum(SERIES_TYPES)
      .default('daily')
      .describe(
        '"daily" returns one value per day (typically mean/max/min). "instantaneous" returns ~15-minute readings. "field" returns field measurements: values measured by hand on a site visit, such as the groundwater level of a well with no continuous sensor or a discharge measurement at a stream gage. "peak" returns annual peaks, one per water year. Default: "daily". Use "instantaneous" for high-resolution analysis.',
      ),
    statCd: z
      .string()
      .optional()
      .describe(
        'Daily statistic to return, as a 5-digit USGS statistic code: "00003" mean, "00001" maximum, "00002" minimum. Omit for the mean when one carries values, otherwise the lowest-numbered statistic that has values; the response lists alternatives in otherSeries. Omit both selectors to see a notice when another statistic has more records and values outside the default’s first-to-last span. Daily series only — instantaneous values carry just "00000" ("00011", the statistic water_get_site_data_catalog lists on most instantaneous rows, reads the same), and field and peak series carry no statistic, so any statCd fails for them.',
      ),
    methodId: z
      .string()
      .optional()
      .describe(
        'Time-series ID of the series to return (the OGC time_series_id, 32 hexadecimal characters; for a field series, its field-measurement series ID, a hyphenated UUID) — the methodId or an otherSeries[].methodId from a prior response for the same site, parameter, and seriesType, or a timeSeriesId from water_get_site_data_catalog whose seriesType matches this call. Omit for the method with the most records, ties going to the site’s default sensor (methodDescription null) over a labeled one such as an auxiliary gage, then to the series that began first. Each daily statistic, the instantaneous series of one sensor, and each field reading type (such as staff-gage readings beside the mean gage height of each discharge measurement) carry different IDs. A numeric NWIS method ID matches no series.',
      ),
    canvas_id: CanvasIdSchema.optional().describe(
      'Canvas ID from a prior call to add this series as a table on an existing canvas rather than creating a new one. Each distinct site, parameter code, series type, date range, and selected statistic and method gets its own table name, so re-running the identical query replaces its own table while a different query adds another alongside it. Applies only when the series spills to a canvas. Omit to start a fresh canvas.',
    ),
  }),
  inputAliases: { ...SITE_ALIASES, timeSeriesId: 'methodId', time_series_id: 'methodId' },
  output: z.object({
    siteNumber: z.string().describe('USGS site number (8–15 digits, e.g. "01646500").'),
    siteName: z.string().describe('Human-readable USGS site name.'),
    parameterCd: z.string().describe('5-digit USGS parameter code (e.g. "00060" for discharge).'),
    parameterName: z
      .string()
      .describe(
        'Parameter description from the USGS parameter-code catalog, units included (e.g. "Discharge, cubic feet per second").',
      ),
    unitCode: z
      .string()
      .describe('Unit of measure for all values in this series (e.g. "ft3/s", "ft", "deg C").'),
    seriesType: z
      .enum(SERIES_TYPES)
      .describe(
        '"daily" = one value per day; "instantaneous" = ~15-minute readings; "field" = field measurements; "peak" = annual peaks.',
      ),
    statCd: z
      .string()
      .nullable()
      .describe(
        'USGS statistic code of the returned series: "00003" daily mean, "00001" daily maximum, "00002" daily minimum, "00000" for instantaneous values. Null for field and peak series, which carry no statistic.',
      ),
    statName: z
      .string()
      .nullable()
      .describe(
        'Statistic name for statCd (e.g. "Mean", "Maximum"). Null when the upstream gives none, as for instantaneous values, and for field and peak series.',
      ),
    methodId: z
      .string()
      .nullable()
      .describe(
        'Time-series ID of the series returned — the OGC time_series_id, or for a field series its field-measurement series ID (a hyphenated UUID); the same value water_get_site_data_catalog lists as timeSeriesId. Pass it back as the methodId input to request this series again. Null only when the upstream sent the series without an ID.',
      ),
    methodDescription: z
      .string()
      .nullable()
      .describe(
        'Description of the sensor, built from the series metadata as "<sublocation>, [<web description>]" (e.g. "From multiparameter sonde, [Discontinued]"), or either part alone when the other is blank (e.g. "From multiparameter sonde", "[Radar]"). Null when the metadata leaves both blank, as it does for the default series at most single-sensor sites.',
      ),
    values: z
      .array(
        ValueRecordSchema.describe('A single value record with date-time, value, and qualifiers.'),
      )
      .describe(
        'Time-ordered value records, oldest first within the slice. Holds every record when truncated is false; when truncated, the most recent records only — the last 500 without DataCanvas, or the last N that fit the inline preview budget when the full series is staged on a canvas.',
      ),
    totalRecords: z
      .number()
      .int()
      .describe('Total number of records in the upstream result set (before any truncation).'),
    truncated: z
      .boolean()
      .describe(
        'True when the result exceeds 500 records and only the most recent were returned inline. When canvas_id is present, inspect the staged table with water_dataframe_describe then read the full series with water_dataframe_query; otherwise narrow the date range.',
      ),
    canvas_id: z
      .string()
      .optional()
      .describe(
        'Canvas ID for the DataCanvas holding the full time series. Present only when truncated=true and DataCanvas is enabled. Pass to water_dataframe_describe then water_dataframe_query.',
      ),
    table_name: z
      .string()
      .optional()
      .describe(
        'DuckDB table name in the canvas holding all records. Present when canvas_id is present. Use as the FROM target in water_dataframe_query SQL. Its value column is DOUBLE (NULL for a no-data record) and date_time keeps the site-local text; every table but a daily one ends with time_utc, the UTC instant as fixed-width text ending in Z that sorts chronologically (NULL on a field or peak record with no recorded time of day) — compare it with now() as CAST(time_utc AS TIMESTAMPTZ).',
      ),
    otherSeries: z
      .array(
        z
          .object({
            statCd: z
              .string()
              .nullable()
              .describe(
                'USGS statistic code of this series (e.g. "00001"); null for a field or peak series.',
              ),
            statName: z
              .string()
              .nullable()
              .describe(
                'Statistic name for statCd (e.g. "Maximum"); null when the upstream gives none.',
              ),
            methodId: z
              .string()
              .nullable()
              .describe('Time-series ID of this series — pass as the methodId input.'),
            methodDescription: z
              .string()
              .nullable()
              .describe('Description of the sensor; null when blank.'),
            recordCount: z
              .number()
              .int()
              .describe('Number of value records this series holds over the requested range.'),
          })
          .describe('One series returned for this query that was not selected.'),
      )
      .describe(
        'Every other statistic × method series returned for this query, a series with no records in the range included (recordCount 0), ordered by statistic code, then first observation — re-request one with its statCd and methodId (methodId alone for a field or peak series). Empty when the query produced a single series.',
      ),
  }),

  enrichment: {
    query: z
      .object({
        site: z.string().describe('Site number queried.'),
        parameterCd: z.string().describe('Parameter code queried.'),
        startDate: z.string().describe('Start date applied (YYYY-MM-DD).'),
        endDate: z.string().describe('End date applied (YYYY-MM-DD).'),
        seriesType: z.enum(SERIES_TYPES).describe('Series type used.'),
        statCd: z.string().optional().describe('Statistic code requested, if any.'),
        methodId: z.string().optional().describe('Method ID requested, if any.'),
      })
      .describe('Query parameters used for this request.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Site numbers looked up without their USGS prefix or with a leading zero added, how to select a different daily statistic whose values reach past the default’s, how to read a staged table, how to recover truncated records, or why a supplied canvas_id went unused.',
      ),
  },

  enrichmentTrailer: {
    query: {
      render(v) {
        const selection = [
          v.statCd ? `, statCd=${v.statCd}` : '',
          v.methodId ? `, methodId=${v.methodId}` : '',
        ].join('');
        return `**Query:** site=${v.site}, parameterCd=${v.parameterCd}, ${v.startDate} to ${v.endDate}, seriesType=${v.seriesType}${selection}`;
      },
    },
  },

  errors: [
    {
      reason: 'no_data_for_range',
      code: JsonRpcErrorCode.NotFound,
      when: 'The query matched no records: no location has the site number, the site’s catalog lists no series of the parameter or holds it only under another series type or statistic, or the series has no records in the requested dates. The message and recovery name which, from one read of the site’s catalog; when that read fails they cover every case.',
      recovery:
        'Read the site’s record bounds with water_get_site_data_catalog (beginDate/endDate on each series row) and request a range inside them, or use seriesType="instantaneous" for recent data, seriesType="field" for values measured by hand (such as a well with no continuous sensor), or seriesType="peak" for annual peaks.',
    },
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'endDate is before startDate, or a date passes the YYYY-MM-DD shape check but is not a real calendar date.',
      recovery: 'Ensure startDate is before endDate and both are in YYYY-MM-DD format.',
    },
    {
      reason: 'invalid_stat_cd',
      code: JsonRpcErrorCode.ValidationError,
      when: 'statCd is not a 5-digit USGS statistic code. Raised before any upstream request.',
      recovery:
        'Pass a 5-digit statistic code such as "00003" (mean), "00001" (maximum), or "00002" (minimum), or omit statCd.',
    },
    {
      reason: 'stat_cd_for_instantaneous',
      code: JsonRpcErrorCode.ValidationError,
      when: 'statCd names a daily statistic but seriesType is "instantaneous", whose values carry only statistic "00000". Raised before any upstream request.',
      recovery:
        'Omit statCd for an instantaneous series, or set seriesType to "daily" to select a daily statistic.',
    },
    {
      reason: 'stat_cd_for_field_or_peak',
      code: JsonRpcErrorCode.ValidationError,
      when: 'statCd is set but seriesType is "field" or "peak", whose series carry no statistic. Raised before any upstream request.',
      recovery:
        'Omit statCd for a field or peak series; pick among a site’s field or peak series with methodId instead.',
    },
    {
      reason: 'method_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No series returned for this query carries the requested methodId (within the requested statCd, when one is given). A numeric NWIS method ID always lands here: methodId is the 32-character OGC time-series ID, or a hyphenated UUID for a field series.',
      recovery:
        'Re-request with a methodId listed in this error, or omit methodId to get the method with the most records.',
    },
    {
      reason: 'invalid_request',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The USGS Water Data API rejected the request. Input formats are validated before the call, so this surfaces a value that is well-formed but unacceptable upstream.',
      recovery:
        'Read the upstream message in this error — it names what it rejected. Correct that input and retry.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_error',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The USGS Water Data API returned a server error or a response it could not read, and retrying did not clear it.',
      recovery:
        'A server error usually clears: retry after a short backoff. An error marked not retryable means the upstream sent a response this server cannot read, and the same request will fail again.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The upstream requests, retries included, ran past the 45-second budget for this call.',
      recovery:
        'Retry after a short backoff; request a shorter date range if it repeatedly times out.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The supplied canvas_id names a canvas that never existed or has expired. Raised before any upstream request, so no upstream call is spent on it.',
      recovery:
        'Omit canvas_id to stage this series on a fresh canvas, or pass an id returned by a call that is still within its canvas lifetime.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_capacity_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'canvas_id was omitted and a fresh canvas was needed to stage the series, but this tenant already holds the maximum number of active canvases.',
      recovery:
        'Pass a canvas_id returned by an earlier call instead of starting a fresh canvas, or retry once an existing canvas expires.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(raw, ctx) {
    // The call's one budget starts here, so canvas resolution counts against it too.
    const deadline = startDeadline();
    const input = { ...raw, site: canonicalSiteNumber(raw.site) };

    // Calendar validity: reject dates that pass the YYYY-MM-DD regex but aren't real calendar
    // dates — both NaN cases (month > 12, day > 31) and JS rollover cases (e.g. Feb 30 → Mar 1,
    // Feb 29 on a non-leap year → Mar 1). Round-trip through UTC to catch rollovers.
    for (const field of ['startDate', 'endDate'] as const) {
      if (!isCalendarDate(input[field])) {
        throw ctx.fail(
          'invalid_date_range',
          `Invalid ${field} "${input[field]}" — not a real calendar date. Use YYYY-MM-DD (e.g. month must be 01–12, day must be valid for the month).`,
        );
      }
    }
    // Both are valid YYYY-MM-DD, so string order is calendar order.
    if (input.startDate > input.endDate) {
      throw ctx.fail(
        'invalid_date_range',
        `startDate (${input.startDate}) must be before endDate (${input.endDate}).`,
      );
    }

    // Selection inputs are checked here rather than in the schema so a malformed value fails with a
    // reason and recovery hint of its own, and so a form client's "" reads as omitted.
    const requestedStatCd = optionalText(input.statCd);
    const statCd =
      input.seriesType === 'instantaneous' && requestedStatCd === CATALOG_INSTANTANEOUS_STAT_CD
        ? INSTANTANEOUS_STAT_CD
        : requestedStatCd;
    const methodId = optionalText(input.methodId);
    // Checked ahead of the statCd format: no statCd, well-formed or not, selects a statless series.
    if (statCd && isStatless(input.seriesType)) {
      throw ctx.fail(
        'stat_cd_for_field_or_peak',
        `statCd "${statCd}" was given, but seriesType "${input.seriesType}" series carry no statistic.`,
      );
    }
    if (statCd && !/^\d{5}$/.test(statCd)) {
      throw ctx.fail('invalid_stat_cd', `statCd "${statCd}" is not a 5-digit USGS statistic code.`);
    }
    // Every instantaneous series carries statistic "00000", so a daily statCd could select nothing.
    if (statCd && input.seriesType === 'instantaneous' && statCd !== INSTANTANEOUS_STAT_CD) {
      throw ctx.fail(
        'stat_cd_for_instantaneous',
        `statCd "${statCd}" selects a daily statistic, but seriesType is "instantaneous" — instantaneous values carry only statistic "${INSTANTANEOUS_STAT_CD}".`,
      );
    }

    // A supplied canvas_id is resolved before the upstream call so a stale or never-minted id fails
    // without spending an upstream round trip. Minting stays lazy — a fresh canvas is acquired
    // further down, only once the series actually has to spill.
    const canvas = getCanvas();
    let instance: CanvasInstance | undefined;
    if (canvas && input.canvas_id) {
      instance = await acquireCanvas(canvas, input.canvas_id, ctx);
    }

    ctx.log.info('Getting series', {
      site: input.site,
      parameterCd: input.parameterCd,
      startDate: input.startDate,
      endDate: input.endDate,
      seriesType: input.seriesType,
      statCd,
      methodId,
    });

    const request = startRequest(ctx, 'water_get_series', deadline);
    let seriesList: ObservedSeries[];
    try {
      seriesList = await getSeries(
        {
          site: input.site,
          parameterCd: input.parameterCd,
          startDate: input.startDate,
          endDate: input.endDate,
          seriesType: input.seriesType,
          ...(statCd ? { statCd } : {}),
        },
        request,
      );
    } catch (err: unknown) {
      if (ctx.signal?.aborted) throw err;
      const failure = classifyWaterDataFailure(err);
      if (failure) throw ctx.fail(failure.reason, failure.message, failure.data, { cause: err });
      throw err;
    }

    const { selected: ts, withValues } = selectSeries(seriesList, { statCd, methodId });
    if (!ts && methodId && seriesList.length > 0) {
      const available = seriesList
        .filter((s) => !statCd || s.statCd === statCd)
        .map(describeSeries)
        .join('; ');
      const numericNote = NUMERIC_METHOD_ID.test(methodId)
        ? ` Numeric NWIS method IDs match no series: methodId takes ${input.seriesType === 'field' ? 'a field-measurement series ID (a hyphenated UUID)' : 'a 32-character time-series ID'}, such as the ones this error lists.`
        : '';
      throw ctx.fail(
        'method_not_found',
        `No series with methodId "${methodId}"${statCd ? ` and statCd ${statCd}` : ''} was returned for site ${input.site} parameter ${input.parameterCd} (${input.seriesType}) over ${input.startDate} to ${input.endDate}.${numericNote}`,
        {
          recovery: {
            hint: `Re-request with one of these (pass its ${reRequestInputs(input.seriesType)}), or omit methodId to get the method with the most records: ${available}.`,
          },
        },
      );
    }
    // An unknown site, a parameter the site holds under another series type or statistic, and dates
    // without data all come back empty, so the site's catalog is read to tell them apart. `unread` is
    // the message when it can't be.
    const emptyResult = async (unread: string) => {
      const reason = await explainEmptySeries(
        {
          site: input.site,
          parameterCd: input.parameterCd,
          startDate: input.startDate,
          endDate: input.endDate,
          seriesType: input.seriesType,
          statCd,
          methodId,
        },
        request,
      );
      return reason
        ? ctx.fail('no_data_for_range', reason.message, { recovery: { hint: reason.hint } })
        : ctx.fail('no_data_for_range', unread);
    };
    if (!ts) {
      const statNote = statCd
        ? ` The site may also publish no daily statistic ${statCd} — omit statCd to see which statistics it returns.`
        : '';
      throw await emptyResult(
        `No data returned for site ${input.site} parameter ${input.parameterCd} — site may not exist, or no data in the requested date range (${input.startDate} to ${input.endDate}).${statNote}`,
      );
    }
    const lastRecord = ts.values.at(-1);
    if (!lastRecord) {
      throw await emptyResult(
        `No data for site ${input.site} parameter ${input.parameterCd} in the requested date range.`,
      );
    }

    const totalRecords = ts.values.length;
    ctx.log.info('Series records', {
      totalRecords,
      site: ts.siteNumber,
      statCd: ts.statCd,
      methodId: ts.methodId,
      seriesOffered: seriesList.length,
    });

    const selected = {
      siteNumber: ts.siteNumber,
      siteName: ts.siteName,
      parameterCd: ts.parameterCd,
      parameterName: ts.parameterName,
      unitCode: ts.unitCode,
      seriesType: input.seriesType,
      statCd: ts.statCd,
      statName: ts.statName,
      methodId: ts.methodId,
      methodDescription: ts.methodDescription,
    };
    const otherSeries = seriesList
      .filter((s) => s !== ts)
      .map((s) => ({
        statCd: s.statCd,
        statName: s.statName,
        methodId: s.methodId,
        methodDescription: s.methodDescription,
        recordCount: s.values.length,
      }));

    ctx.enrich({
      query: {
        site: input.site,
        parameterCd: input.parameterCd,
        startDate: input.startDate,
        endDate: input.endDate,
        seriesType: input.seriesType,
        ...(statCd ? { statCd } : {}),
        ...(methodId ? { methodId } : {}),
      },
    });

    const selectionNotice =
      input.seriesType === 'daily' && !statCd && !methodId
        ? dailySelectionNotice(ts, withValues)
        : undefined;
    function emitNotice(canvasNotice: string | undefined) {
      const notice = [siteNumberNotice([raw.site]), selectionNotice, canvasNotice]
        .filter(Boolean)
        .join(' ');
      if (notice) ctx.enrich.notice(notice);
    }

    // A canvas_id the caller supplied that no staging used. Emitted only when the whole series came
    // back inline: a truncated no-canvas result already explains why it was cut, and "returned
    // inline in full" would misdescribe a response holding the last 500 of N.
    const nothingStagedNotice = input.canvas_id
      ? `The ${totalRecords}-record series was returned inline in full, so nothing was staged on canvas "${input.canvas_id}".`
      : undefined;

    // Canvas spillover path
    if (canvas && totalRecords > SPILLOVER_THRESHOLD) {
      instance ??= await canvas.acquire(undefined, ctx);

      // The name carries every dimension that changes the staged rows. registerTable is DROP +
      // CREATE, so a name that collapsed a site's daily and instantaneous series — different
      // quantities, identical columns — would replace one with the other and still report success.
      // The query dimensions are fixed-width and read off the request: the longest legal input (a
      // 15-digit site number) lands at 55 characters. The statistic and method are a selection
      // among the series the service returned, so they are appended as a 7-hex digest of the
      // selected statCd + methodId (63 characters at worst, the identifier cap) whenever a choice
      // was made — the caller named one, or the response offered more than one series. A query
      // answered by a single series keeps the bare name, so re-running it still replaces its own
      // table.
      const selectionMade = statCd !== undefined || methodId !== undefined || seriesList.length > 1;
      const tableName = assertCanvasTableName(
        [
          'water_series',
          sanitizeIdentifierToken(input.site),
          sanitizeIdentifierToken(input.parameterCd),
          SERIES_TYPE_TOKENS[input.seriesType],
          sanitizeIdentifierToken(input.startDate.replaceAll('-', '')),
          sanitizeIdentifierToken(input.endDate.replaceAll('-', '')),
          ...(selectionMade ? [shortHash({ statCd: ts.statCd, methodId: ts.methodId }, 7)] : []),
        ].join('_'),
      );

      const spillResult = await spillover({
        canvas: instance,
        source: stagedRows(ts, input.seriesType),
        schema: STAGED_COLUMNS[input.seriesType],
        tableName,
        previewChars: PREVIEW_CHARS,
        signal: ctx.signal,
      });

      // spillover() fills its preview from the head of the source, so previewRows holds the OLDEST
      // records that fit the character budget. For a time series the recent end is almost always
      // the one that matters — and the no-canvas path below already returns the most recent — so
      // the inline slice is the tail of the same chronological rows at the count the budget chose.
      // The rows handed to spillover() stay in order, so the staged table holds every record
      // chronologically. Sliced from the front index rather than a negative offset: slice(-0)
      // returns the whole array, which would silently inline the full series at an empty preview.
      const values = ts.values.slice(totalRecords - spillResult.previewRows.length);

      emitNotice(
        spillResult.spilled
          ? `Staged all ${totalRecords} records to table "${spillResult.handle.tableName}" — use water_dataframe_describe to inspect its columns, then water_dataframe_query to analyze the full series with SQL (canvas_id "${instance.canvasId}"). Showing last ${values.length} of ${totalRecords} records inline.`
          : nothingStagedNotice,
      );

      return {
        ...selected,
        values,
        totalRecords,
        truncated: spillResult.spilled,
        canvas_id: spillResult.spilled ? instance.canvasId : undefined,
        table_name: spillResult.spilled ? spillResult.handle.tableName : undefined,
        otherSeries,
      };
    }

    // No canvas: return last 500 records
    const truncated = totalRecords > SPILLOVER_THRESHOLD;
    const values = truncated ? ts.values.slice(-SPILLOVER_THRESHOLD) : ts.values;

    if (truncated) {
      // Reaching a truncated result here means no provider is enabled — the spillover branch owns
      // every over-threshold path when one is. A supplied canvas_id is named for the same reason
      // the inline case names it: silence is indistinguishable from data having been staged.
      const unusedCanvas = input.canvas_id
        ? ` DataCanvas is not enabled on this server, so the series was not staged and canvas "${input.canvas_id}" went unused.`
        : '';
      emitNotice(
        `Result truncated to the most recent ${SPILLOVER_THRESHOLD} of ${totalRecords} records — narrow the date range or enable DataCanvas for full access.${unusedCanvas}`,
      );
    } else {
      emitNotice(nothingStagedNotice);
    }

    return {
      ...selected,
      values,
      totalRecords,
      truncated,
      canvas_id: undefined,
      table_name: undefined,
      otherSeries,
    };
  },

  format(result) {
    const lines = [
      `### ${result.siteName} (${result.siteNumber})`,
      `**Parameter:** ${result.parameterName} (${result.parameterCd}) | **Unit:** ${result.unitCode}`,
      `**Series type:** ${result.seriesType} | **Total records:** ${result.totalRecords}`,
      `**Statistic:** ${statisticLabel(result)} | **Method:** ${result.methodDescription ?? '(no description)'} | **Method ID:** ${result.methodId ?? 'none'}`,
    ];

    if (result.otherSeries.length > 0) {
      lines.push(
        `**Other series for this query** (re-request with ${reRequestInputs(result.seriesType)}): ${result.otherSeries
          .map(
            (s) =>
              `${statisticLabel(s)}, ${s.methodDescription ?? '(no description)'} (methodId ${s.methodId ?? 'none'}), ${s.recordCount} records`,
          )
          .join('; ')}`,
      );
    }

    // Keyed on canvas_id alone: the staged table is worth naming whenever one exists, and the
    // caption names the inline slice's direction the way the no-canvas caption below always has.
    if (result.canvas_id) {
      lines.push(
        `**Canvas:** \`${result.canvas_id}\` | **Table:** \`${result.table_name}\``,
        `*(result truncated — showing last ${result.values.length} of ${result.totalRecords} records; use water_dataframe_describe for this table's columns, then water_dataframe_query for the full series)*`,
      );
    } else if (result.truncated) {
      lines.push(
        `*(showing last ${result.values.length} of ${result.totalRecords} records — narrow the date range or enable DataCanvas for full access)*`,
      );
    }

    lines.push('');
    // Render every record in result.values so content[] mirrors structuredContent.values exactly.
    // The set is already bounded upstream — the character-budgeted canvas preview, or the last 500
    // on the no-canvas path — so there is no secondary inline cap to disclose here; the truncation
    // caption above covers the values-vs-totalRecords relationship.
    for (const v of result.values) {
      const qualifier = v.qualifiers.length > 0 ? ` [${v.qualifiers.join(',')}]` : '';
      lines.push(
        v.value === ''
          ? `- ${v.dateTime}: no data${qualifier}${recordDetails(v)}`
          : `- ${v.dateTime}: **${v.value}** ${result.unitCode}${qualifier}${recordDetails(v)}`,
      );
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
