/**
 * @fileoverview GageStats peak-flow studies. Internal station IDs are distinct from USGS codes,
 * and a station can have several preferred studies for the same annual chance.
 * @module services/flood/flood-frequency
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { awaitShared } from '@/services/waterdata/await-shared.js';
import { startDeadline } from '@/services/waterdata/request-deadline.js';
import { failFast, type WaterDataRequest } from '@/services/waterdata/water-data-client.js';
import { checkFloodFailure, FloodStatus, floodRequest } from './flood-request.js';

const BASE = 'https://api.water.usgs.gov/streamstats/gagestatsservices/';
const Station = z.object({ id: z.int(), code: z.string(), agencyID: z.int() });
const Citation = z.object({
  id: z.int(),
  title: z.string().nullish(),
  citationURL: z.string().nullish(),
});
const Stat = z.object({
  id: z.int(),
  stationID: z.int(),
  statisticGroupTypeID: z.int(),
  citationID: z.int().nullish(),
  value: z.number().nullish(),
  unitTypeID: z.int().nullish(),
  comments: z.string().nullish(),
  yearsofRecord: z.number().nullish(),
  isPreferred: z.boolean().nullish(),
  regressionType: z.object({ code: z.string() }),
  predictionInterval: z
    .object({
      lowerConfidenceInterval: z.number().nullish(),
      upperConfidenceInterval: z.number().nullish(),
    })
    .nullish(),
});
const Estimate = z.object({
  code: z.string().describe('GageStats regression type code.'),
  method: z
    .string()
    .describe('At-site, weighted, regression, regulated, urban or alternate estimate.'),
  annualChancePercent: z.number().describe('Annual exceedance probability in percent.'),
  value: z.number().describe('Published peak flow in the indicated unit.'),
  unit: z.string().describe('Unit of the flow and its confidence limits.'),
  preferred: z.boolean().nullable().describe('Preferred flag on this estimate, when supplied.'),
  yearsOfRecord: z
    .number()
    .nullable()
    .describe('Length of the record used in years, if published.'),
  remarks: z
    .string()
    .nullable()
    .describe('Study remarks including the original data range, where supplied.'),
  lowerConfidenceLimit: z.number().nullable().describe('Lower confidence limit when published.'),
  upperConfidenceLimit: z.number().nullable().describe('Upper confidence limit when published.'),
});
const Study = z.object({
  citationId: z.int().nullable().describe('GageStats citation identifier, if supplied.'),
  title: z.string().nullable().describe('Study title, when published.'),
  url: z.string().nullable().describe('Study URL, when published.'),
  estimates: z
    .array(Estimate.describe('One published estimate for an annual chance and method.'))
    .describe('Estimates in this study. Multiple studies may designate preferred values.'),
});

/** Shared by conditions rows and the selected discharge peak series. */
export const frequencyFields = {
  floodFrequencyStatus: FloodStatus.optional().describe(
    'USGS discharge only. no_record means no published annual chance flows, unavailable means the lookup failed or was incomplete.',
  ),
  floodFrequency: z
    .array(Study.describe('One study and its peak flow estimates.'))
    .nullable()
    .optional()
    .describe(
      'USGS GageStats annual exceedance flows grouped by study. Compare like units and consider regulation and record dates.',
    ),
};
type Fields = z.infer<z.ZodObject<typeof frequencyFields>>;

/** Separate pages overlap even with a stable total. Re-read the complete set in one response. */
async function complete<S extends z.ZodType<{ id: number }>>(
  path: string,
  schema: S,
  count: number,
  request: WaterDataRequest,
) {
  const url = new URL(path, BASE);
  for (let attempt = 0; attempt < 2; attempt++) {
    url.searchParams.set('pageCount', String(count));
    const { data, headers } = await floodRequest(url, z.array(schema), request);
    const total = headers.get('x-usgswim-messages')?.match(/Total Count: *(\d+)/)?.[1];
    if (!total) break;
    const expected = Number(total);
    if (expected === data.length && new Set(data.map((x) => x.id)).size === expected) return data;
    if (expected <= count) break;
    count = expected;
  }
  throw serviceUnavailable('Incomplete GageStats result.');
}

/** Both reference tables are global, stable across sites and much larger than a single result. */
function referenceTable<T>(name: string, read: (req: WaterDataRequest) => Promise<T>) {
  let cached: { expires: number; load: Promise<T> } | undefined;
  return (request: WaterDataRequest) => {
    if (!cached || cached.expires <= Date.now()) {
      // Only the starter's wait inherits its remaining budget. Other callers share the load.
      const load = read({ ...request, deadline: startDeadline(), signal: undefined }).catch(
        (error: unknown) => {
          cached = undefined;
          throw error;
        },
      );
      cached = { load, expires: Date.now() + 86_400_000 };
    }
    return awaitShared(cached.load, request, name);
  };
}

const stations = referenceTable('GageStats stations', async (req) => {
  const rows = await complete('stations?statisticGroups=2&agencies=1', Station, 20000, req);
  return new Map(rows.filter((r) => r.agencyID === 1).map((r) => [r.id, r.code]));
});

const citations = referenceTable('GageStats citations', async (req) => {
  // The citations dictionary, unlike stations and statistics, has no pagination header.
  const { data } = await floodRequest(new URL('citations', BASE), z.array(Citation), req);
  return new Map(data.map((r) => [r.id, r]));
});

const methods = new Map([
  ['', 'at-site'],
  ['W', 'weighted'],
  ['R', 'regression'],
  ['G', 'regulated'],
  ['U', 'urban'],
  ['A', 'alternate'],
]);

function studies(
  rows: z.infer<typeof Stat>[],
  refs: Map<number, z.infer<typeof Citation>>,
): Fields {
  const groups = new Map<number | null, z.infer<typeof Study>>();
  for (const row of rows) {
    const code = row.regressionType.code;
    if (!code.endsWith('AEP')) continue;
    const match = /^([A-Z]?)PK(\d+(?:_\d+)?)AEP$/.exec(code);
    const method = match && methods.get(match[1] ?? '');
    const chance = Number(match?.[2]?.replaceAll('_', '.'));
    const citationId = row.citationID ?? null;
    const ref = citationId === null ? undefined : refs.get(citationId);
    if (
      !method ||
      !(chance > 0 && chance <= 100) ||
      row.value == null ||
      row.value < 0 ||
      (citationId !== null && !ref) ||
      (row.unitTypeID !== 44 && row.unitTypeID !== 13)
    ) {
      return { floodFrequencyStatus: 'unavailable', floodFrequency: null };
    }
    let study = groups.get(citationId);
    if (!study) {
      study = {
        citationId,
        title: ref?.title ?? null,
        url: ref?.citationURL && ref.citationURL !== 'null' ? ref.citationURL : null,
        estimates: [],
      };
      groups.set(citationId, study);
    }
    study.estimates.push({
      code,
      method,
      annualChancePercent: chance,
      value: row.value,
      unit: row.unitTypeID === 44 ? 'ft3/s' : 'm3/s',
      preferred: row.isPreferred ?? null,
      yearsOfRecord: row.yearsofRecord ?? null,
      remarks: row.comments ?? null,
      lowerConfidenceLimit: row.predictionInterval?.lowerConfidenceInterval ?? null,
      upperConfidenceLimit: row.predictionInterval?.upperConfidenceInterval ?? null,
    });
  }
  return groups.size
    ? { floodFrequencyStatus: 'available', floodFrequency: [...groups.values()] }
    : { floodFrequencyStatus: 'no_record', floodFrequency: null };
}

/** Batch a tool call's distinct USGS sites. Validate the complete join before claiming an absence. */
export async function floodFrequency(sites: string[], request: WaterDataRequest) {
  const results = new Map<string, Fields>();
  if (!sites.length) return results;
  try {
    const [codes, refs, rows] = await failFast(request, (scoped) =>
      Promise.all([
        stations(scoped),
        citations(scoped),
        complete(
          `statistics?statisticGroups=2&stationIDorCode=${sites.join(',')}`,
          Stat,
          8000,
          scoped,
        ),
      ]),
    );
    const requested = new Set(sites);
    const bySite = Map.groupBy(rows, (row) => {
      const code = codes.get(row.stationID);
      if (!code || !requested.has(code) || row.statisticGroupTypeID !== 2)
        throw serviceUnavailable('Unmatched GageStats station or group.');
      return code;
    });
    for (const site of sites) results.set(site, studies(bySite.get(site) ?? [], refs));
  } catch (error) {
    checkFloodFailure(error, request);
    for (const site of sites)
      results.set(site, { floodFrequencyStatus: 'unavailable', floodFrequency: null });
  }
  return results;
}

/** Keep estimate provenance, published flags and uncertainty on the text surface. */
export function formatFrequency(row: Fields) {
  const lines: string[] = [];
  if (row.floodFrequencyStatus)
    lines.push(`**GageStats flood frequency:** ${row.floodFrequencyStatus}`);
  for (const study of row.floodFrequency ?? []) {
    const title = study.title ?? 'Untitled study';
    lines.push(
      `**Study ${study.citationId ?? 'unknown'}:** ${study.url ? markdownLink(title, study.url) : escapeMarkdownInline(title)}`,
    );
    for (const e of study.estimates) {
      lines.push(
        `- ${escapeMarkdownInline(e.code)} (${escapeMarkdownInline(e.method)}, ${e.annualChancePercent}% annual chance): ${e.value} ${escapeMarkdownInline(e.unit)} | lower ${e.lowerConfidenceLimit ?? 'N/A'}, upper ${e.upperConfidenceLimit ?? 'N/A'} | preferred ${e.preferred ?? 'unknown'} | years ${e.yearsOfRecord ?? 'unknown'} | ${escapeMarkdownInline(e.remarks ?? 'no remarks')}`,
      );
    }
  }
  return lines;
}
