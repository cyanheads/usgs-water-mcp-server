/**
 * @fileoverview Site sample inventory by characteristic. Only the narrow results profile carries codes.
 * @module services/waterdata/sample-catalog
 */
import { z } from '@cyanheads/mcp-ts-core';
import { invalidSampleData, sampleCsv } from './sample-csv.js';
import { sampleResults } from './sample-results.js';
import type { ResolvedSite } from './site-resolver.js';
import { fetchSampleCsv, type WaterDataRequest } from './water-data-client.js';

const date = z.union([z.iso.date(), z.literal('')]);
const Summary = z.object({
  monitoringLocationIdentifier: z.string(),
  characteristicGroup: z.string(),
  characteristic: z.string(),
  characteristicUserSupplied: z.string(),
  resultCount: z.string().regex(/^\d+$/).pipe(z.coerce.number<string>().int().nonnegative()),
  firstActivity: date,
  mostRecentActivity: date,
});
const nullable = z.string().nullable();

/** A sample inventory entry has calendar dates, never an OGC series ID. */
export const SampleSummary = z
  .object({
    seriesType: z.literal('sample').describe('Use water_get_samples for these results.'),
    characteristicGroup: nullable.describe('Group accepted by water_get_samples.'),
    characteristic: nullable.describe('Standard characteristic name.'),
    name: nullable.describe('Provider-supplied characteristic name.'),
    parameterCd: nullable.describe(
      'USGS code on code-filtered requests. The general summary omits it.',
    ),
    resultCount: z.number().int().describe('Number of results including quality-control samples.'),
    firstActivity: nullable.describe('Earliest activity date, or null if unavailable.'),
    mostRecentActivity: nullable.describe('Most recent activity date, or null if unavailable.'),
  })
  .describe('One characteristic as sampled at this site.');
type Entry = z.infer<typeof SampleSummary>;

async function byCode(site: ResolvedSite, code: string, request: WaterDataRequest) {
  const rows = await sampleResults(
    new Map([[site.monitoringLocationId, site.siteNumber]]),
    { codes: [code] },
    request,
  );
  const groups = new Map<string, Entry>();
  for (const { characteristicGroup, characteristic, name, date } of rows) {
    const key = JSON.stringify([characteristicGroup, characteristic, name]);
    const prior = groups.get(key);
    if (!prior) {
      groups.set(key, {
        seriesType: 'sample',
        characteristicGroup,
        characteristic,
        name,
        parameterCd: code,
        resultCount: 1,
        firstActivity: date,
        mostRecentActivity: date,
      });
      continue;
    }
    prior.resultCount++;
    if (date && (!prior.firstActivity || date < prior.firstActivity)) prior.firstActivity = date;
    if (date && (!prior.mostRecentActivity || date > prior.mostRecentActivity))
      prior.mostRecentActivity = date;
  }
  return [...groups.values()];
}

/** Both endpoints return unpaged downloads. Sort on the complete row for repeatable cursor slices. */
export async function sampleCatalog(
  site: ResolvedSite,
  code: string | undefined,
  request: WaterDataRequest,
) {
  const id = site.monitoringLocationId;
  const rows = code
    ? await byCode(site, code, request)
    : await fetchSampleCsv(
        `summary/${encodeURIComponent(id)}`,
        new URLSearchParams(),
        (body) =>
          sampleCsv(body, Summary).map((row): Entry => {
            if (row.monitoringLocationIdentifier !== id)
              throw invalidSampleData('a summary for another site');
            return {
              seriesType: 'sample',
              characteristicGroup: row.characteristicGroup || null,
              characteristic: row.characteristic || null,
              name: row.characteristicUserSupplied || null,
              parameterCd: null,
              resultCount: row.resultCount,
              firstActivity: row.firstActivity || null,
              mostRecentActivity: row.mostRecentActivity || null,
            };
          }),
        request,
      );
  return rows.sort(
    (a, b) =>
      (a.characteristicGroup ?? '').localeCompare(b.characteristicGroup ?? '') ||
      (a.characteristic ?? '').localeCompare(b.characteristic ?? '') ||
      (a.name ?? '').localeCompare(b.name ?? ''),
  );
}
