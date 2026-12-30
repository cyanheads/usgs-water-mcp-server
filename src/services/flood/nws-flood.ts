/**
 * @fileoverview National Water Prediction Service categories and forecast highs for USGS gages.
 * @module services/flood/nws-flood
 */
import { z } from '@cyanheads/mcp-ts-core';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { WaterDataRequest } from '@/services/waterdata/water-data-client.js';
import { checkFloodFailure, FloodStatus, floodRequest } from './flood-request.js';

const BASE = 'https://api.water.noaa.gov/nwps/v1/gauges/';
const Limit = z.object({ stage: z.number().nullish(), flow: z.number().nullish() }).nullish();
const Gauge = z.object({
  usgsId: z.string(),
  lid: z.string().regex(/^[a-zA-Z0-9]+$/),
  status: z
    .object({
      observed: z
        .object({
          floodCategory: z.string().nullish(),
          validTime: z.string().nullish(),
        })
        .nullish(),
    })
    .nullish(),
  flood: z
    .object({
      stageUnits: z.string().nullish(),
      flowUnits: z.string().nullish(),
      categories: z
        .object({ action: Limit, minor: Limit, moderate: Limit, major: Limit })
        .nullish(),
    })
    .nullish(),
});
const Forecast = z.object({
  primaryName: z.string().nullish(),
  primaryUnits: z.string().nullish(),
  issuedTime: z.string().nullish(),
  data: z.array(
    z.object({ validTime: z.iso.datetime({ offset: true }), primary: z.number().nullish() }),
  ),
});
const Levels = z.object({
  unit: z.string().nullable().describe('Published unit for all four thresholds.'),
  action: z.number().nullable().describe('NWS action threshold.'),
  minor: z.number().nullable().describe('NWS minor flood threshold.'),
  moderate: z.number().nullable().describe('NWS moderate flood threshold.'),
  major: z.number().nullable().describe('NWS major flood threshold.'),
});
const High = z.object({
  quantity: z.string().describe('Primary forecast quantity, e.g. Stage or River Discharge.'),
  unit: z.string().describe('Forecast unit, which can differ from the threshold unit.'),
  highest: z.number().describe('Highest remaining forecast value, not necessarily a crest.'),
  issuedAt: z.string().nullable().describe('Forecast issuance timestamp when published.'),
  at: z.string().describe('Valid time of the highest remaining point, earliest on ties.'),
});
const Flood = z.object({
  gaugeId: z.string().describe('NWS location identifier.'),
  category: z
    .string()
    .nullable()
    .describe('Observed category as published by NWS, independent of the USGS reading.'),
  observedAt: z.string().nullable().describe('Time of the NWS observation.'),
  thresholds: z
    .object({
      stage: Levels.describe('Stage thresholds. Null values are undefined.'),
      flow: Levels.describe('Discharge thresholds. Null values are undefined.'),
    })
    .describe(
      'NWS thresholds at this gauge. Never infer a category by comparing across datums or units.',
    ),
  forecastStatus: FloodStatus.describe(
    'no_record means no remaining forecast points. unavailable means the forecast could not be read.',
  ),
  forecast: High.nullable().describe(
    'Highest remaining forecast point for the primary quantity, when available.',
  ),
});

/** Omit both fields outside USGS discharge and stage. */
export const nwsFields = {
  nwsFloodStatus: FloodStatus.optional().describe(
    'USGS 00060 and 00065 only. no_record means no matching NWS gauge, unavailable means the lookup failed.',
  ),
  nwsFlood: Flood.nullable()
    .optional()
    .describe('NWS gauge status, thresholds and forecast high when available.'),
};
type Fields = z.infer<z.ZodObject<typeof nwsFields>>;

function measured(value: number | null | undefined) {
  return value === -9999 ? null : (value ?? null);
}

function timestamp(time: string | null | undefined) {
  return time && !time.startsWith('0001-') && Number.isFinite(Date.parse(time)) ? time : null;
}

async function lookup<S extends z.ZodType>(path: string, schema: S, request: WaterDataRequest) {
  try {
    return (await floodRequest(new URL(path, BASE), schema, request)).data;
  } catch (error) {
    if (error instanceof McpError && error.data?.status === 404 && !request.signal?.aborted)
      return null;
    throw error;
  }
}

async function high(lid: string, request: WaterDataRequest) {
  const result = await lookup(`${lid}/stageflow/forecast`, Forecast, request);
  if (!result) return null;
  const now = Date.now();
  let peak: z.infer<typeof High> | null = null;
  for (const point of result.data) {
    const value = measured(point.primary);
    const time = Date.parse(point.validTime);
    if (value === null || time < now) continue;
    if (!result.primaryName || !result.primaryUnits)
      throw serviceUnavailable('Incomplete forecast units.');
    if (!peak || value > peak.highest || (value === peak.highest && time < Date.parse(peak.at))) {
      peak = {
        quantity: result.primaryName,
        unit: result.primaryUnits,
        highest: value,
        at: point.validTime,
        issuedAt: timestamp(result.issuedTime),
      };
    }
  }
  return peak;
}

async function gauge(site: string, request: WaterDataRequest): Promise<Fields> {
  const data = await lookup(site, Gauge, request);
  if (!data) return { nwsFloodStatus: 'no_record', nwsFlood: null };
  if (data.usgsId !== site) throw serviceUnavailable('NWPS returned a different station.');
  const categories = data.flood?.categories;
  function thresholds(kind: 'flow' | 'stage', unit: string | null | undefined) {
    return {
      unit: unit || null,
      action: measured(categories?.action?.[kind]),
      minor: measured(categories?.minor?.[kind]),
      moderate: measured(categories?.moderate?.[kind]),
      major: measured(categories?.major?.[kind]),
    };
  }
  let forecast = null;
  let forecastStatus: z.infer<typeof FloodStatus>;
  try {
    forecast = await high(data.lid, request);
    forecastStatus = forecast ? 'available' : 'no_record';
  } catch (error) {
    checkFloodFailure(error, request);
    forecastStatus = 'unavailable';
  }
  return {
    nwsFloodStatus: 'available',
    nwsFlood: {
      gaugeId: data.lid,
      category: data.status?.observed?.floodCategory || null,
      observedAt: timestamp(data.status?.observed?.validTime),
      thresholds: {
        stage: thresholds('stage', data.flood?.stageUnits),
        flow: thresholds('flow', data.flood?.flowUnits),
      },
      forecastStatus,
      forecast,
    },
  };
}

/** NWPS has no USGS-ID batch route. Keep at most five exchanges in flight per tool call. */
export async function nwsFlood(sites: string[], request: WaterDataRequest) {
  const results = new Map<string, Fields>();
  const queue = sites.values();
  async function worker() {
    for (const site of queue) {
      try {
        results.set(site, await gauge(site, request));
      } catch (error) {
        checkFloodFailure(error, request);
        results.set(site, { nwsFloodStatus: 'unavailable', nwsFlood: null });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, sites.length) }, worker));
  return results;
}

/** Keep units attached to the source quantity. */
export function formatNws(row: Fields) {
  const lines: string[] = [];
  if (row.nwsFloodStatus) lines.push(`**NWS flood status:** ${row.nwsFloodStatus}`);
  const f = row.nwsFlood;
  if (!f) return lines;
  const show = (s: string | null) => escapeMarkdownInline(s ?? 'unknown');
  lines.push(
    `**NWS gauge:** ${show(f.gaugeId)} | category ${show(f.category)} | observed ${show(f.observedAt)}`,
  );
  for (const [kind, level] of Object.entries(f.thresholds)) {
    lines.push(
      `**NWS ${kind} thresholds (${show(level.unit)}):** action ${level.action ?? 'N/A'}, minor ${level.minor ?? 'N/A'}, moderate ${level.moderate ?? 'N/A'}, major ${level.major ?? 'N/A'}`,
    );
  }
  lines.push(`**NWS forecast:** ${f.forecastStatus}`);
  const p = f.forecast;
  if (p)
    lines.push(
      `**Forecast high:** ${show(p.quantity)} ${p.highest} ${show(p.unit)} at ${show(p.at)} (issued ${show(p.issuedAt)})`,
    );
  return lines;
}
