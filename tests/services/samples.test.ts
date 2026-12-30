/**
 * @fileoverview Exercise the Samples endpoints through the tools and the real request client.
 * @module tests/services/samples.test
 */

import { ok } from 'node:assert/strict';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type FetchMockResponder, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { allText } from '../helpers/content-block.js';
import {
  createWaterDataFake,
  jsonResponse,
  ogcPage,
  ogcRoute,
  rateLimitResponse,
  stalled,
  type WaterDataFake,
  waterDataFixture,
} from '../helpers/water-data-fake.js';

let water: WaterDataFake;
const site = '01400640';
const id = 'USGS-01400640';
const location = {
  id,
  properties: { monitoring_location_number: site, agency_code: 'USGS', site_type_code: 'ST' },
};
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('USGS_API_KEY', undefined);
  water = createWaterDataFake();
  water.install();
  water.route(
    ogcRoute('monitoring-locations', (req) => {
      const numbers = new URL(req.url).searchParams.get('monitoring_location_number');
      const known = [
        location,
        ...['05116500', '01646500', '375700087260016'].map((n) => {
          const agency = n === '375700087260016' ? 'IN002' : 'USGS';
          return {
            id: `${agency}-${n}`,
            properties: { monitoring_location_number: n, agency_code: agency },
          };
        }),
      ];
      return jsonResponse(
        ogcPage(
          numbers
            ? known.filter((r) =>
                numbers.split(',').includes(r.properties.monitoring_location_number),
              )
            : [location],
        ),
      );
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  water.restore();
});

it('keeps the default parameter search on the three observation collections', async () => {
  const { waterFindSites } = await import(
    '@/mcp-server/tools/definitions/water-find-sites.tool.js'
  );
  water.route(
    ...['latest-continuous', 'latest-daily', 'latest-field-measurements'].map((name) =>
      ogcRoute(name, () => jsonResponse(ogcPage([]))),
    ),
  );
  const result = await runToolContract(waterFindSites, { countyCd: '34021', parameterCd: '54117' });
  expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'no_sites_found' } } });
  expect(water.requests).toHaveLength(4);
});

it('includes matching sampled sites only when qw is selected', async () => {
  const { waterFindSites } = await import(
    '@/mcp-server/tools/definitions/water-find-sites.tool.js'
  );
  water.route({
    match: (req) => new URL(req.url).pathname === '/samples-data/locations/site',
    respond: new Response('Location_Identifier\nUSGS-01400640\n'),
  });
  const result = await runToolContract(waterFindSites, {
    countyCd: '34021',
    parameterCd: '54117',
    hasDataTypeCd: 'qw',
  });
  expect(result.structuredContent).toMatchObject({
    sites: [{ siteNumber: site, lastObservedAt: null }],
  });
  expect(JSON.stringify(result.content)).toContain(site);
  expect(allText(result.content)).toContain('**Last observed:** unknown');
  expect(allText(result.content)).not.toContain('none recorded');
  expect(water.requests[1]?.url.searchParams.get('countyFips')).toBe('US:34:021');
});

const narrow = 'results/narrow';
const summary = 'summary/USGS-01400640';
function serve(endpoint: string, respond: FetchMockResponder) {
  water.route({
    match: (req) => new URL(req.url).pathname === `/samples-data/${endpoint}`,
    respond,
  });
}
function fixture(name: string) {
  return waterDataFixture(`sample-${name}.csv`);
}
const getTool = async () =>
  (await import('@/mcp-server/tools/definitions/water-get-samples.tool.js')).waterGetSamples;
const getCatalog = async () =>
  (await import('@/mcp-server/tools/definitions/water-get-site-data-catalog.tool.js'))
    .waterGetSiteDataCatalog;

it.each([
  { parameterCd: '54117, 01049' },
  { parameterCd: ' 54117 \t,\n01049 ' },
  { parameterCd: ['54117', '01049'] },
])('sends distinct unpadded parameter keys for %j', async ({ parameterCd }) => {
  serve(narrow, new Response(fixture('lead')));
  const result = await runToolContract(await getTool(), { sites: ['05116500'], parameterCd });
  expect(result.structuredContent).toMatchObject({ total: 1, results: [{ parameterCd: '01049' }] });
  expect(allText(result.content)).toContain('<5.00 ug/L');
  expect(water.requests.at(-1)?.url.searchParams.getAll('usgsPCode')).toEqual(['54117', '01049']);
});

it('preserves the lead censoring level, two reported limits and quoted fields on both surfaces', async () => {
  vi.stubEnv('USGS_API_KEY', 'sample-test-key');
  serve(narrow, new Response(fixture('lead')));
  const result = await runToolContract(await getTool(), {
    sites: ['05116500'],
    parameterCd: ['01049'],
    startDate: '2024-01-08',
    endDate: '2024-01-08',
  });
  expect(result.structuredContent).toMatchObject({
    total: 1,
    nextOffset: null,
    results: [
      {
        dateTime: '2024-01-08T16:20:00-06:00',
        value: null,
        unit: 'ug/L',
        displayValue: '<5.00 ug/L',
        detection: 'Not Detected',
        censoringLevel: '5.00',
        method: 'Trace elements, wf, ICP-MS (ND)',
        limitA: { type: 'Censoring Level', value: '5.00', unit: 'ug/L' },
        limitB: { type: 'Lower Reporting Limit', value: '5.00', unit: 'ug/L' },
      },
    ],
  });
  expect(JSON.parse(allText(result.content))).toEqual(result.structuredContent);
  expect(water.requests[1]?.headers.get('X-Api-Key')).toBe('sample-test-key');
  expect(water.requests[1]?.url.href).not.toContain('sample-test-key');
  expect(Object.fromEntries(water.requests[1]!.url.searchParams)).toEqual({
    monitoringLocationIdentifier: 'USGS-05116500',
    usgsPCode: '01049',
    activityStartDateLower: '2024-01-08',
    activityStartDateUpper: '2024-01-08',
  });
});

it('uses actual agency prefixes, keeps a measured value below a reporting limit and separates missing sites', async () => {
  serve(narrow, new Response(fixture('agency')));
  const result = await runToolContract(await getTool(), {
    sites: ['375700087260016', 'USGS-01400640', site, '99999999'],
    parameterCd: '54117,01049',
  });
  expect(result.structuredContent).toMatchObject({
    results: [
      { displayValue: '2.0 ng/L', value: '2.0', detection: null, limitB: { value: '3.8' } },
    ],
    unknownSites: ['99999999'],
    noResultSites: [site],
    notice: expect.stringContaining('USGS-01400640'),
  });
  expect(water.requests[1]?.url.searchParams.getAll('monitoringLocationIdentifier')).toEqual([
    'USGS-01400640',
    'IN002-375700087260016',
  ]);
  expect(water.requests[1]?.url.searchParams.getAll('usgsPCode')).toEqual(['54117', '01049']);
});

it('walks all pages with PFAS shorthand and handles an offset past the last result', async () => {
  serve(narrow, () => new Response(fixture('pfos')));
  const tool = await getTool();
  for (const [offset, nextOffset, dates] of [
    [0, 2, ['2020-02-20', '2020-08-10']],
    [2, 4, ['2022-03-16', '2022-08-03']],
    [4, null, ['2023-02-15', '2023-09-20']],
    [6, null, []],
  ] as const) {
    const result = await runToolContract(tool, {
      sites: [site],
      characteristicGroup: 'pfas',
      offset,
      limit: 2,
    });
    expect(result.structuredContent).toMatchObject({
      total: 6,
      nextOffset,
      results: dates.map((date) => ({ date })),
    });
    if (offset === 4) expect(allText(result.content)).toContain('9.7 ng/L');
    if (offset === 6) expect(allText(result.content)).toContain('past the last result');
  }
  expect(water.requests[1]?.url.searchParams.getAll('characteristicGroup')).toEqual([
    'Organics, PFAS',
  ]);
});

it('respects summer EST, unknown zones, missing clocks and quality controls', async () => {
  const csv = fixture('nitrate').trimEnd();
  const row = csv.split('\n')[1]!;
  serve(
    narrow,
    new Response(
      [
        csv,
        row
          .replace('EST,,,', 'ZZZ,,,')
          .replace('Sample-Routine', 'Quality Control Sample-Field Blank'),
        row
          .replace('20:00:00,EST', ',')
          .replace('Sample-Routine', 'Quality Control Sample-Unspecified Replicate'),
      ].join('\n'),
    ),
  );
  const result = await runToolContract(await getTool(), {
    sites: ['01646500'],
    characteristicGroup: 'Nutrients',
  });
  expect(result.structuredContent).toMatchObject({
    results: expect.arrayContaining([
      expect.objectContaining({ dateTime: '2014-08-27T20:00:00-05:00', speciation: 'as N' }),
      expect.objectContaining({
        dateTime: null,
        timeZone: 'ZZZ',
        activityType: 'Quality Control Sample-Field Blank',
      }),
      expect.objectContaining({
        dateTime: '2014-08-27',
        activityType: 'Quality Control Sample-Unspecified Replicate',
      }),
    ]),
  });
});

it('keeps a blank value unknown when a reporting limit alone is present', async () => {
  serve(
    narrow,
    new Response(
      fixture('lead')
        .replace('Not Detected,Lead', ',Lead')
        .replace('Censoring Level,5.00,ug/L', ',,')
        .replace('Lead, water, filtered', '<b>Lead</b>, [x](y)\nfield'),
    ),
  );
  const result = await runToolContract(await getTool(), {
    sites: ['05116500'],
    parameterCd: '01049',
  });
  expect(result.structuredContent).toMatchObject({
    results: [{ value: null, unit: null, displayValue: null, name: '<b>Lead</b>, [x](y)\nfield' }],
  });
  expect(JSON.parse(allText(result.content))).toEqual(result.structuredContent);
});

it('accepts a header-only CSV as no matches, and defers sites beyond the shared batch size', async () => {
  serve(narrow, new Response(fixture('lead').split('\n')[0]));
  const result = await runToolContract(await getTool(), {
    sites: [site, ...Array.from({ length: 100 }, (_, i) => String(20000000 + i))],
    parameterCd: '01049',
  });
  expect(result.structuredContent).toMatchObject({
    total: 0,
    results: [],
    noResultSites: [site],
    deferredSites: ['20000099'],
  });
  expect(allText(result.content)).toContain('No matching results');
});

it.each([
  {},
  { characteristicGroup: 'bogus' },
  { parameterCd: '54117', characteristicGroup: 'PFAS' },
  { parameterCd: '54117', startDate: '2024-01-01', endDate: '2023-01-01' },
])('rejects invalid selectors before I/O %j', async (input) => {
  const result = await runToolContract(await getTool(), { sites: [site], ...input });
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_request' } },
  });
  expect(allText(result.content)).toContain('Send either parameterCd');
  expect(water.requests).toHaveLength(0);
});

it.each(['', '<html>bad response</html>', fixture('lead'), `${fixture('pfos')}"broken`])(
  'rejects malformed or mismatched responses once',
  async (body) => {
    serve(narrow, new Response(body));
    const result = await runToolContract(await getTool(), { sites: [site], parameterCd: '54117' });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'upstream_error', retryable: false } },
    });
    expect(allText(result.content)).toContain('non-retryable');
    expect(water.requests).toHaveLength(2);
  },
);

function metadata(parameterCode = '00060') {
  water.route(
    ogcRoute('time-series-metadata', () =>
      jsonResponse(ogcPage([{ id: 'series-1', properties: { parameter_code: parameterCode } }])),
    ),
    ogcRoute('field-measurements-metadata', () => jsonResponse(ogcPage([]))),
  );
}

it('fills a default page and continues into sample inventory with bound cursors', async () => {
  metadata();
  serve(summary, () => new Response(fixture('summary')));
  const tool = await getCatalog();
  const first = await runToolContract(tool, { site, limit: 2 });
  expect(first.structuredContent).toMatchObject({
    series: [{ timeSeriesId: 'series-1' }],
    samples: [
      { seriesType: 'sample', parameterCd: null, resultCount: 8, firstActivity: '2000-06-20' },
    ],
  });
  expect(allText(first.content)).toContain('**resultCount:** 8');
  const { nextCursor: cursor } = tool.output.parse(first.structuredContent);
  ok(cursor);
  const bad = await runToolContract(tool, { site, limit: 2, cursor, seriesType: 'sample' });
  expect(bad.structuredContent).toMatchObject({ error: { data: { reason: 'invalid_cursor' } } });
  const last = await runToolContract(tool, { site, limit: 2, cursor });
  expect(last.structuredContent).toMatchObject({
    series: [],
    samples: [{ resultCount: 2 }, { resultCount: 4 }],
    nextCursor: null,
  });
  expect(water.requests).toHaveLength(5);
});

it('derives a code-specific inventory from matching results alone', async () => {
  serve(narrow, new Response(fixture('pfos')));
  const result = await runToolContract(await getCatalog(), {
    site,
    seriesType: 'sample',
    parameterCd: '54117',
  });
  expect(result.structuredContent).toMatchObject({
    series: [],
    samples: [
      {
        parameterCd: '54117',
        firstActivity: '2020-02-20',
        mostRecentActivity: '2023-09-20',
        resultCount: 6,
      },
    ],
  });
  expect(water.requests).toHaveLength(2);
});

it.each([400, 422])('keeps explicit sample requests strict after HTTP %i', async (status) => {
  serve(summary, new Response('Rejected', { status }));
  const result = await runToolContract(await getCatalog(), { site, seriesType: 'sample' });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'upstream_error' } } });
  expect(water.requests).toHaveLength(2);
});

it.each([400, 422, 429, 503])(
  'preserves OGC data and exposes a retry cursor after Samples HTTP %i',
  async (status) => {
    const tool = await getCatalog();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    metadata();
    serve(summary, () =>
      status === 429 ? rateLimitResponse(90) : new Response('Unavailable', { status }),
    );
    const pending = runToolContract(tool, { site });
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      series: [{ timeSeriesId: 'series-1' }],
      sampleNotice: expect.stringContaining('unavailable'),
      nextCursor: expect.any(String),
    });
    expect(allText(result.content)).toContain('Follow nextCursor');
    expect(water.requests.filter((r) => r.url.pathname.includes('/samples-data/'))).toHaveLength(
      status === 503 ? 4 : 1,
    );
  },
);

it('keeps sensor rows when a code lookup fails and retries only Samples at the cursor', async () => {
  const tool = await getCatalog();
  metadata('54117');
  let attempts = 0;
  serve(narrow, () =>
    ++attempts === 1 ? new Response('Rejected', { status: 422 }) : new Response(fixture('pfos')),
  );
  const query = { site, parameterCd: '54117' };
  const first = await runToolContract(tool, query);
  expect(first.structuredContent).toMatchObject({
    series: [{ timeSeriesId: 'series-1' }],
    sampleNotice: expect.stringContaining('unavailable'),
    nextCursor: expect.any(String),
  });
  const { nextCursor: cursor } = tool.output.parse(first.structuredContent);
  ok(cursor);
  const next = await runToolContract(tool, { ...query, cursor });
  expect(next.structuredContent).toMatchObject({
    series: [],
    samples: [{ parameterCd: '54117', resultCount: 6 }],
    nextCursor: null,
  });
  expect(water.requests).toHaveLength(5);
});

it('does not hide cancellation during sample fill', async () => {
  const tool = await getCatalog();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  metadata();
  serve(summary, stalled);
  const controller = new AbortController();
  const pending = runToolContract(tool, { site }, { context: { signal: controller.signal } });
  await vi.advanceTimersByTimeAsync(0);
  expect(water.requests.at(-1)?.url.pathname).toContain('summary');
  controller.abort();
  expect((await pending).structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
});

it('unions qw and iv and checks the activity clock across UTC midnight', async () => {
  const { waterFindSites } = await import(
    '@/mcp-server/tools/definitions/water-find-sites.tool.js'
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-08-12T02:00:00Z'));
  water.route(
    ogcRoute(
      'latest-continuous',
      jsonResponse(
        ogcPage([{ properties: { monitoring_location_id: id, time: '2024-08-12T00:00:00Z' } }]),
      ),
    ),
  );
  serve(
    'activities/sampact',
    new Response(
      'Location_Identifier,Activity_StartDate,Activity_StartTime,Activity_StartTimeZone\nUSGS-01400640,2024-08-11,20:30:00,EST\nUSGS-01400640,2024-08-11,23:30:00,EST\nOTHER-01400640,2024-08-11,20:45:00,EST\n',
    ),
  );
  const result = await runToolContract(waterFindSites, {
    huc: '02',
    observedWithin: 'PT1H',
    hasDataTypeCd: 'iv,QW',
    parameterCd: '54117,01049',
  });
  expect(result.structuredContent).toMatchObject({
    sites: [{ siteNumber: site, lastObservedAt: '2024-08-12T01:30:00.000Z' }],
  });
  const params = water.requests.at(-1)?.url.searchParams;
  expect(params?.getAll('usgsPCode')).toEqual(['54117', '01049']);
  expect(params?.get('activityStartDateLower')).toBe('2024-08-11');
  expect(params?.get('hydrologicUnit')).toBe('02');
});

it('checks all characteristic groups for qw alone, including PFAS, without limiting the date range', async () => {
  const { waterFindSites } = await import(
    '@/mcp-server/tools/definitions/water-find-sites.tool.js'
  );
  serve('locations/site', new Response('Location_Identifier\nUSGS-01400640\n'));
  const result = await runToolContract(waterFindSites, { stateCd: 'nj', hasDataTypeCd: 'qw' });
  expect(result.structuredContent).toMatchObject({
    sites: [{ siteNumber: site, lastObservedAt: null }],
  });
  const params = water.requests[1]?.url.searchParams;
  expect(params?.get('stateFips')).toBe('US:34');
  expect(params?.getAll('characteristicGroup')).toHaveLength(18);
  expect(params?.getAll('characteristicGroup')).toContain('Organics, PFAS');
  expect(params?.has('activityStartDateLower')).toBe(false);
});

it('applies the calendar month boundary and preserves the date-only discovery convention', async () => {
  const { waterFindSites } = await import(
    '@/mcp-server/tools/definitions/water-find-sites.tool.js'
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-03-31T12:00:00Z'));
  serve(
    'activities/sampact',
    new Response(
      'Location_Identifier,Activity_StartDate,Activity_StartTime,Activity_StartTimeZone\nUSGS-01400640,2024-02-29,,\nUSGS-01400640,2024-02-29,11:59:59,UTC\n',
    ),
  );
  const result = await runToolContract(waterFindSites, {
    bbox: '-75,39,-74,41',
    hasDataTypeCd: 'qw',
    observedWithin: 'P1M',
  });
  expect(result.structuredContent).toMatchObject({
    sites: [{ siteNumber: site, lastObservedAt: '2024-02-29T00:00:00.000Z' }],
  });
  expect(water.requests[1]?.url.searchParams.get('boundingBox')).toBe('-75,39,-74,41');
});

it('does not pass off an agency mismatch as a sample at the selected site', async () => {
  const { waterFindSites } = await import(
    '@/mcp-server/tools/definitions/water-find-sites.tool.js'
  );
  serve('locations/site', new Response('Location_Identifier\nOTHER-01400640\n'));
  const result = await runToolContract(waterFindSites, {
    countyCd: '34021,34025',
    hasDataTypeCd: 'qw',
  });
  expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'no_sites_found' } } });
  expect(water.requests[1]?.url.searchParams.getAll('countyFips')).toEqual([
    'US:34:021',
    'US:34:025',
  ]);
});

it('shares the request deadline with the download and returns timeout recovery', async () => {
  const tool = await getTool();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  serve(narrow, stalled);
  const pending = runToolContract(tool, { sites: [site], parameterCd: '54117' });
  await vi.advanceTimersByTimeAsync(46000);
  const result = await pending;
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_timeout' } },
  });
  expect(allText(result.content)).toContain('narrower dates');
});
