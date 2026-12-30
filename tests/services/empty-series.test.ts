/**
 * @fileoverview The reason an empty series query reports (#73): every branch of the describer over
 * catalog rows, and the budget its catalog read runs on. The wiring through water_get_series, and
 * the reads that fail, are covered at the fetch seam in water-get-series.upstream.test.ts.
 * @module tests/services/empty-series.test
 */
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmptySeriesQuery } from '@/services/waterdata/empty-series.js';
import type { SiteCatalogSeries, SiteDataCatalog } from '@/services/waterdata/site-data-catalog.js';
import type { SeriesType } from '@/services/waterdata/types.js';
import { createWaterDataFake, ogcRoute, stalled } from '../helpers/water-data-fake.js';

type EmptySeries = typeof import('@/services/waterdata/empty-series.js');

let describeEmptySeries: EmptySeries['describeEmptySeries'];
let explainEmptySeries: EmptySeries['explainEmptySeries'];
let startDeadline: typeof import('@/services/waterdata/request-deadline.js')['startDeadline'];

beforeEach(async () => {
  vi.resetModules();
  ({ describeEmptySeries, explainEmptySeries } = await import(
    '@/services/waterdata/empty-series.js'
  ));
  ({ startDeadline } = await import('@/services/waterdata/request-deadline.js'));
});

const QUERY: EmptySeriesQuery = {
  site: '01646500',
  parameterCd: '00060',
  startDate: '2024-01-01',
  endDate: '2024-01-31',
  seriesType: 'daily',
};
const LEAD =
  'No daily records of parameter 00060 at site 01646500 (POTOMAC RIVER) from 2024-01-01 to 2024-01-31.';

let nextId = 0;
function row(
  seriesType: SeriesType | null,
  dates: [begin: string | null, end: string | null],
  overrides: Partial<SiteCatalogSeries> = {},
): SiteCatalogSeries {
  return {
    timeSeriesId: String(nextId++).padStart(32, '0'),
    parameterCd: '00060',
    parameterName: 'Discharge',
    unit: 'ft^3/s',
    primary: null,
    statCd: seriesType === 'daily' ? '00003' : seriesType === 'instantaneous' ? '00011' : null,
    beginDate: dates[0],
    endDate: dates[1],
    sublocation: null,
    webDescription: null,
    computation: seriesType === 'daily' ? 'Mean' : null,
    computationPeriod: seriesType === 'daily' ? 'Daily' : null,
    readingType: null,
    seriesType,
    ...overrides,
  };
}
const catalog = (
  series: SiteCatalogSeries[],
  overrides: Partial<SiteDataCatalog> = {},
): SiteDataCatalog => ({
  siteNumber: '01646500',
  siteName: 'POTOMAC RIVER',
  series,
  nextCursor: null,
  ...overrides,
});
const NONE: [null, null] = [null, null];
const utc = (day: string, time = '05:00:00') => `${day}T${time}+00:00`;
const span = (from: string, to: string): [string, string] => [utc(from), utc(to)];

describe('a series of the asked kind', () => {
  it('states a gap inside the listed range as records missing, never as dates outside it', () => {
    expect(
      describeEmptySeries(QUERY, catalog([row('daily', span('2000-10-01', '2026-12-21'))])),
    ).toEqual({
      message: `${LEAD} The catalog lists this series, but it holds no records in these dates: seriesType="daily" with statCd="00003" (Mean, 2000-10-01 to 2026-12-21).`,
      hint: 'Request a wider range of dates: a listed range can have gaps.',
    });
  });

  it.each([
    ['both bounds', NONE],
    ['its begin', [null, utc('2020-01-01')]],
    ['its end', [utc('2030-01-01'), null]],
  ] as [string, [string | null, string | null]][])(
    'calls the range unknown when the catalog leaves out %s',
    (_, dates) => {
      expect(describeEmptySeries(QUERY, catalog([row('daily', dates)]))).toEqual({
        message: `${LEAD} The catalog lists this series, but it holds no records in these dates: seriesType="daily" with statCd="00003" (Mean, dates not recorded in the catalog).`,
        hint: 'The catalog records no dates for this series, so it may hold no records at all. List the site’s other series with water_get_site_data_catalog (omit parameterCd).',
      });
    },
  );

  it('does not call the dates outside when only some of the series have bounds', () => {
    const reason = describeEmptySeries(
      QUERY,
      catalog([row('daily', span('1990-01-01', '1995-01-01')), row('daily', NONE)]),
    );
    expect(reason?.message).toContain(
      'holds no records in these dates: seriesType="daily" with statCd="00003" (Mean, 2 series, 1990-01-01 to 1995-01-01, 1 with dates not recorded in the catalog).',
    );
    // The one range the catalog does list ends before the request, so widening it is no use.
    expect(reason?.hint).toBe('Request dates inside a listed range.');
  });

  /**
   * A bound within the reach of some site's UTC offset (UTC+14 to UTC-12) of the requested days is
   * never called outside. The request runs 2024-01-01 to 2024-01-31.
   */
  it.each([
    [
      'ended 14 hours before the first day',
      ['2000-01-01T00:00:00Z', '2023-12-31T10:00:00Z'],
      false,
    ],
    ['ended earlier than that', ['2000-01-01T00:00:00Z', '2023-12-31T09:59:59Z'], true],
    ['began 12 hours after the last day', ['2024-02-01T11:59:59Z', '2026-01-01T00:00:00Z'], false],
    ['began later than that', ['2024-02-01T12:00:00Z', '2026-01-01T00:00:00Z'], true],
  ] as [string, [string, string], boolean][])('a series that %s', (_, dates, outside) => {
    const message = describeEmptySeries(QUERY, catalog([row('daily', dates)]))?.message ?? '';
    expect(
      message.includes('The dates fall outside every listed series that matches the request'),
    ).toBe(outside);
    expect(message.includes('holds no records in these dates')).toBe(!outside);
  });

  it('names the other series whose listed dates overlap, and what to leave out for them', () => {
    const [stopped, sibling] = [
      row('daily', span('1990-01-01', '1995-01-01')),
      row('daily', span('2020-01-01', '2026-01-01')),
    ];
    const reason = describeEmptySeries(
      { ...QUERY, statCd: '00003', methodId: stopped.timeSeriesId },
      catalog([
        stopped,
        sibling,
        row('instantaneous', span('2010-01-01', '2026-12-23')),
        row('peak', span('1931-04-03', '1999-01-01')),
      ]),
    );
    expect(reason).toEqual({
      message: `No daily records of parameter 00060, statistic 00003, with methodId ${stopped.timeSeriesId} at site 01646500 (POTOMAC RIVER) from 2024-01-01 to 2024-01-31. The dates fall outside every listed series that matches the request: seriesType="daily" with statCd="00003" (Mean, 1990-01-01 to 1995-01-01).`,
      hint: 'Request dates inside a listed range. For these dates, try seriesType="daily" with statCd="00003" or seriesType="instantaneous": the listed dates overlap the request, though a series can have gaps. Omit statCd for any type but daily. Omit methodId.',
    });
  });

  it('denies only the named method, never the parameter, when a sibling holds the dates', () => {
    const [retired, live] = [
      row('instantaneous', span('2012-08-31', '2014-06-10')),
      row('instantaneous', span('2014-06-11', '2026-12-23')),
    ];
    const reason = describeEmptySeries(
      { ...QUERY, seriesType: 'instantaneous', methodId: retired.timeSeriesId },
      catalog([retired, live]),
    );
    expect(reason?.message).toBe(
      `No instantaneous records of parameter 00060 with methodId ${retired.timeSeriesId} at site 01646500 (POTOMAC RIVER) from 2024-01-01 to 2024-01-31. The dates fall outside every listed series that matches the request: seriesType="instantaneous" (2012-08-31 to 2014-06-10).`,
    );
    expect(reason?.hint).toContain('try seriesType="instantaneous":');
  });

  it('compares no statistic for an instantaneous series, whose catalog rows state another code', () => {
    const reason = describeEmptySeries(
      { ...QUERY, seriesType: 'instantaneous', statCd: '00000' },
      catalog([row('instantaneous', span('2007-10-01', '2026-12-23'))]),
    );
    expect(reason?.message).toBe(
      'No instantaneous records of parameter 00060 at site 01646500 (POTOMAC RIVER) from 2024-01-01 to 2024-01-31. The catalog lists this series, but it holds no records in these dates: seriesType="instantaneous" (2007-10-01 to 2026-12-23).',
    );
  });

  it.each(['field', 'peak'] as const)('reads the same for a %s series', (seriesType) => {
    const reason = describeEmptySeries(
      { ...QUERY, seriesType },
      catalog([row(seriesType, span('1990-01-01', '1999-01-01'))]),
    );
    expect(reason?.message).toBe(
      `No ${seriesType} records of parameter 00060 at site 01646500 (POTOMAC RIVER) from 2024-01-01 to 2024-01-31. The dates fall outside every listed series that matches the request: seriesType="${seriesType}" (1990-01-01 to 1999-01-01).`,
    );
  });
});

describe('no series of the asked kind', () => {
  it('merges overlapping ranges and keeps separate ones apart', () => {
    const reason = describeEmptySeries(
      { ...QUERY, seriesType: 'peak' },
      catalog([
        row('daily', span('1990-01-01', '1995-01-01')),
        row('daily', span('1950-01-01', '1960-01-01')),
        row('daily', span('1955-01-01', '1956-01-01')),
        row('daily', span('1994-01-01', '1999-01-01')),
      ]),
    );
    expect(reason?.message).toContain(
      'The catalog lists no peak series of this parameter at the site, only: seriesType="daily" with statCd="00003" (Mean, 4 series, 1950-01-01 to 1960-01-01, 1990-01-01 to 1999-01-01).',
    );
    expect(reason?.hint).toBe(
      'None of the listed dates overlaps the request. Request one of the listed series, with dates inside its range.',
    );
  });

  it('offers a series without recorded dates last, as one that may hold nothing', () => {
    const reason = describeEmptySeries(
      { ...QUERY, statCd: '00003' },
      catalog([row('peak', span('1990-01-01', '1999-01-01')), row('field', NONE)]),
    );
    expect(reason?.hint).toBe(
      'For these dates, try seriesType="field", though the catalog records no dates for it, so it may hold no records. Omit statCd.',
    );
  });

  it('names a computation the tool does not read without suggesting it', () => {
    const waterYearMean = row(null, NONE, {
      computationPeriod: 'Water Year',
      computation: 'Mean',
      statCd: '00003',
    });
    const reason = describeEmptySeries(
      QUERY,
      catalog([waterYearMean, row('peak', span('2020-01-01', '2025-01-01'))]),
    );
    expect(reason?.message).toContain(
      'only: seriesType="peak" (2020-01-01 to 2025-01-01); a computation water_get_series does not read (Water Year Mean, dates not recorded in the catalog).',
    );
    expect(reason?.hint).toContain('try seriesType="peak":');
    expect(reason?.hint).not.toContain('Water Year');

    expect(describeEmptySeries(QUERY, catalog([waterYearMean]))).toEqual({
      message: `${LEAD} The catalog lists only a computation water_get_series does not read (Water Year Mean, dates not recorded in the catalog).`,
      hint: 'No seriesType returns this parameter at the site. List the site’s other parameters with water_get_site_data_catalog (omit parameterCd).',
    });
  });

  it('says there is no series at all, leaving out a site name the catalog has none of', () => {
    expect(describeEmptySeries(QUERY, catalog([], { siteName: null }))?.message).toBe(
      'No daily records of parameter 00060 at site 01646500 from 2024-01-01 to 2024-01-31. The catalog lists no series of this parameter at the site.',
    );
    expect(describeEmptySeries(QUERY, catalog([]))?.hint).toBe(
      'List what the site publishes with water_get_site_data_catalog (omit parameterCd), or find sites that report this parameter with water_find_sites: parameterCd="00060" and one of bbox, stateCd, countyCd, or huc.',
    );
  });

  describe('a methodId that names a series of another kind', () => {
    it('says which series type reads it', () => {
      const field = row('field', span('1990-01-01', '2026-01-01'));
      expect(
        describeEmptySeries(
          { ...QUERY, statCd: '00003', methodId: field.timeSeriesId },
          catalog([row('peak', span('1990-01-01', '2026-01-01')), field]),
        ),
      ).toEqual({
        message: `No daily records of parameter 00060, statistic 00003, with methodId ${field.timeSeriesId} at site 01646500 (POTOMAC RIVER) from 2024-01-01 to 2024-01-31. methodId ${field.timeSeriesId} names a series of another kind: seriesType="field" (1990-01-01 to 2026-01-01).`,
        hint: 'Pass seriesType="field" with this methodId. Omit statCd.',
      });
    });

    it('says which daily statistic it is, and that the dates miss it', () => {
      const maximum = row('daily', span('1990-01-01', '1999-01-01'), {
        statCd: '00001',
        computation: 'Maximum',
      });
      const reason = describeEmptySeries(
        { ...QUERY, statCd: '00003', methodId: maximum.timeSeriesId },
        catalog([maximum]),
      );
      expect(reason?.message).toContain(
        `methodId ${maximum.timeSeriesId} names a series of another kind: seriesType="daily" with statCd="00001" (Maximum, 1990-01-01 to 1999-01-01).`,
      );
      expect(reason?.hint).toBe(
        'Pass seriesType="daily" with statCd="00001" with this methodId, and dates inside its range.',
      );
    });

    it('lists what exists when the methodId names nothing', () => {
      const reason = describeEmptySeries(
        { ...QUERY, methodId: '68481' },
        catalog([row('instantaneous', span('2010-01-01', '2026-01-01'))]),
      );
      expect(reason?.hint).toBe(
        'For these dates, try seriesType="instantaneous": the listed dates overlap the request, though a series can have gaps. Omit methodId.',
      );
    });
  });
});

describe('a catalog behind the latest readings', () => {
  const recent = { ...QUERY, startDate: '2026-12-29', endDate: '2026-12-29' };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-30T06:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('keeps the overlapping series and the lagging alternative distinct, dropping incompatible selectors', () => {
    const stopped = row('daily', span('2010-01-01', '2026-12-20'));
    const reason = describeEmptySeries(
      { ...recent, statCd: '00003', methodId: stopped.timeSeriesId },
      catalog([
        stopped,
        row('field', span('2010-01-01', '2026-12-29')),
        row('instantaneous', span('1991-10-05', '2026-12-23')),
      ]),
    );
    expect(reason?.hint).toContain('try seriesType="field"');
    expect(reason?.hint).toContain('seriesType="instantaneous"');
    expect(reason?.hint).toContain('can lag');
    expect(reason?.hint).toContain('Omit statCd.');
    expect(reason?.hint).toContain('Omit methodId.');
  });

  it('keeps a method that already identifies the instantaneous series', () => {
    const sensor = row('instantaneous', span('2007-10-01', '2026-12-23'));
    const reason = describeEmptySeries(
      { ...recent, statCd: '00003', methodId: sensor.timeSeriesId },
      catalog([sensor], { nextCursor: 'more' }),
    );
    expect(reason?.message).toContain('The site’s catalog could only be read in part');
    expect(reason?.hint).toContain('seriesType="instantaneous" with this methodId');
    expect(reason?.hint).toContain('can lag');
    expect(reason?.hint).not.toContain('dates inside');
    expect(reason?.hint).toContain('Omit statCd.');
  });

  it.each([
    ['2026-12-16T06:00:00Z', '2026-12-29', true],
    ['2026-12-16T05:59:59Z', '2026-12-29', false],
    ['2005-01-01T00:00:00Z', '2026-12-29', false],
    ['2026-12-23T05:00:00Z', '2027-01-01', false],
    ['2026-12-23T05:00:00Z', '1990-01-01', false],
  ] as const)('end %s, request %s, lag advice %s', (end, day, suggest) => {
    const sensor = row('instantaneous', [utc('1991-10-05'), end]);
    const query = { ...QUERY, startDate: day, endDate: day };
    const reason = describeEmptySeries(query, catalog([sensor]));
    expect(reason?.hint.includes('can lag')).toBe(suggest);
    expect(
      describeEmptySeries({ ...query, seriesType: 'instantaneous' }, catalog([sensor]))?.hint,
    ).not.toContain('can lag');
  });
});

describe('a catalog read only in part', () => {
  const partial = (series: SiteCatalogSeries[]) => catalog(series, { nextCursor: 'more' });

  it('settles nothing about an empty list, a field series, or unread computations alone', () => {
    expect(describeEmptySeries(QUERY, partial([]))).toBeUndefined();
    expect(
      describeEmptySeries(
        { ...QUERY, seriesType: 'field' },
        partial([row('daily', span('2000-01-01', '2026-01-01'))]),
      ),
    ).toBeUndefined();
    expect(describeEmptySeries(QUERY, partial([row(null, NONE)]))).toBeUndefined();
  });

  it('still states the range of a series it does list, and that others may exist', () => {
    expect(
      describeEmptySeries(QUERY, partial([row('daily', span('1990-01-01', '1999-01-01'))]))
        ?.message,
    ).toBe(
      `${LEAD} The dates fall outside every listed series that matches the request: seriesType="daily" with statCd="00003" (Mean, 1990-01-01 to 1999-01-01). The site’s catalog could only be read in part, so other series may exist.`,
    );
  });
});

describe('the catalog read’s budget', () => {
  const water = createWaterDataFake();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    water.install();
  });
  afterEach(() => {
    vi.useRealTimers();
    water.restore();
  });

  it.each([
    ['ten seconds', 45_000, 10_000],
    ['what the call has left', 2_000, 2_000],
  ])('is %s at most', async (_, leftMs, expectedMs) => {
    water.route(ogcRoute('monitoring-locations', stalled));
    const ctx = createMockContext();
    let settled = false;
    const pending = explainEmptySeries(QUERY, {
      ctx,
      deadline: startDeadline(leftMs),
      operation: 'water_get_series',
      signal: ctx.signal,
    }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(expectedMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await expect(pending).resolves.toBeUndefined();
  });
});
