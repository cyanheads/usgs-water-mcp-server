/**
 * @fileoverview Flood products at the fetch seam, independent of Water Data availability.
 * Trimmed NWPS and GageStats examples retain source field names, sentinel values and units.
 * @module tests/tools/flood-context.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createMockContext,
  type FetchMockRoute,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { allText } from '../helpers/content-block.js';
import { createWaterDataFake, stalled, type WaterDataFake } from '../helpers/water-data-fake.js';

const site = '01646500';
const other = '12113000';
const nws = 'https://api.water.noaa.gov/nwps/v1/gauges/';
const stats = 'https://api.water.usgs.gov/streamstats/gagestatsservices/';
const foreign = '364643089212301';

function reading(siteNumber: string, parameterCd: string) {
  return {
    agencyCode: siteNumber === foreign ? 'MO005' : 'USGS',
    siteNumber,
    siteName: 'Gage',
    parameterCd,
    parameterName: 'Flow',
    unitCode: 'ft3/s',
    methodId: '01234567890123456789012345678901',
    methodDescription: null,
    statCd: '00000',
    statName: null,
    values: [{ value: '63500', dateTime: '2026-12-29T23:50:00-05:00', qualifiers: ['P'] }],
  };
}

vi.mock('@/services/waterdata/observations.js', async (load) => ({
  ...(await load<typeof import('@/services/waterdata/observations.js')>()),
  getReadings: ({ sites, parameterCds }: { sites: string[]; parameterCds: string[] }) =>
    Promise.resolve(sites.map((s) => reading(s, parameterCds[0] ?? ''))),
  getSeries: ({ site, parameterCd }: { site: string; parameterCd: string }) =>
    Promise.resolve([
      {
        ...reading(site, parameterCd),
        seriesType: 'peak',
        statCd: null,
        values: [
          {
            value: '113000',
            dateTime: '2024-09-27',
            waterYear: 2024,
            qualifiers: ['REGULATED'],
            unknownDatePart: null,
            peakSince: null,
          },
        ],
      },
    ]),
}));
vi.mock('@/services/waterdata/day-statistics.js', () => ({
  getDailyMeanSeries: (sites: string[]) =>
    Promise.resolve(new Map(sites.map((s) => [s, { status: 'fulfilled', value: { series: [] } }]))),
  getDayStatistics: (queries: unknown[]) =>
    Promise.resolve(queries.map(() => ({ status: 'fulfilled', value: { status: 'no_record' } }))),
}));

let http: WaterDataFake;
let tool: typeof import('@/mcp-server/tools/definitions/water-get-conditions.tool.js').waterGetConditions;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-30T06:35:00Z'));
  vi.stubEnv('USGS_API_KEY', 'test-only');
  ({ waterGetConditions: tool } = await import(
    '@/mcp-server/tools/definitions/water-get-conditions.tool.js'
  ));
  http = createWaterDataFake();
  http.install();
});
afterEach(() => {
  http.restore();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const { headers } of http.requests) expect(headers.has('x-api-key')).toBe(false);
});

const gauge = {
  usgsId: site,
  lid: 'BRKM2',
  status: { observed: { floodCategory: 'action', validTime: '2026-12-30T04:50:00Z' } },
  flood: {
    stageUnits: 'ft',
    flowUnits: 'cfs',
    categories: { action: { stage: 5, flow: 22000 }, minor: { stage: 10, flow: -9999 } },
  },
};
const forecast = {
  primaryName: 'Stage',
  primaryUnits: 'ft',
  issuedTime: '2026-12-30T00:47:00Z',
  data: [
    { validTime: '2026-12-30T06:00:00Z', primary: 7.8 },
    { validTime: '2026-12-30T18:00:00Z', primary: 7.7 },
    { validTime: '2026-12-30T12:00:00Z', primary: 7.7 },
    { validTime: '2026-12-31T00:00:00Z', primary: -9999 },
  ],
};
const flow = {
  id: 2382599,
  stationID: 32411,
  statisticGroupTypeID: 2,
  citationID: 249,
  unitTypeID: 44,
  regressionType: { code: 'PK66_7AEP' },
  isPreferred: false,
  yearsofRecord: 91,
  comments: 'Statistic Date Range: 1931 - 2021. null',
  value: 92600,
  predictionInterval: { lowerConfidenceInterval: 84200, upperConfidenceInterval: 102000 },
};
const page = (rows: unknown[], total = rows.length) =>
  Response.json(rows, {
    headers: { 'x-usgswim-messages': JSON.stringify({ info: [`Total Count: ${total}`] }) },
  });
function products(respond: FetchMockRoute['respond'], code = site) {
  http.route(
    {
      match: stats + 'stations?statisticGroups=2&agencies=1&pageCount=20000',
      respond: page([{ id: 32411, code, agencyID: 1 }]),
    },
    {
      match: stats + 'citations',
      respond: Response.json([
        { id: 249, title: 'A *study*', citationURL: 'https://doi.org/10.5066/P9RBZ8OJ' },
        { id: 230 },
      ]),
    },
    {
      match: (req) => {
        const url = new URL(req.url);
        return (
          url.origin + url.pathname === stats + 'statistics' &&
          url.searchParams.get('statisticGroups') === '2' &&
          url.searchParams.has('pageCount')
        );
      },
      respond,
    },
  );
}
async function conditions(sites = [site], parameterCd = '00060') {
  const r = await runToolContract(tool, { sites, parameterCd });
  expect(r.isError).toBeFalsy();
  return { ...tool.output.parse(r.structuredContent), text: allText(r.content) };
}

it('keeps NWS status, both units, the highest unexpired forecast and a nonpreferred study independent of rank', async () => {
  http.route(
    { match: nws + site, respond: Response.json(gauge) },
    { match: nws + 'BRKM2/stageflow/forecast', respond: Response.json(forecast) },
  );
  products(page([flow]));
  const { conditions: rows, text } = await conditions([site, foreign, site]);
  expect(rows[0]).toMatchObject({
    historicalContextStatus: 'no_record',
    nwsFloodStatus: 'available',
    nwsFlood: {
      gaugeId: 'BRKM2',
      category: 'action',
      observedAt: '2026-12-30T04:50:00Z',
      thresholds: {
        stage: { unit: 'ft', action: 5, minor: 10 },
        flow: { unit: 'cfs', action: 22000, minor: null },
      },
      forecast: { highest: 7.7, at: '2026-12-30T12:00:00Z', issuedAt: '2026-12-30T00:47:00Z' },
    },
    floodFrequencyStatus: 'available',
    floodFrequency: [
      {
        title: 'A *study*',
        estimates: [
          {
            method: 'at-site',
            annualChancePercent: 66.7,
            value: 92600,
            preferred: false,
            yearsOfRecord: 91,
            remarks: flow.comments,
            lowerConfidenceLimit: 84200,
            upperConfidenceLimit: 102000,
          },
        ],
      },
    ],
  });
  expect(rows[1]).not.toHaveProperty('nwsFlood');
  expect(rows[1]).not.toHaveProperty('floodFrequency');
  for (const value of [
    'BRKM2',
    'category action',
    'action 22000',
    'minor 10',
    '7.7 ft',
    '2026-12-30T12:00:00Z',
    '[A \\*study\\*](<https://doi.org/10.5066/P9RBZ8OJ>)',
    '66.7%',
    '92600 ft3/s',
    '84200',
    '102000',
    'preferred false',
    'years 91',
    flow.comments,
  ])
    expect(text).toContain(value);
  expect(
    http.requests
      .find((r) => r.url.pathname.endsWith('/statistics'))
      ?.url.searchParams.get('stationIDorCode'),
  ).toBe(site);
});

it('keeps a discharge forecast in kcfs beside cfs thresholds on a stage request', async () => {
  http.route(
    {
      match: nws + other,
      respond: Response.json({
        usgsId: other,
        lid: 'AUBW1',
        flood: { flowUnits: 'cfs', categories: { minor: { stage: -9999, flow: 9000 } } },
      }),
    },
    {
      match: nws + 'AUBW1/stageflow/forecast',
      respond: Response.json({
        primaryName: 'River Discharge',
        primaryUnits: 'kcfs',
        data: [{ validTime: '2027-01-08T00:00:00Z', primary: 1.79351 }],
      }),
    },
  );
  const { conditions: rows, text } = await conditions([other], '00065');
  expect(rows[0]?.nwsFlood).toMatchObject({
    category: null,
    thresholds: { flow: { minor: 9000 }, stage: { minor: null } },
    forecast: { highest: 1.79351, unit: 'kcfs' },
  });
  expect(text).toContain('River Discharge 1.79351 kcfs');
  expect(text).toContain('minor 9000');
  expect(rows[0]).not.toHaveProperty('floodFrequency');
});

it('distinguishes no gauge, identity mismatch, failed forecast and incomplete statistics', async () => {
  http.route(
    { match: nws + other, respond: new Response(null, { status: 404 }) },
    { match: nws + site, respond: Response.json(gauge) },
    { match: nws + '03451500', respond: Response.json(gauge) },
    { match: nws + 'BRKM2/stageflow/forecast', respond: new Response('not JSON') },
  );
  products(page([flow, flow]));
  const { conditions: rows, text } = await conditions([site, other, '03451500']);
  expect(rows.map((r) => r.nwsFloodStatus)).toEqual(['available', 'no_record', 'unavailable']);
  expect(rows[0]?.nwsFlood).toMatchObject({
    category: 'action',
    forecastStatus: 'unavailable',
    forecast: null,
  });
  expect(rows[0]).toMatchObject({
    currentValue: '63500',
    floodFrequencyStatus: 'unavailable',
    floodFrequency: null,
  });
  for (const s of [
    '**NWS flood status:** no_record',
    '**NWS forecast:** unavailable',
    '**GageStats flood frequency:** unavailable',
  ])
    expect(text).toContain(s);
});

it('preserves distinct studies and methods on one peak series, including variance-only records', async () => {
  const { waterGetSeries } = await import(
    '@/mcp-server/tools/definitions/water-get-series.tool.js'
  );
  products(
    page([
      flow,
      {
        ...flow,
        id: 2,
        citationID: 230,
        isPreferred: true,
        value: 73000,
        regressionType: { code: 'WPK0_2AEP' },
        predictionInterval: { variance: 0.001 },
      },
      { ...flow, id: 3, citationID: 230, value: 108000, regressionType: { code: 'RPK0_2AEP' } },
    ]),
  );
  const result = await runToolContract(waterGetSeries, {
    site,
    parameterCd: '00060',
    startDate: '2024-09-01',
    endDate: '2024-09-30',
    seriesType: 'peak',
  });
  const output = waterGetSeries.output.parse(result.structuredContent);
  expect(output.floodFrequency).toMatchObject([
    { citationId: 249 },
    {
      citationId: 230,
      title: null,
      estimates: [
        {
          method: 'weighted',
          value: 73000,
          annualChancePercent: 0.2,
          lowerConfidenceLimit: null,
          upperConfidenceLimit: null,
        },
        { method: 'regression', value: 108000 },
      ],
    },
  ]);
  expect(output.values[0]?.qualifiers).toEqual(['REGULATED']);
  for (const s of ['REGULATED', 'weighted', '0.2%', '73000', '108000', 'regression'])
    expect(allText(result.content)).toContain(s);
});

it('lets both reference tables outlive the short budget of their first caller', async () => {
  const { floodFrequency } = await import('@/services/flood/flood-frequency.js');
  const { startRequest } = await import('@/services/waterdata/water-data-client.js');
  const { startDeadline } = await import('@/services/waterdata/request-deadline.js');
  const ready = Promise.withResolvers<void>();
  http.route({
    match: (req) => {
      const url = new URL(req.url);
      return (
        url.origin === 'https://api.water.usgs.gov' &&
        (url.pathname.endsWith('/stations') || url.pathname.endsWith('/citations'))
      );
    },
    respond: async (req) => {
      await ready.promise;
      req.signal.throwIfAborted();
      return new URL(req.url).pathname.endsWith('/stations')
        ? page([{ id: 32411, code: site, agencyID: 1 }])
        : Response.json([{ id: 249, title: 'Potomac study' }]);
    },
  });
  products(page([flow]));
  const starter = floodFrequency(
    [site],
    startRequest(createMockContext(), 'water_get_conditions', startDeadline(1)),
  );
  const waiter = floodFrequency([site], startRequest(createMockContext(), 'water_get_series'));
  await vi.advanceTimersByTimeAsync(2);
  expect((await starter).get(site)?.floodFrequencyStatus).toBe('unavailable');
  ready.resolve();
  expect((await waiter).get(site)).toMatchObject({
    floodFrequencyStatus: 'available',
    floodFrequency: [{ title: 'Potomac study', estimates: [{ value: 92600 }] }],
  });
  expect(http.requests.map((r) => r.url.pathname.split('/').at(-1)).sort()).toEqual([
    'citations',
    'stations',
    'statistics',
    'statistics',
  ]);
});

it('never joins a station by numeric coincidence', async () => {
  products(page([flow]), '00004805');
  http.route({ match: nws + site, respond: new Response(null, { status: 404 }) });
  expect((await conditions()).conditions[0]?.floodFrequencyStatus).toBe('unavailable');
});

it('keeps both preferred estimates, skips unrelated statistics and caches only reference data', async () => {
  const atSite = { ...flow, regressionType: { code: 'PK1AEP' }, isPreferred: true };
  products(
    page([
      atSite,
      { ...atSite, id: 2, citationID: 230, value: 548 },
      { ...flow, id: 3, regressionType: { code: 'YRSPK' } },
    ]),
  );
  http.route(
    { match: nws + site, respond: Response.json(gauge) },
    {
      match: nws + 'BRKM2/stageflow/forecast',
      respond: Response.json({ ...forecast, data: [forecast.data[0]] }),
    },
  );
  for (let i = 0; i < 2; i++) {
    const {
      conditions: [row],
      text,
    } = await conditions(['USGS-01646500', '1646500']);
    expect(row?.floodFrequency).toMatchObject([
      { citationId: 249, estimates: [{ preferred: true, value: 92600 }] },
      { citationId: 230, estimates: [{ preferred: true, value: 548 }] },
    ]);
    expect(row?.nwsFlood).toMatchObject({ forecastStatus: 'no_record', forecast: null });
    expect(text).toContain('**NWS forecast:** no_record');
    expect(text).not.toContain('YRSPK');
  }
  expect(http.requests.filter((r) => r.url.pathname.endsWith('/stations'))).toHaveLength(1);
  expect(http.requests.filter((r) => r.url.pathname.endsWith('/citations'))).toHaveLength(1);
  expect(http.requests.filter((r) => r.url.pathname.endsWith('/statistics'))).toHaveLength(2);
});

it('re-requests the full reported count and discloses incomplete data if still short', async () => {
  products(page([flow], 8001));
  http.route({ match: nws + site, respond: new Response(null, { status: 404 }) });
  const answer = await conditions();
  expect(answer.conditions[0]).toMatchObject({
    floodFrequencyStatus: 'unavailable',
    floodFrequency: null,
  });
  expect(
    http.requests
      .filter((r) => r.url.pathname.endsWith('/statistics'))
      .map((r) => r.url.searchParams.get('pageCount')),
  ).toEqual(['8000', '8001']);
});

it('retains the discharge peak when GageStats is unavailable', async () => {
  const { waterGetSeries } = await import(
    '@/mcp-server/tools/definitions/water-get-series.tool.js'
  );
  products(new Response('bad request', { status: 400 }));
  const result = await runToolContract(waterGetSeries, {
    site,
    parameterCd: '00060',
    startDate: '2024-09-01',
    endDate: '2024-09-30',
    seriesType: 'peak',
  });
  expect(result.structuredContent).toMatchObject({
    values: [{ value: '113000', qualifiers: ['REGULATED'] }],
    floodFrequency: null,
    floodFrequencyStatus: 'unavailable',
  });
  for (const value of ['113000', 'REGULATED', '**GageStats flood frequency:** unavailable'])
    expect(allText(result.content)).toContain(value);
});

it('supports a full 100-gage batch of successful forecasts', async () => {
  const sites = Array.from({ length: 100 }, (_, i) => String(10000000 + i));
  http.route({
    match: (req) => new URL(req.url).origin === 'https://api.water.noaa.gov',
    respond: (req) => {
      const id = new URL(req.url).pathname.split('/')[4];
      return req.url.endsWith('/forecast')
        ? Response.json(forecast)
        : Response.json({ ...gauge, usgsId: id, lid: `A${id}` });
    },
  });
  const result = await conditions(sites, '00065');
  expect(result.conditions.map((row) => row.nwsFlood?.gaugeId)).toEqual(sites.map((s) => `A${s}`));
  expect(result.conditions.every((row) => row.nwsFlood?.forecast?.highest === 7.7)).toBe(true);
  expect(result.text).toContain('A10000099');
  expect(http.requests).toHaveLength(200);
});

it('stops on throttle and leaves the 100-site order, deferral and empty frequency lookup intact', async () => {
  const sites = Array.from({ length: 101 }, (_, i) => String(10000000 + i));
  http.route({
    match: (req) => new URL(req.url).origin === 'https://api.water.noaa.gov',
    respond: new Response(null, { status: 429, headers: { 'retry-after': '300' } }),
  });
  products(page([]));
  const answer = await conditions(sites);
  expect(answer.conditions.map((r) => r.siteNumber)).toEqual(sites.slice(0, 100));
  expect(answer.deferredSites).toEqual(['10000100']);
  expect(
    answer.conditions.every(
      (r) => r.nwsFloodStatus === 'unavailable' && r.floodFrequencyStatus === 'no_record',
    ),
  ).toBe(true);
  expect(http.requests.filter((r) => r.url.hostname === 'api.water.noaa.gov')).toHaveLength(5);
  expect(
    http.requests
      .find((r) => r.url.pathname.endsWith('/statistics'))
      ?.url.searchParams.get('stationIDorCode'),
  ).toBe(sites.slice(0, 100).join(','));
});

it('skips unrelated parameters', async () => {
  expect((await conditions([site], '00010')).conditions[0]).not.toHaveProperty('nwsFlood');
  expect(http.requests).toHaveLength(0);
});

it('bounds a stalled forecast by the shared deadline', async () => {
  http.route(
    { match: nws + site, respond: Response.json(gauge) },
    { match: nws + 'BRKM2/stageflow/forecast', respond: stalled },
  );
  const answer = conditions([site], '00065');
  await vi.advanceTimersByTimeAsync(45000);
  expect((await answer).conditions[0]?.nwsFlood).toMatchObject({
    category: 'action',
    forecastStatus: 'unavailable',
  });
});
it('propagates cancellation during forecast retrieval', async () => {
  http.route(
    { match: nws + site, respond: Response.json(gauge) },
    { match: nws + 'BRKM2/stageflow/forecast', respond: stalled },
  );
  const controller = new AbortController();
  const answer = runToolContract(
    tool,
    { sites: [site], parameterCd: '00065' },
    { context: { signal: controller.signal } },
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(http.requests).toHaveLength(2);
  controller.abort();
  expect((await answer).structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
});
