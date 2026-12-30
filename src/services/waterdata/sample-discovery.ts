/**
 * @fileoverview Discover sites with sample results. Only a recency query needs individual activities.
 * @module services/waterdata/sample-discovery
 */
import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { ActivityTimeSchema, activityTime, sampleCsv } from './sample-csv.js';
import { SAMPLE_GROUPS } from './sample-results.js';
import type { FindSitesParams } from './site-discovery.js';
import { stateFipsCode } from './state-fips-codes.js';
import { fetchSampleCsv, type WaterDataRequest } from './water-data-client.js';

const Location = z.object({ Location_Identifier: z.string().min(1) });
const Activity = Location.extend(ActivityTimeSchema.shape);
const DAY_MS = 86400000;

/** Calendar years and months clamp to the target month's last day. PeriodSchema validates the units. */
function windowStart(period: string, end: number) {
  const [calendar = '', clock = ''] = period.slice(1).split('T');
  const units = new Map(
    [...calendar.matchAll(/(\d+)([YMWD])/gy)].map(([, n, k]) => [k, Number(n)]),
  );
  const time = new Map(
    [...clock.matchAll(/(\d+(?:\.\d+)?)([HMS])/gy)].map(([, n, k]) => [k, Number(n)]),
  );
  const start = new Date(end);
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - 12 * (units.get('Y') ?? 0) - (units.get('M') ?? 0), 1);
  const last = new Date(start);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  start.setUTCDate(Math.min(day, last.getUTCDate()));
  const days = 7 * (units.get('W') ?? 0) + (units.get('D') ?? 0);
  const seconds = 3600 * (time.get('H') ?? 0) + 60 * (time.get('M') ?? 0) + (time.get('S') ?? 0);
  const cutoff = start.getTime() - days * DAY_MS - seconds * 1000;
  if (!Number.isFinite(cutoff) || cutoff < Date.parse('0001-01-02'))
    throw validationError('observedWithin extends beyond the supported sample calendar.', {
      reason: 'invalid_request',
    });
  return cutoff;
}

function sampleQuery(params: FindSitesParams) {
  const query = new URLSearchParams();
  if (params.stateCd) query.set('stateFips', `US:${stateFipsCode(params.stateCd)}`);
  for (const county of params.countyCd?.split(',') ?? [])
    query.append('countyFips', `US:${county.slice(0, 2)}:${county.slice(2)}`);
  if (params.huc) query.set('hydrologicUnit', params.huc);
  if (params.bbox) query.set('boundingBox', params.bbox);
  // A geographic locations/site request alone includes locations with no results.
  if (params.parameterCd)
    for (const code of params.parameterCd.split(',')) query.append('usgsPCode', code);
  else for (const group of SAMPLE_GROUPS) query.append('characteristicGroup', group);
  return query;
}

/** Return the newest matching instant by agency-prefixed ID, or null for the undated site profile. */
export function sampleSites(params: FindSitesParams, request: WaterDataRequest) {
  const query = sampleQuery(params);
  const sites = new Map<string, string | null>();
  if (!params.observedWithin)
    return fetchSampleCsv(
      'locations/site',
      query,
      (body) => {
        for (const row of sampleCsv(body, Location)) sites.set(row.Location_Identifier, null);
        return sites;
      },
      request,
    );

  /** Pad the local date filters by a day before comparing instants across UTC midnight. */
  const end = Date.now();
  const start = windowStart(params.observedWithin, end);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const firstDay = day(start);
  const lastDay = day(end);
  query.set('activityStartDateLower', day(start - DAY_MS));
  query.set('activityStartDateUpper', day(end + DAY_MS));
  return fetchSampleCsv(
    'activities/sampact',
    query,
    (body) => {
      for (const row of sampleCsv(body, Activity)) {
        const local = activityTime(row);
        if (!local) continue;
        const dateOnly = local.length === 10;
        const ms = Date.parse(local);
        if (dateOnly ? local < firstDay || local > lastDay : ms < start || ms > end) continue;
        const id = row.Location_Identifier;
        const previous = sites.get(id);
        const instant = new Date(ms).toISOString();
        if (!previous || instant > previous) sites.set(id, instant);
      }
      return sites;
    },
    request,
  );
}
