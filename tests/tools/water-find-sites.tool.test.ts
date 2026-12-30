/**
 * @fileoverview Tests for the water_find_sites tool's own logic — the major-filter rule, paging,
 * canvas staging, notices, and rendering — with the site-discovery service mocked; the staged
 * table's column types are read back from a real DuckDB canvas. The service's
 * translation onto the OGC collections, and the tool's error wiring through it, run at the fetch
 * seam in tests/services/site-discovery.test.ts.
 * @module tests/tools/water-find-sites.tool.test
 */

import {
  CANVAS_IDENTIFIER_REGEX,
  CanvasRegistry,
  DataCanvas,
  DuckdbProvider,
} from '@cyanheads/mcp-ts-core/canvas';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waterFindSites } from '@/mcp-server/tools/definitions/water-find-sites.tool.js';
import type { DiscoveredSite } from '@/services/waterdata/site-discovery.js';
import { allText, textContent } from '../helpers/content-block.js';
import { captureError, contractError, declaredRecovery } from '../helpers/error-contract.js';
import { createWaterDataFake, type WaterDataFake } from '../helpers/water-data-fake.js';

const recovery = (reason: string) => declaredRecovery(waterFindSites.errors, reason);

// Stub the network calls; the tool's classifier (water-data-errors) stays real — it is pure, and
// it is the mapping the error tests below exercise.
vi.mock('@/services/waterdata/site-discovery.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/waterdata/site-discovery.js')>()),
  findSites: vi.fn(),
}));

// Canvas mock — undefined (disabled) by default; overridden per test to exercise the staging path.
let mockCanvasInstance: unknown;
vi.mock('@/services/canvas/canvas-accessor.js', () => ({
  getCanvas: () => mockCanvasInstance,
}));

import { findSites } from '@/services/waterdata/site-discovery.js';

const mockFindSites = vi.mocked(findSites);

// A request that leaks past the findSites mock fails the test instead of reaching the network.
let water: WaterDataFake;

beforeEach(() => {
  water = createWaterDataFake();
  water.install();
});

afterEach(() => {
  water.restore();
});

const MOCK_SITES: DiscoveredSite[] = [
  {
    siteNumber: '01646500',
    siteName: 'POTOMAC RIVER AT LITTLE FALLS PUMP STA NEAR WASHINGTON, DC',
    siteType: 'ST',
    latitude: 38.9495,
    longitude: -77.1273,
    stateCd: '24',
    countyCd: '031',
    // 12 digits, as USGS records this site. Paired with the 8-digit hucCd in makeSites() below,
    // the fixtures carry both HUC levels site records come back at.
    hucCd: '020700081005',
    drainageArea: 11560,
    altitude: 35.12,
    contributingArea: 11550,
    lastObservedAt: '2026-11-11T07:50:00.000Z',
  },
];

/**
 * Build N minimal mock sites (basic mode — no expanded fields). Pass includeHuc=false to model
 * sites USGS assigned no HUC to (hucCd omitted, as the service does for a null HUC).
 */
function makeSites(count: number, includeHuc = true): DiscoveredSite[] {
  return Array.from({ length: count }, (_, i) => ({
    siteNumber: String(10000000 + i).padStart(8, '0'),
    siteName: `MOCK SITE ${i}`,
    siteType: 'GW',
    latitude: 38.0 + i * 0.01,
    longitude: -98.0,
    ...(includeHuc ? { hucCd: '10270206' } : {}),
    lastObservedAt: i % 2 === 0 ? '2026-10-01T00:00:00.000Z' : null,
  }));
}

/**
 * Install a canvas mock whose registerTable echoes back the name the handler derived, so
 * `result.table_name` reflects the derivation under test rather than a literal fixed by the mock.
 */
function stageCanvas(canvasId = 'cnvsites01') {
  const registerTable = vi.fn((name: string, rows: Record<string, unknown>[]) =>
    Promise.resolve({ tableName: name, rowCount: rows.length, columns: [] }),
  );
  const acquire = vi.fn().mockResolvedValue({ canvasId, registerTable });
  mockCanvasInstance = { acquire };
  return { acquire, registerTable };
}

/** The derived table name the handler passed to registerTable on its first (only) staging call. */
function stagedTableName(registerTable: ReturnType<typeof stageCanvas>['registerTable']): string {
  return registerTable.mock.calls[0]![0];
}

describe('waterFindSites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanvasInstance = undefined;
  });

  it('returns matching sites with truncated=false when under cap', async () => {
    mockFindSites.mockResolvedValue(MOCK_SITES);
    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ bbox: '-77.5,38.5,-76.5,39.5' });
    const result = await waterFindSites.handler(input, ctx);
    expect(result.total).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.upstreamTotal).toBe(1);
    expect(result.sites[0]?.siteNumber).toBe('01646500');
  });

  it('caps at 500 and returns truncated=true + upstreamTotal when over cap', async () => {
    mockFindSites.mockResolvedValue(makeSites(800));
    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ stateCd: 'KS', siteType: 'GW', limit: 500 });
    const result = await waterFindSites.handler(input, ctx);
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(500);
    expect(result.upstreamTotal).toBe(800);
    expect(result.sites).toHaveLength(500);
  });

  it('stages the full match set to canvas and returns canvas_id/table_name when truncated + canvas enabled', async () => {
    mockFindSites.mockResolvedValue(makeSites(800));
    const { registerTable } = stageCanvas();

    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ stateCd: 'KS', siteType: 'GW', limit: 500 });
    const result = await waterFindSites.handler(input, ctx);

    // Inline stays count-capped; the canvas carries the full, uncapped set.
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(500);
    expect(result.upstreamTotal).toBe(800);
    expect(result.sites).toHaveLength(500);
    expect(result.canvas_id).toBe('cnvsites01');
    expect(result.table_name).toBe(stagedTableName(registerTable));

    // registerTable received the FULL 800-site set (not the capped 500), as snake_case canvas rows.
    // The table name is derived from the filters, preserving their case (KS/GW).
    expect(registerTable).toHaveBeenCalledTimes(1);
    const [tableArg, rowsArg] = registerTable.mock.calls[0]!;
    expect(tableArg).toMatch(/^water_sites_KS_GW_[0-9a-f]{8}$/);
    expect(rowsArg).toHaveLength(800);
    expect(rowsArg[0]).toMatchObject({
      site_number: expect.any(String),
      site_name: expect.any(String),
      site_type: 'GW',
      huc_cd: expect.any(String),
    });
  });

  it('stages last_observed_at for every site, null where the site has no matching series (#52)', async () => {
    mockFindSites.mockResolvedValue(makeSites(600));
    const { registerTable } = stageCanvas();
    const ctx = createMockContext({ errors: waterFindSites.errors });
    await waterFindSites.handler(waterFindSites.input.parse({ stateCd: 'KS' }), ctx);

    const [, rowsArg] = registerTable.mock.calls[0]!;
    expect(rowsArg).toHaveLength(600);
    expect(rowsArg[0]).toHaveProperty('last_observed_at', '2026-10-01T00:00:00.000Z');
    expect(rowsArg[1]).toHaveProperty('last_observed_at', null);
  });

  it('stages huc_cd as null for sites USGS assigned no HUC (regression: #22)', async () => {
    // Every staged site lacks hucCd. The canvas row must carry huc_cd: null, not undefined, so the
    // staged column holds SQL NULL for it.
    mockFindSites.mockResolvedValue(makeSites(600, false));
    const { registerTable } = stageCanvas('canvasnohu');

    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ stateCd: 'KS', siteType: 'GW' });
    await waterFindSites.handler(input, ctx);

    const [, rowsArg] = registerTable.mock.calls[0]!;
    expect(rowsArg[0]!.huc_cd).toBeNull();
  });

  it('does NOT stage to canvas when the result is under the cap even if canvas is enabled', async () => {
    mockFindSites.mockResolvedValue(makeSites(100));
    const { acquire, registerTable } = stageCanvas('canvassit02');

    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ stateCd: 'RI', siteType: 'GW', limit: 500 });
    const result = await waterFindSites.handler(input, ctx);

    expect(result.truncated).toBe(false);
    expect(result.total).toBe(100);
    expect(acquire).not.toHaveBeenCalled();
    expect(registerTable).not.toHaveBeenCalled();
    expect(result.canvas_id).toBeUndefined();
    expect(result.table_name).toBeUndefined();
  });

  it('falls back to the count cap with no canvas fields when the provider is disabled', async () => {
    // mockCanvasInstance stays undefined (default) — getCanvas() returns undefined.
    mockFindSites.mockResolvedValue(makeSites(800));
    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ stateCd: 'VA', siteType: 'GW', limit: 500 });
    const result = await waterFindSites.handler(input, ctx);

    expect(result.truncated).toBe(true);
    expect(result.total).toBe(500);
    expect(result.upstreamTotal).toBe(800);
    expect(result.canvas_id).toBeUndefined();
    expect(result.table_name).toBeUndefined();
  });

  it('throws no_sites_found when service returns empty array', async () => {
    mockFindSites.mockResolvedValue([]);
    await expect(
      contractError(waterFindSites, { stateCd: 'AK', siteType: 'OC' }),
    ).resolves.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'no_sites_found', recovery: recovery('no_sites_found') },
    });
  });

  it('delivers the declared recovery hint on the wire, not just in the contract (regression: #24)', async () => {
    // The issue's repro: a bbox over open ocean matching nothing. The authored recovery has to
    // reach error.data so both structuredContent and the mirrored content[] text carry it.
    mockFindSites.mockResolvedValue([]);
    const result = await runToolContract(waterFindSites, { bbox: '-160.0,5.0,-159.9,5.1' });
    const hint =
      'Check that bbox uses longitude first (west,south,east,north). Broaden the bounding box, widen or drop observedWithin, remove parameterCd, hasDataTypeCd, or siteType filters, or try a different state/HUC.';
    expect(result.structuredContent).toMatchObject({ error: { data: { recovery: { hint } } } });
    expect(textContent(result.content[0])).toContain(hint);
  });

  it('maps a refused filter value to invalid_request, keeping the service message', async () => {
    // A two-letter state code that isn't a real state passes the edge schema and is refused by the
    // service's translation, which names the value; the reason names no field of its own.
    mockFindSites.mockRejectedValue(
      validationError('stateCd "ZZ" is not a US state or territory postal code.', {
        reason: 'invalid_request',
      }),
    );
    await expect(contractError(waterFindSites, { stateCd: 'ZZ' })).resolves.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_request', recovery: recovery('invalid_request') },
      message: expect.stringContaining('stateCd "ZZ"'),
    });
  });

  it('maps an upstream failure to upstream_error', async () => {
    mockFindSites.mockRejectedValue(
      serviceUnavailable('USGS Water Data OGC API answered HTTP 503.', {
        reason: 'upstream_error',
        upstreamStatus: 503,
      }),
    );
    await expect(contractError(waterFindSites, { stateCd: 'VA' })).resolves.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_error', recovery: recovery('upstream_error') },
    });
  });

  it('formats sites as structured markdown with site number, type, coords', () => {
    const result = { sites: MOCK_SITES, total: 1, truncated: false, upstreamTotal: 1 };
    const blocks = waterFindSites.format!(result);
    const text = textContent(blocks[0]);
    expect(text).toContain('01646500');
    expect(text).toContain('POTOMAC');
    expect(text).toContain('ST');
    expect(text).toContain('38.9495');
    expect(text).toContain('020700081005');
    // stateCd and countyCd are populated in this mock (expanded mode)
    expect(text).toContain('24');
    expect(text).toContain('031');
    // Expanded drainage/altitude fields
    expect(text).toContain('11560');
    expect(text).toContain('35.12');
  });

  it('formats sites without state/county when absent (basic mode)', () => {
    const basicSite: DiscoveredSite = {
      lastObservedAt: null,
      siteNumber: '01646500',
      siteName: 'POTOMAC RIVER AT LITTLE FALLS PUMP STA NEAR WASHINGTON, DC',
      siteType: 'ST',
      latitude: 38.9495,
      longitude: -77.1273,
      hucCd: '020700081005',
    };
    const result = { sites: [basicSite], total: 1, truncated: false, upstreamTotal: 1 };
    const blocks = waterFindSites.format!(result);
    const text = textContent(blocks[0]);
    expect(text).toContain('01646500');
    // Should not show empty state/county or drainage labels
    expect(text).not.toContain('State: undefined');
    expect(text).not.toContain('County: undefined');
    expect(text).not.toContain('Drainage area');
  });

  it('renders altitude in basic mode when drainageArea is absent (regression: #16 sub-case 3)', () => {
    // altitude populates in BOTH basic and expanded mode; drainageArea only in expanded. The old
    // formatter gated altitude behind `drainageArea !== undefined`, so a basic-mode site with an
    // altitude silently dropped it from content[] while structuredContent kept it. format-parity
    // can't catch this — it always synthesizes both siblings populated together, never the real
    // "drainageArea absent, altitude present" combination basic mode produces.
    const basicSiteWithAltitude: DiscoveredSite = {
      lastObservedAt: null,
      siteNumber: '363319076253301',
      siteName: 'GROUNDWATER WELL NEAR SUFFOLK, VA',
      siteType: 'GW',
      latitude: 36.55,
      longitude: -76.42,
      hucCd: '03010205',
      altitude: 22,
      // drainageArea, contributingArea, stateCd, countyCd all absent — basic mode.
    };
    const result = { sites: [basicSiteWithAltitude], total: 1, truncated: false, upstreamTotal: 1 };
    const blocks = waterFindSites.format!(result);
    const text = textContent(blocks[0]);

    expect(text).toContain('**Altitude:** 22 ft');
    // The decoupled fields that are absent must not render their labels.
    expect(text).not.toContain('Drainage area');
    expect(text).not.toContain('Contributing area');
  });

  it('omits the HUC line entirely when NWIS assigned no HUC (regression: #22)', () => {
    // A groundwater site NWIS gave no HUC: mapSiteRow now omits hucCd (like every sparse sibling)
    // instead of backfilling '', so format() must skip the label rather than print a bare "HUC:".
    const noHucSite: DiscoveredSite = {
      lastObservedAt: null,
      siteNumber: '363835076202001',
      siteName: '60B 27',
      siteType: 'GW',
      latitude: 36.643206,
      longitude: -76.3385525,
      altitude: 16,
      // hucCd, stateCd, countyCd, drainageArea, contributingArea all absent — basic-mode GW site.
    };
    const result = { sites: [noHucSite], total: 1, truncated: false, upstreamTotal: 1 };
    const text = textContent(waterFindSites.format!(result)[0]);

    expect(text).toContain('60B 27');
    expect(text).toContain('**Altitude:** 16 ft');
    // No bare label and no stringified undefined for the omitted HUC.
    expect(text).not.toContain('**HUC:**');
    expect(text).not.toContain('undefined');
  });

  it('renders State/County even when HUC is absent (decoupled location parts)', () => {
    // HUC and state/county are independent — an absent HUC must not suppress the state/county that
    // expanded mode does carry.
    const site: DiscoveredSite = {
      lastObservedAt: null,
      siteNumber: '01646500',
      siteName: 'POTOMAC RIVER',
      siteType: 'ST',
      latitude: 38.9495,
      longitude: -77.1273,
      stateCd: '24',
      countyCd: '031',
      // hucCd absent.
    };
    const result = { sites: [site], total: 1, truncated: false, upstreamTotal: 1 };
    const text = textContent(waterFindSites.format!(result)[0]);

    expect(text).toContain('**State:** 24');
    expect(text).toContain('**County:** 031');
    expect(text).not.toContain('**HUC:**');
  });

  it('formats truncated result with cap notice', () => {
    const result = { sites: makeSites(500), total: 500, truncated: true, upstreamTotal: 800 };
    const blocks = waterFindSites.format!(result);
    const text = textContent(blocks[0]);
    expect(text).toContain('800');
    expect(text).toContain('truncated');
  });

  it('formats a truncated canvas result with the canvas_id / table_name reference', () => {
    const result = {
      sites: makeSites(500),
      total: 500,
      truncated: true,
      upstreamTotal: 800,
      canvas_id: 'cnvsites01',
      table_name: 'water_sites_KS_GW_0a1b2c3d',
    };
    const blocks = waterFindSites.format!(result);
    const text = textContent(blocks[0]);
    expect(text).toContain('cnvsites01');
    expect(text).toContain('water_sites_KS_GW_0a1b2c3d');
    expect(text).toContain('water_dataframe_query');
    expect(text).toContain('800');
  });

  it('names water_dataframe_describe before water_dataframe_query in the canvas caption (#34)', () => {
    // content[0] is the block a text-only client renders first; an agent that reads only this one
    // has to learn the describe-then-query order from it, not from the schema.
    const text = textContent(
      waterFindSites.format!({
        sites: makeSites(500),
        total: 500,
        truncated: true,
        upstreamTotal: 800,
        canvas_id: 'cnvsites01',
        table_name: 'water_sites_KS_GW_0a1b2c3d',
      })[0],
    );

    expect(text).toContain('water_dataframe_describe');
    expect(text.indexOf('water_dataframe_describe')).toBeLessThan(
      text.indexOf('water_dataframe_query'),
    );
  });

  it('populates filter enrichment on successful result', async () => {
    mockFindSites.mockResolvedValue(MOCK_SITES);
    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({
      stateCd: 'MD',
      siteType: 'ST',
      parameterCd: '00060',
    });
    await waterFindSites.handler(input, ctx);
    const enrichment = getEnrichment(ctx);
    expect(enrichment).toMatchObject({
      filters: expect.objectContaining({
        stateCd: 'MD',
        siteType: 'ST',
        parameterCd: '00060',
        siteOutput: 'basic',
      }),
    });
  });

  it('echoes countyCd in both filter enrichment and the rendered trailer', async () => {
    // countyCd stands alone — its 5 FIPS digits already encode the state (#36).
    mockFindSites.mockResolvedValue(MOCK_SITES);
    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({ countyCd: '51013', siteType: 'ST' });
    await waterFindSites.handler(input, ctx);

    // structuredContent path: the enrichment object carries countyCd
    expect(getEnrichment(ctx)).toMatchObject({
      filters: expect.objectContaining({ countyCd: '51013' }),
    });

    // content[] path: the trailer renderer surfaces countyCd
    const rendered = waterFindSites.enrichmentTrailer!.filters!.render!({
      countyCd: '51013',
      siteType: 'ST',
      siteOutput: 'basic',
    });
    expect(rendered).toContain('countyCd=51013');
  });

  it('passes through optional filters to findSites', async () => {
    mockFindSites.mockResolvedValue(MOCK_SITES);
    const ctx = createMockContext({ errors: waterFindSites.errors });
    const input = waterFindSites.input.parse({
      stateCd: 'MD',
      siteType: 'ST',
      parameterCd: '00060',
      hasDataTypeCd: 'iv',
    });
    await waterFindSites.handler(input, ctx);
    expect(mockFindSites).toHaveBeenCalledWith(
      expect.objectContaining({
        stateCd: 'MD',
        siteType: 'ST',
        parameterCd: '00060',
        hasDataTypeCd: 'iv',
      }),
      expect.anything(),
    );
  });

  describe('major-filter rule (#36)', () => {
    const NARROWING = { siteType: 'ST', parameterCd: '00060', hasDataTypeCd: 'iv' };

    it('fails with missing_major_filter before any NWIS call when none is present', async () => {
      await expect(contractError(waterFindSites, NARROWING)).resolves.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'missing_major_filter',
          recovery: recovery('missing_major_filter'),
        },
      });
      // The whole point of the guard: NWIS answers this with "no major-filter pairs supplied by
      // user", which names no field, so the round trip buys nothing.
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it('fails with conflicting_major_filters naming the fields that were sent', async () => {
      const error = await contractError(waterFindSites, {
        huc: '02050106',
        countyCd: '42043',
        siteType: 'ST',
      });

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'conflicting_major_filters',
          recovery: recovery('conflicting_major_filters'),
        },
      });
      expect(error.message).toContain('countyCd, huc');
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it('reports all three when three major filters are sent', async () => {
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({
        stateCd: 'PA',
        huc: '02050106',
        bbox: '-77.5,38.5,-76.5,39.5',
      });
      const error = (await captureError(() => waterFindSites.handler(input, ctx))) as McpError;
      for (const field of ['bbox', 'stateCd', 'huc']) expect(error.message).toContain(field);
    });

    it.each(['bbox', 'stateCd', 'countyCd', 'huc'] as const)(
      'passes the guard with %s as the only major filter, narrowing filters present',
      async (field) => {
        const value = {
          bbox: '-77.5,38.5,-76.5,39.5',
          stateCd: 'VA',
          countyCd: '51013',
          huc: '02070008',
        }[field];
        mockFindSites.mockResolvedValue(MOCK_SITES);
        const ctx = createMockContext({ errors: waterFindSites.errors });
        const input = waterFindSites.input.parse({ [field]: value, ...NARROWING });

        await expect(waterFindSites.handler(input, ctx)).resolves.toMatchObject({ total: 1 });
        expect(mockFindSites).toHaveBeenCalledTimes(1);
      },
    );

    it('passes the guard with one major filter and no narrowing filters at all', async () => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'VA' });
      await expect(waterFindSites.handler(input, ctx)).resolves.toMatchObject({ total: 1 });
    });

    it('stops recommending the stateCd + countyCd pairing NWIS rejects', () => {
      const countyCd = waterFindSites.input.shape.countyCd.description ?? '';
      expect(countyCd).not.toContain('Use with stateCd');
      expect(countyCd.length).toBeGreaterThan(0);
    });

    it('states the exclusivity rule across the whole major-filter set, not bbox alone', () => {
      const bbox = waterFindSites.input.shape.bbox.description ?? '';
      for (const field of ['stateCd', 'countyCd', 'huc']) expect(bbox).toContain(field);
    });

    it('states in the tool description that exactly one major filter is required', () => {
      expect(waterFindSites.description).toMatch(/exactly one/i);
      for (const field of ['bbox', 'stateCd', 'countyCd', 'huc']) {
        expect(waterFindSites.description).toContain(field);
      }
    });

    it('no longer promises the NWIS message names the field it rejected', () => {
      const entry = waterFindSites.errors!.find((e) => e.reason === 'invalid_request')!;
      expect(`${entry.when} ${entry.recovery}`).not.toMatch(/names the field/i);
    });
  });

  describe('a stateCd beside the countyCd it contains (#74)', () => {
    const REDUNDANT = 'stateCd was not needed';

    async function find(args: Record<string, unknown>, sites = MOCK_SITES) {
      mockFindSites.mockClear();
      mockFindSites.mockResolvedValue(sites);
      const { registerTable } = stageCanvas();
      const result = await runToolContract(waterFindSites, args);
      return {
        params: mockFindSites.mock.calls[0]?.[0],
        structured: result.structuredContent as Record<string, unknown> & { notice?: string },
        table: registerTable.mock.calls[0]?.[0],
        text: allText(result.content),
      };
    }

    it.each([
      [{ stateCd: 'OR', countyCd: '41047' }, '41047'],
      [{ stateCd: 'or', countyCd: '41047,41051' }, '41047,41051'],
      [{ stateCd: 'PR', countyCd: '72127' }, '72127'],
      [{ state: 'OR', county: '41047' }, '41047'],
    ])('searches by county alone for %o, and says so', async (args, countyCd) => {
      const alone = await find({ countyCd, siteType: 'ST' }, makeSites(501));
      const paired = await find({ ...args, siteType: 'ST' }, makeSites(501));
      expect(paired.params).toEqual({ countyCd, siteType: 'ST', siteOutput: 'basic' });
      expect(paired.params).toEqual(alone.params);
      expect(paired.table).toBe(alone.table);
      expect(paired.structured.filters).toEqual(alone.structured.filters);
      expect(paired.structured.notice).toContain(REDUNDANT);
      expect(paired.structured.notice).toContain(alone.structured.notice);
      expect(paired.text).toContain(`countyCd=${countyCd}, siteType=ST, siteOutput=basic`);
      expect(paired.text).not.toContain('state=');
      expect(paired.text.split(REDUNDANT)).toHaveLength(2);
      expect(alone.structured.notice).not.toContain(REDUNDANT);
    });

    it.each([
      ['another state’s county', 'WA', '41047', ['41047 is in OR, not WA'], []],
      ['one county of several outside', 'OR', '41047,53033', ['53033 is in WA, not OR'], ['41047']],
      ['a repeated outside county', 'wa', '41047,41047', ['(41047 is in OR, not WA)'], []],
      [
        'a county with no known state',
        'WA',
        '99001,06001',
        ['99001 is not in WA', '06001 is in CA, not WA'],
        [],
      ],
    ])('still conflicts for %s', async (_case, stateCd, countyCd, named, unnamed) => {
      const error = await contractError(waterFindSites, { stateCd, countyCd });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'conflicting_major_filters' },
      });
      for (const phrase of named) expect(error.message).toContain(phrase);
      for (const phrase of unnamed) expect(error.message).not.toContain(phrase);
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it.each([
      [{ bbox: '-123,45,-122,46', stateCd: 'OR' }, 'bbox, stateCd'],
      [{ bbox: '-123,45,-122,46', countyCd: '41047' }, 'bbox, countyCd'],
      [{ bbox: '-123,45,-122,46', huc: '17090003' }, 'bbox, huc'],
      [{ stateCd: 'OR', huc: '17090003' }, 'stateCd, huc'],
      [{ countyCd: '41047', huc: '17090003' }, 'countyCd, huc'],
      [{ stateCd: 'OR', countyCd: '41047', huc: '17090003' }, 'stateCd, countyCd, huc'],
      [{ bbox: '-123,45,-122,46', stateCd: 'OR', countyCd: '41047' }, 'bbox, stateCd, countyCd'],
    ])('still conflicts for %o', async (args, fields) => {
      const error = await contractError(waterFindSites, args);
      expect(error).toMatchObject({
        data: {
          reason: 'conflicting_major_filters',
          recovery: recovery('conflicting_major_filters'),
        },
      });
      expect(error.message).toContain(`: ${fields}.`);
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it('states the exception wherever it states the rule', () => {
      const entry = waterFindSites.errors!.find((e) => e.reason === 'conflicting_major_filters')!;
      const { bbox, stateCd, countyCd, huc } = waterFindSites.input.shape;
      for (const text of [
        waterFindSites.description,
        bbox.description,
        stateCd.description,
        countyCd.description,
        huc.description,
        entry.when,
        entry.recovery,
      ]) {
        expect(text).toMatch(/a stateCd that contains every county/);
      }
    });
  });

  describe('names this server gives the filters elsewhere (#76)', () => {
    it('combines a case-style alias, padding and blank optional fields without losing the filter', async () => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const args: Record<string, string> = {
        huc_cd: ' 17110013 ',
        siteOutput: ' BASIC ',
        canvas_id: '',
        stateCd: '',
      };
      const result = await runToolContract(waterFindSites, args);
      expect(result.isError).toBeFalsy();
      expect(mockFindSites.mock.calls[0]?.[0]).toEqual({ huc: '17110013', siteOutput: 'basic' });
      expect(result.structuredContent).toMatchObject({ filters: { huc: '17110013' } });
      expect(allText(result.content)).toContain('17110013');
    });
    it.each([
      ['state', 'WA', 'stateCd'],
      ['county', '53033', 'countyCd'],
      ['hucCd', '17110013', 'huc'],
      ['huc_cd', '17110013', 'huc'],
    ])('takes %s as %s', async (alias, value, target) => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const result = await runToolContract(waterFindSites, { [alias]: value });
      expect(result.isError).toBeFalsy();
      expect(mockFindSites.mock.calls[0]?.[0]).toEqual({ [target]: value, siteOutput: 'basic' });
      expect(result.structuredContent).toMatchObject({ filters: { [target]: value } });
    });

    it.each([
      [{ state: 'Virginia' }, 'stateCd'],
      [{ state: '51' }, 'stateCd'],
      [{ county: '013' }, 'countyCd'],
      [{ county: 'Arlington' }, 'countyCd'],
      [{ hucCd: '171100130001' }, 'huc'],
      [{ state: 'WA', stateCd: 'WA' }, 'stateCd'],
    ] as [Record<string, string>, string][])(
      'keeps the value rules of the filter for %o',
      async (args, target) => {
        const result = await runToolContract(waterFindSites, args);
        expect(result.isError).toBe(true);
        expect(allText(result.content)).toContain(target);
        expect(mockFindSites).not.toHaveBeenCalled();
      },
    );
  });

  describe('limit / offset paging (#29)', () => {
    it('slices the in-memory result set', async () => {
      mockFindSites.mockResolvedValue(makeSites(100));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', limit: 5, offset: 2 });
      const result = await waterFindSites.handler(input, ctx);

      expect(result.total).toBe(5);
      expect(result.sites).toHaveLength(5);
      expect(result.upstreamTotal).toBe(100);
      expect(result.sites[0]?.siteNumber).toBe('10000002');
      expect(result.sites[4]?.siteNumber).toBe('10000006');
      expect(result.truncated).toBe(true);
    });

    it('defaults to the first 25 sites, with the full count and a window notice (#57)', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'KS' });

      expect(input.limit).toBe(25);
      expect(input.offset).toBe(0);
      const result = await waterFindSites.handler(input, ctx);
      expect(result.total).toBe(25);
      expect(result.truncated).toBe(true);
      expect(result.upstreamTotal).toBe(800);
      expect(result.sites.map((s) => s.siteNumber)).toEqual(makeSites(25).map((s) => s.siteNumber));
      expect((getEnrichment(ctx) as { notice: string }).notice).toBe(
        'Showing sites 1 to 25 of 800 matches. Advance offset by limit for the next page. Add bbox, countyCd, huc, siteType, parameterCd, hasDataTypeCd, or observedWithin filters to narrow the query.',
      );
    });

    it('returns the first 25 of a 26–500 match set with the window notice and no narrowing advice (#57)', async () => {
      mockFindSites.mockResolvedValue(makeSites(74));
      const result = await runToolContract(waterFindSites, { stateCd: 'RI' });

      const structured = result.structuredContent as {
        notice?: string;
        total: number;
        truncated: boolean;
        upstreamTotal: number;
      };
      expect(structured).toMatchObject({ total: 25, truncated: true, upstreamTotal: 74 });
      expect(structured.notice).toBe(
        'Showing sites 1 to 25 of 74 matches. Advance offset by limit for the next page.',
      );
      const rendered = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(rendered).toContain('**25 site(s) shown** (truncated; 74 total matched)');
      expect(rendered.split('\n')).toContain(`> ${structured.notice}`);
    });

    it('serves the former 500-site first page when limit: 500 is passed (#57)', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const result = await waterFindSites.handler(
        waterFindSites.input.parse({ stateCd: 'KS', limit: 500 }),
        ctx,
      );
      expect(result.total).toBe(500);
      expect(result.truncated).toBe(true);
      expect(result.sites[0]?.siteNumber).toBe('10000000');
      expect(result.sites[499]?.siteNumber).toBe('10000499');
    });

    it('states the default and the maximum in the limit, tool, sites, and truncated descriptions (#57)', () => {
      const limit = waterFindSites.input.shape.limit.description ?? '';
      const sites = waterFindSites.output.shape.sites.description ?? '';
      const truncated = waterFindSites.output.shape.truncated.description ?? '';
      for (const description of [limit, sites, truncated, waterFindSites.description]) {
        expect(description).toMatch(/defaults? (to )?25/i);
        expect(description).toContain('500');
      }
      expect(limit).not.toContain('Default 500');
    });

    it('sets truncated from the window, not the cap alone', async () => {
      mockFindSites.mockResolvedValue(makeSites(100));
      const ctx = createMockContext({ errors: waterFindSites.errors });

      // A window that reaches the end of a sub-cap match set is NOT truncated...
      const full = await waterFindSites.handler(
        waterFindSites.input.parse({ stateCd: 'RI', limit: 100 }),
        ctx,
      );
      expect(full.truncated).toBe(false);

      // ...and the last page of a paged walk closes it out the same way.
      const lastPage = await waterFindSites.handler(
        waterFindSites.input.parse({ stateCd: 'RI', limit: 40, offset: 60 }),
        ctx,
      );
      expect(lastPage.total).toBe(40);
      expect(lastPage.truncated).toBe(false);
    });

    it('returns a short final page when limit overruns the end of the match set', async () => {
      mockFindSites.mockResolvedValue(makeSites(100));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', limit: 50, offset: 80 });
      const result = await waterFindSites.handler(input, ctx);

      expect(result.total).toBe(20);
      expect(result.truncated).toBe(false);
    });

    it('returns an empty page with a range notice when offset is at or past the total', async () => {
      mockFindSites.mockResolvedValue(makeSites(100));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', offset: 100 });
      const result = await waterFindSites.handler(input, ctx);

      // Never no_sites_found: the filters matched 100 sites, the caller just asked past the end.
      expect(result.sites).toEqual([]);
      expect(result.total).toBe(0);
      expect(result.truncated).toBe(false);
      expect(result.upstreamTotal).toBe(100);

      const { notice } = getEnrichment(ctx) as { notice: string };
      expect(notice).toContain('100');
      expect(notice).toContain('0');
    });

    it('still throws no_sites_found when the filters match nothing upstream', async () => {
      // The empty-page case above must stay distinguishable from a genuinely empty match set.
      mockFindSites.mockResolvedValue([]);
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', offset: 100 });
      await expect(waterFindSites.handler(input, ctx)).rejects.toMatchObject({
        data: { reason: 'no_sites_found' },
      });
    });

    it('keeps canvas staging keyed to upstreamTotal alone, independent of limit', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      const { registerTable } = stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'KS', limit: 10 });
      const result = await waterFindSites.handler(input, ctx);

      expect(result.total).toBe(10);
      expect(result.canvas_id).toBe('cnvsites01');
      // The FULL set still stages — the SQL path stays available to a small-limit caller.
      expect(registerTable.mock.calls[0]![1]).toHaveLength(800);
    });

    it('does not stage a sub-cap match set however small the limit', async () => {
      mockFindSites.mockResolvedValue(makeSites(100));
      const { acquire, registerTable } = stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', limit: 1 });
      const result = await waterFindSites.handler(input, ctx);

      expect(result.total).toBe(1);
      expect(acquire).not.toHaveBeenCalled();
      expect(registerTable).not.toHaveBeenCalled();
    });

    it('rejects limit and offset outside their bounds at parse level', () => {
      expect(() => waterFindSites.input.parse({ stateCd: 'RI', limit: 0 })).toThrow();
      expect(() => waterFindSites.input.parse({ stateCd: 'RI', limit: 501 })).toThrow();
      expect(() => waterFindSites.input.parse({ stateCd: 'RI', limit: 1.5 })).toThrow();
      expect(() => waterFindSites.input.parse({ stateCd: 'RI', offset: -1 })).toThrow();
      expect(() =>
        waterFindSites.input.parse({ stateCd: 'RI', limit: 500, offset: 0 }),
      ).not.toThrow();
    });

    it('carries the window in the format() header on both bounds', () => {
      const text = textContent(
        waterFindSites.format!({
          sites: makeSites(5),
          total: 5,
          truncated: true,
          upstreamTotal: 100,
        })[0],
      );
      expect(text).toContain('5');
      expect(text).toContain('100');
    });
  });

  describe('truncation notice (#35)', () => {
    it('names the caller’s own limit as the bound when it, not the cap, cut the page', async () => {
      // "Result capped at 500 of 4220" would misreport why 5 sites came back.
      mockFindSites.mockResolvedValue(makeSites(4220));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', limit: 5, offset: 2 });
      await waterFindSites.handler(input, ctx);

      const { notice } = getEnrichment(ctx) as { notice: string };
      expect(notice).not.toContain('capped at 500');
      expect(notice).toContain('Showing sites 3 to 7 of 4220');
      // Still past the cap, so narrowing is still worth naming.
      expect(notice).toContain('narrow the query');
      expect(notice).not.toContain('CANVAS_PROVIDER_TYPE');
    });

    it('names the window rather than the cap once the caller has paged past the first page', async () => {
      // limit 500, non-zero offset: "Result capped at 500 of 4220" is true of the first page and
      // says nothing about which 500 of 4220 this one holds.
      mockFindSites.mockResolvedValue(makeSites(4220));
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', limit: 500, offset: 600 });
      await waterFindSites.handler(input, ctx);

      const { notice } = getEnrichment(ctx) as { notice: string };
      expect(notice).not.toContain('capped at 500');
      expect(notice).toContain('Showing sites 601 to 1100 of 4220');
      expect(notice).toContain('narrow the query');
    });

    it('omits CANVAS_PROVIDER_TYPE from the no-canvas notice on both surfaces', async () => {
      mockFindSites.mockResolvedValue(makeSites(3231));
      const result = await runToolContract(waterFindSites, {
        stateCd: 'TX',
        siteType: 'ST',
        limit: 500,
      });

      const notice = (result.structuredContent as { notice?: string }).notice ?? '';
      expect(notice).toBe(
        'Result capped at 500 of 3231 matching sites. Add bbox, countyCd, huc, siteType, parameterCd, hasDataTypeCd, or observedWithin filters to narrow the query.',
      );

      // content[] carries the same notice as a quoted trailer line, not a code span.
      const rendered = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(rendered).not.toContain('CANVAS_PROVIDER_TYPE');
      expect(rendered.split('\n')).toContain(`> ${notice}`);
    });
  });

  describe('canvas table naming (#28)', () => {
    async function stagedNameFor(input: Record<string, unknown>, sites = makeSites(800)) {
      mockFindSites.mockResolvedValue(sites);
      const { registerTable } = stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      await waterFindSites.handler(waterFindSites.input.parse(input), ctx);
      return stagedTableName(registerTable);
    }

    it('carries scope, siteType, and a filter digest', async () => {
      expect(await stagedNameFor({ stateCd: 'KS', siteType: 'GW' })).toMatch(
        /^water_sites_KS_GW_[0-9a-f]{8}$/,
      );
    });

    it('collapses the scope to a literal for county, huc, and bbox', async () => {
      expect(await stagedNameFor({ countyCd: '51013' })).toMatch(/^water_sites_county_all_/);
      expect(await stagedNameFor({ huc: '02070008' })).toMatch(/^water_sites_huc_all_/);
      expect(await stagedNameFor({ bbox: '-77.5,38.5,-76.5,39.5' })).toMatch(
        /^water_sites_bbox_all_/,
      );
    });

    it('is idempotent — the identical filter set re-stages to the same table', async () => {
      const first = await stagedNameFor({ stateCd: 'KS', siteType: 'GW' });
      const second = await stagedNameFor({ stateCd: 'KS', siteType: 'GW' });
      expect(second).toBe(first);
    });

    it('separates two queries whose results differ', async () => {
      // The #28 repro: two unrelated bboxes previously both landed on water_sites_bbox_all.
      const dc = await stagedNameFor({ bbox: '-77.5,38.5,-76.5,39.5' });
      const pugetSound = await stagedNameFor({ bbox: '-122.5,47.0,-121.5,48.0' });
      expect(pugetSound).not.toBe(dc);

      // And every dimension the old name dropped now moves it.
      const base = await stagedNameFor({ stateCd: 'KS', siteType: 'GW' });
      for (const extra of [
        { parameterCd: '00060' },
        { hasDataTypeCd: 'iv' },
        { siteOutput: 'expanded' },
      ]) {
        expect(await stagedNameFor({ stateCd: 'KS', siteType: 'GW', ...extra })).not.toBe(base);
      }
    });

    it('moves with observedWithin and with its window, which change the staged rows (#52)', async () => {
      const base = await stagedNameFor({ stateCd: 'KS', siteType: 'GW' });
      const week = await stagedNameFor({ stateCd: 'KS', siteType: 'GW', observedWithin: 'P7D' });
      const month = await stagedNameFor({ stateCd: 'KS', siteType: 'GW', observedWithin: 'P30D' });
      expect(week).toMatch(/^water_sites_KS_GW_[0-9a-f]{8}$/);
      expect(new Set([base, week, month]).size).toBe(3);
      expect(await stagedNameFor({ stateCd: 'KS', siteType: 'GW', observedWithin: 'P7D' })).toBe(
        week,
      );
    });

    it('is unchanged by limit and offset — staging always holds the full match set', async () => {
      const base = await stagedNameFor({ stateCd: 'RI' });
      expect(await stagedNameFor({ stateCd: 'RI', limit: 5, offset: 2 })).toBe(base);
      expect(await stagedNameFor({ stateCd: 'RI', limit: 500, offset: 0 })).toBe(base);
    });

    it('is unchanged by canvas_id — the same query accumulates under one name', async () => {
      const base = await stagedNameFor({ stateCd: 'RI' });
      expect(await stagedNameFor({ stateCd: 'RI', canvas_id: 'cnvsites01' })).toBe(base);
    });

    it('never derives an illegal identifier from a multi-value countyCd or siteType', async () => {
      for (const input of [
        { countyCd: '51059,51061,51013,51107,51153,51683,51685,51600,51610,51510' },
        { stateCd: 'KS', siteType: 'ST,GW,LK,SP,AT,OC,ES' },
        { bbox: '-122.5,47.0,-121.5,48.0', siteType: 'ST,GW' },
      ]) {
        const name = await stagedNameFor(input);
        expect(name).toMatch(CANVAS_IDENTIFIER_REGEX);
        expect(name).not.toContain(',');
      }
    });

    it('describes canvas_id as adding a table, not appending to one', () => {
      const description = waterFindSites.input.shape.canvas_id.description ?? '';
      expect(description).not.toMatch(/append/i);
      expect(description).toMatch(/table/i);
    });
  });

  describe('canvas handoff notice (#34)', () => {
    it('names water_dataframe_describe before water_dataframe_query and carries the table name', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      const { registerTable } = stageCanvas();
      const result = await runToolContract(waterFindSites, { stateCd: 'KS', siteType: 'GW' });
      const tableName = stagedTableName(registerTable);

      const notice = (result.structuredContent as { notice?: string }).notice ?? '';
      expect(notice).toContain('water_dataframe_describe');
      expect(notice.indexOf('water_dataframe_describe')).toBeLessThan(
        notice.indexOf('water_dataframe_query'),
      );
      expect(notice).toContain(tableName);
      expect(notice).toContain('cnvsites01');

      // content[] gets the same pointer — the format() caption plus the enrichment trailer.
      const rendered = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(rendered).toContain('water_dataframe_describe');
      expect(rendered).toContain(tableName);
    });

    it('names the window returned and the 500 per-page maximum, never an inline cap of 500 (#57)', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      const { registerTable } = stageCanvas();
      const result = await runToolContract(waterFindSites, { stateCd: 'KS', siteType: 'GW' });
      const tableName = stagedTableName(registerTable);

      const notice = (result.structuredContent as { notice?: string }).notice ?? '';
      expect(notice).toBe(
        `The full 800-site match set is staged on DataCanvas as table "${tableName}" — use water_dataframe_describe to inspect its columns, then water_dataframe_query to retrieve every match with SQL (canvas_id "cnvsites01"). Showing sites 1 to 25 of 800 inline, at most 500 per page. Advance offset by limit for the next page.`,
      );
      const rendered = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(rendered.split('\n')).toContain(`> ${notice}`);
    });

    it('names a later window, and no next page on the last one (#57)', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      await waterFindSites.handler(
        waterFindSites.input.parse({ stateCd: 'KS', limit: 500, offset: 500 }),
        ctx,
      );
      const { notice } = getEnrichment(ctx) as { notice: string };
      expect(notice).toContain('Showing sites 501 to 800 of 800 inline, at most 500 per page.');
      expect(notice).not.toContain('next page');
    });

    it('names no window for an offset past the end, only the valid range and the maximum (#57)', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      await waterFindSites.handler(waterFindSites.input.parse({ stateCd: 'KS', offset: 900 }), ctx);
      const { notice } = getEnrichment(ctx) as { notice: string };
      expect(notice).toContain('Valid offset range is 0 to 799.');
      expect(notice).toContain('A page holds at most 500 sites.');
      expect(notice).not.toContain('Showing sites');
    });
  });

  describe('staged site table on a real DuckDB canvas (#59)', () => {
    let canvas: DataCanvas;

    beforeEach(() => {
      const provider = new DuckdbProvider({
        defaultRowLimit: 10_000,
        exportRootPath: '.canvas-exports',
        memoryLimitMb: 128,
        schemaSniffRows: 100,
      });
      const registry = new CanvasRegistry(
        provider,
        { absoluteCapMs: 600_000, maxCanvasesPerTenant: 10, sweeperIntervalMs: 0, ttlMs: 60_000 },
        () => 0,
      );
      canvas = new DataCanvas(provider, registry);
      mockCanvasInstance = canvas;
    });

    afterEach(async () => {
      await canvas.shutdown(createMockContext());
    });

    /**
     * Expanded-mode sites whose numeric fields are whole numbers through the first 100 rows — the
     * canvas's type-sniffing window — and fractional after it.
     */
    function expandedSites(count: number): DiscoveredSite[] {
      return makeSites(count).map((site, i) => ({
        ...site,
        stateCd: '24',
        countyCd: '031',
        latitude: i < 100 ? 38 : 38.5,
        longitude: -77,
        drainageArea: i < 100 ? 100 + i : 100.25 + i,
        altitude: i < 100 ? 10 : 10.5,
        contributingArea: i < 100 ? 90 + i : 90.75 + i,
      }));
    }

    async function stage(sites: DiscoveredSite[], input: Record<string, unknown>) {
      mockFindSites.mockResolvedValue(sites);
      const result = await runToolContract(waterFindSites, input);
      const { canvas_id, table_name } = result.structuredContent as {
        canvas_id: string;
        table_name: string;
      };
      const instance = await canvas.acquire(canvas_id, createMockContext());
      const [table] = await instance.describe({ tableName: table_name });
      return { instance, table_name, columns: table?.columns.map((c) => [c.name, c.type]) };
    }

    const SITE_COLUMNS = [
      ['site_number', 'VARCHAR'],
      ['site_name', 'VARCHAR'],
      ['site_type', 'VARCHAR'],
      ['latitude', 'DOUBLE'],
      ['longitude', 'DOUBLE'],
      ['huc_cd', 'VARCHAR'],
      ['state_cd', 'VARCHAR'],
      ['county_cd', 'VARCHAR'],
      ['drainage_area', 'DOUBLE'],
      ['altitude', 'DOUBLE'],
      ['contributing_area', 'DOUBLE'],
      ['last_observed_at', 'VARCHAR'],
    ];

    it('types every numeric column DOUBLE however the first 100 rows read, keeping later fractions', async () => {
      const { instance, table_name, columns } = await stage(expandedSites(600), {
        stateCd: 'MD',
        siteOutput: 'expanded',
      });
      expect(columns).toEqual(SITE_COLUMNS);

      const { rows } = await instance.query(
        `SELECT latitude, drainage_area, altitude, contributing_area, last_observed_at FROM ${table_name} WHERE site_number IN ('10000000', '10000101') ORDER BY site_number`,
      );
      expect(rows).toEqual([
        {
          latitude: 38,
          drainage_area: 100,
          altitude: 10,
          contributing_area: 90,
          last_observed_at: '2026-10-01T00:00:00.000Z',
        },
        {
          latitude: 38.5,
          drainage_area: 201.25,
          altitude: 10.5,
          contributing_area: 191.75,
          last_observed_at: null,
        },
      ]);
      // Numeric comparison, not string order: '99' > '689.75' as text.
      const { rows: max } = await instance.query(
        `SELECT MAX(contributing_area) AS m FROM ${table_name}`,
      );
      expect(max).toEqual([{ m: 689.75 }]);
    });

    it('types the expanded-only columns DOUBLE when basic mode leaves every value null', async () => {
      const { instance, table_name, columns } = await stage(makeSites(600), { stateCd: 'KS' });
      expect(columns).toEqual(SITE_COLUMNS);
      const { rows } = await instance.query(
        `SELECT COUNT(*) AS n FROM ${table_name} WHERE drainage_area IS NULL AND contributing_area IS NULL AND state_cd IS NULL`,
      );
      expect(rows).toEqual([{ n: '600' }]);
    });
  });

  describe('canvas error contract (#39)', () => {
    it('declares canvas_not_found and canvas_capacity_exhausted as service-thrown', () => {
      const byReason = Object.fromEntries(waterFindSites.errors!.map((e) => [e.reason, e]));

      expect(byReason['canvas_not_found']).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        thrownBy: 'service',
      });
      expect(byReason['canvas_capacity_exhausted']).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        retryable: true,
        thrownBy: 'service',
      });
    });

    it('re-throws canvas_not_found with a hint naming the omit-for-a-fresh-canvas path', async () => {
      // The framework's own hint deliberately avoids suggesting omission — correct for a
      // describe/query tool, wrong for a producer, which mints a usable canvas when asked to.
      mockFindSites.mockResolvedValue(makeSites(800));
      mockCanvasInstance = {
        acquire: vi
          .fn()
          .mockRejectedValue(
            notFound('Canvas aaaaaaaaaa not found.', { reason: 'canvas_not_found' }),
          ),
      };

      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', canvas_id: 'aaaaaaaaaa' });
      const error = (await captureError(() => waterFindSites.handler(input, ctx))) as McpError;

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'canvas_not_found' },
      });
      expect(error.cause).toBeInstanceOf(McpError);

      const wire = await contractError(waterFindSites, input);
      expect(wire.data).toMatchObject({ recovery: recovery('canvas_not_found') });
      expect(wire.data['recovery']).toMatchObject({ hint: expect.stringMatching(/omit/i) });
    });

    it('lets an unrelated acquire failure through untouched', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      mockCanvasInstance = {
        acquire: vi.fn().mockRejectedValue(serviceUnavailable('canvas provider is down')),
      };

      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', canvas_id: 'aaaaaaaaaa' });
      const error = (await captureError(() => waterFindSites.handler(input, ctx))) as McpError;
      expect(error.data?.['reason']).toBeUndefined();
      expect(error.message).toContain('canvas provider is down');
    });
  });

  describe('supplied canvas_id resolution (#40)', () => {
    it('resolves a supplied canvas_id before the NWIS request', async () => {
      const acquire = vi
        .fn()
        .mockRejectedValue(
          notFound('Canvas aaaaaaaaaa not found.', { reason: 'canvas_not_found' }),
        );
      mockCanvasInstance = { acquire };
      mockFindSites.mockResolvedValue(makeSites(800));

      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', canvas_id: 'aaaaaaaaaa' });
      await expect(waterFindSites.handler(input, ctx)).rejects.toMatchObject({
        data: { reason: 'canvas_not_found' },
      });

      // A bad id costs no upstream round trip.
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it('keeps minting lazy — no canvas is acquired when none was supplied and nothing stages', async () => {
      mockFindSites.mockResolvedValue(makeSites(100));
      const { acquire } = stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      await waterFindSites.handler(waterFindSites.input.parse({ stateCd: 'RI' }), ctx);
      expect(acquire).not.toHaveBeenCalled();
    });

    it('reuses the pre-resolved canvas rather than acquiring twice when the result stages', async () => {
      mockFindSites.mockResolvedValue(makeSites(800));
      const { acquire, registerTable } = stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      const input = waterFindSites.input.parse({ stateCd: 'RI', canvas_id: 'cnvsites01' });
      const result = await waterFindSites.handler(input, ctx);

      expect(acquire).toHaveBeenCalledTimes(1);
      expect(acquire).toHaveBeenCalledWith('cnvsites01', ctx);
      expect(registerTable).toHaveBeenCalledTimes(1);
      expect(result.canvas_id).toBe('cnvsites01');
    });

    it('says on both surfaces that nothing was staged when the match set is within 500 sites', async () => {
      mockFindSites.mockResolvedValue(makeSites(74));
      stageCanvas();
      const result = await runToolContract(waterFindSites, {
        stateCd: 'RI',
        hasDataTypeCd: 'dv',
        canvas_id: 'cnvsites01',
      });

      const structured = result.structuredContent as { notice?: string; canvas_id?: string };
      expect(structured.notice).toContain('cnvsites01');
      expect(structured.notice).toMatch(/nothing was staged|inline/i);
      expect(structured.canvas_id).toBeUndefined();
      // The default page holds 25 of the 74, so the set was not all "returned inline" (#57).
      expect(structured.notice).not.toContain('returned inline');
      expect(structured.notice).toContain(
        'Only a match set over 500 sites stages to DataCanvas, so nothing was staged on canvas "cnvsites01" for these 74 matches; page through them with limit and offset.',
      );

      const rendered = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(rendered).toContain('cnvsites01');
    });

    it('does not claim the set fit inline when it exceeded the cap with no canvas provider', async () => {
      // mockCanvasInstance stays undefined — no provider, so a supplied canvas_id cannot be used.
      mockFindSites.mockResolvedValue(makeSites(800));
      const result = await runToolContract(waterFindSites, {
        stateCd: 'RI',
        canvas_id: 'cnvsites01',
      });

      const structured = result.structuredContent as { notice?: string; canvas_id?: string };
      expect(structured.notice).toContain('cnvsites01');
      expect(structured.notice).not.toMatch(/fits within/);
      expect(structured.notice).toMatch(/DataCanvas is not enabled/);
      expect(structured.canvas_id).toBeUndefined();

      const rendered = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(rendered).toContain('DataCanvas is not enabled');
    });

    it('emits no such notice when no canvas_id was supplied', async () => {
      mockFindSites.mockResolvedValue(makeSites(74));
      stageCanvas();
      const ctx = createMockContext({ errors: waterFindSites.errors });
      await waterFindSites.handler(waterFindSites.input.parse({ stateCd: 'RI', limit: 500 }), ctx);
      expect(getEnrichment(ctx)).not.toHaveProperty('notice');
    });
  });

  describe('last observation and recency (#52)', () => {
    const rendered = (result: Awaited<ReturnType<typeof runToolContract>>) =>
      result.content.map((b) => ('text' in b ? b.text : '')).join('\n');

    it('renders each site’s lastObservedAt on both surfaces, a null one as unknown', async () => {
      mockFindSites.mockResolvedValue([
        MOCK_SITES[0]!,
        { ...makeSites(2)[1]!, siteNumber: '12122500', siteName: 'CEDAR RIVER AT RENTON, WA' },
      ]);
      const result = await runToolContract(waterFindSites, { bbox: '-122.5,47.4,-122.0,47.8' });

      const { sites } = result.structuredContent as { sites: DiscoveredSite[] };
      expect(sites.map((s) => [s.siteNumber, s.lastObservedAt])).toEqual([
        ['01646500', '2026-11-11T07:50:00.000Z'],
        ['12122500', null],
      ]);
      const blocks = rendered(result).split('### ').slice(1);
      expect(blocks[0]).toContain('(01646500)');
      expect(blocks[0]).toContain('**Last observed:** 2026-11-11T07:50:00.000Z');
      expect(blocks[1]).toContain('(12122500)');
      expect(blocks[1]).toContain('**Last observed:** unknown');
      expect(rendered(result)).not.toContain('no matching series');
    });

    it('describes a null lastObservedAt as either no matching series or none with a recorded time', () => {
      const description =
        waterFindSites.output.shape.sites.element.shape.lastObservedAt.description ?? '';
      expect(description).toContain(
        'Null when the site has no matching series, or none with a recorded time.',
      );
    });

    it('passes observedWithin to the service and echoes it in the enrichment and the trailer', async () => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const result = await runToolContract(waterFindSites, {
        stateCd: 'MD',
        observedWithin: 'P7D',
      });

      expect(mockFindSites).toHaveBeenCalledWith(
        expect.objectContaining({ stateCd: 'MD', observedWithin: 'P7D' }),
        expect.anything(),
      );
      expect(result.structuredContent).toMatchObject({
        filters: { stateCd: 'MD', observedWithin: 'P7D', siteOutput: 'basic' },
      });
      expect(rendered(result)).toContain(
        '**Filters applied:** state=MD, observedWithin=P7D, siteOutput=basic',
      );
    });

    it('sends and renders no observedWithin when it is omitted', async () => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const result = await runToolContract(waterFindSites, { stateCd: 'MD' });

      expect(mockFindSites.mock.calls[0]![0]).not.toHaveProperty('observedWithin');
      expect(rendered(result)).toContain('**Filters applied:** state=MD, siteOutput=basic');
      expect(rendered(result)).not.toContain('observedWithin');
    });

    it('names observedWithin in the no_sites_found recovery when a window empties the match set', async () => {
      mockFindSites.mockResolvedValue([]);
      const result = await runToolContract(waterFindSites, {
        stateCd: 'MD',
        observedWithin: 'PT1H',
      });

      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.NotFound,
          data: {
            reason: 'no_sites_found',
            recovery: { hint: expect.stringContaining('widen or drop observedWithin') },
          },
        },
      });
      expect(rendered(result)).toContain('widen or drop observedWithin');
    });

    it('accepts ISO 8601 durations for observedWithin', () => {
      for (const observedWithin of ['P7D', 'PT6H', 'P1Y', 'PT30M', 'P1DT12H', 'P2W', 'PT1.5S']) {
        expect(
          waterFindSites.input.safeParse({ stateCd: 'MD', observedWithin }).success,
          observedWithin,
        ).toBe(true);
      }
    });

    it('rejects observedWithin that is no ISO 8601 duration, or a negative one, before any request', async () => {
      for (const observedWithin of ['7 days', 'P-T2H', '-P7D', '7D', 'P', 'PT', 'P1H']) {
        expect(
          waterFindSites.input.safeParse({ stateCd: 'MD', observedWithin }).success,
          observedWithin,
        ).toBe(false);
      }
      const result = await runToolContract(waterFindSites, {
        stateCd: 'MD',
        observedWithin: '7 days',
      });
      expect(result.isError).toBe(true);
      expect(rendered(result)).toContain('Must be an ISO 8601 duration');
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it('says parameterCd and hasDataTypeCd match sites that ever reported, pointing at observedWithin and lastObservedAt', () => {
      const parameterCd = waterFindSites.input.shape.parameterCd.description ?? '';
      const hasDataTypeCd = waterFindSites.input.shape.hasDataTypeCd.description ?? '';
      expect(parameterCd).toContain('each returned site has ever reported');
      expect(hasDataTypeCd).toContain('Require sites that have ever reported');
      for (const description of [parameterCd, hasDataTypeCd, waterFindSites.description]) {
        expect(description).toContain('observedWithin');
        expect(description).toContain('lastObservedAt');
      }
      expect(waterFindSites.description).toContain('match sites that have ever reported');
      // "iv" is the continuous record, which a discontinued gage still has; never "real-time".
      expect(hasDataTypeCd).not.toMatch(/real-time/i);
    });

    it('says which series parameterCd searches by default and how to select discrete samples', () => {
      const parameterCd = waterFindSites.input.shape.parameterCd.description ?? '';
      expect(parameterCd).toContain(
        'Matched against the series hasDataTypeCd selects (continuous, daily, and field-measurement series when it is omitted). Set hasDataTypeCd="qw" to search discrete water-quality samples',
      );
    });
  });

  describe('input validation', () => {
    it('rejects a malformed bbox at Zod parse level, before any NWIS call', () => {
      expect(() => waterFindSites.input.parse({ bbox: 'bad-value' })).toThrow();
      expect(mockFindSites).not.toHaveBeenCalled();
    });

    it('rejects a bbox without exactly four decimal numbers', () => {
      expect(() => waterFindSites.input.parse({ bbox: '-77.5,38.5,-76.5' })).toThrow();
      expect(() => waterFindSites.input.parse({ bbox: '-77.5,38.5,-76.5,39.5,1' })).toThrow();
    });

    it.each([
      '-180,-90,180,90',
      '180,90,-180,90',
      '170,-0.00,-175,0',
      '41.75,-84.25,42.05,-83.85',
      '-097.94,30.24,-97.78,30.36',
    ])('forwards a valid bbox unchanged (%s)', async (bbox) => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const result = await runToolContract(waterFindSites, { bbox });
      expect(result.structuredContent).toMatchObject({ filters: { bbox }, total: 1 });
      expect(allText(result.content)).toContain(`bbox=${bbox}`);
      expect(mockFindSites.mock.calls[0]?.[0].bbox).toBe(bbox);
    });

    it.each([
      ['-181,30,-97,31', 'west=-181'],
      ['180.000000000000001,0,180,1', 'west=180.000000000000001'],
      ['-97,30,181,31', 'east=181'],
      ['-97,30,-180.1,31', 'east=-180.1'],
      ['30.24,-97.94,30.36,-97.78', 'south=-97.94', 'north=-97.78'],
      ['1,91,2,90', 'south=91'],
      ['1,10,2,90.000000000000001', 'north=90.000000000000001'],
      ['1,-90,2,-91', 'north=-91'],
      ['-97,30.36,-96,30.24', 'south=30.36', 'north=30.24'],
      ['1,-1.1,2,-1.10000000000000001', 'south=-1.1', 'north=-1.10000000000000001'],
    ])('rejects impossible coordinates before I/O (%s)', async (bbox, ...values) => {
      mockFindSites.mockResolvedValue(MOCK_SITES);
      const result = await runToolContract(waterFindSites, { bbox });
      expect(mockFindSites).not.toHaveBeenCalled();
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_arguments' } },
      });
      for (const detail of ['west,south,east,north', ...values]) {
        expect(JSON.stringify(result.structuredContent)).toContain(detail);
        expect(allText(result.content)).toContain(detail);
      }
    });

    it('accepts a well-formed bbox', () => {
      expect(() => waterFindSites.input.parse({ bbox: '-77.5,38.5,-76.5,39.5' })).not.toThrow();
      expect(() => waterFindSites.input.parse({ bbox: '-180,-90,180,90' })).not.toThrow();
    });

    it('accepts only the 2- and 8-digit HUC lengths NWIS supports', () => {
      expect(() => waterFindSites.input.parse({ huc: '02' })).not.toThrow();
      expect(() => waterFindSites.input.parse({ huc: '02070008' })).not.toThrow();
      // NWIS returns 400 "invalid huc argument" for 4- and 6-digit HUCs, and
      // "length must be no greater than 8" for 10- and 12-digit HUCs.
      for (const huc of ['0207', '020700', '0207000810', '020700081005']) {
        expect(() => waterFindSites.input.parse({ huc })).toThrow();
      }
    });

    it('accepts a bare 5-digit FIPS countyCd and rejects the colon form', () => {
      expect(() => waterFindSites.input.parse({ countyCd: '51013' })).not.toThrow();
      expect(() => waterFindSites.input.parse({ countyCd: '51059,51061' })).not.toThrow();
      // NWIS: 400 "invalid fips5 county code string argument length".
      expect(() => waterFindSites.input.parse({ countyCd: '51:013' })).toThrow();
    });

    it('rejects a stateCd longer than 2 characters', () => {
      expect(() => waterFindSites.input.parse({ stateCd: 'WA' })).not.toThrow();
      expect(() => waterFindSites.input.parse({ stateCd: 'WAS' })).toThrow();
    });

    it('preserves comma-separated multi-value parameterCd', () => {
      // Whitespace between codes is optional. Whitespace inside a code changes its meaning.
      expect(() => waterFindSites.input.parse({ parameterCd: '00060' })).not.toThrow();
      expect(() => waterFindSites.input.parse({ parameterCd: '00060,00065' })).not.toThrow();
      expect(() => waterFindSites.input.parse({ parameterCd: '0006' })).toThrow();
      expect(waterFindSites.input.parse({ parameterCd: '00060, 00065' }).parameterCd).toBe(
        '00060,00065',
      );
      for (const parameterCd of ['000 60', '00060, ', ' ,00065', '00060, ,00065']) {
        expect(() => waterFindSites.input.parse({ parameterCd })).toThrow();
      }
    });
  });
});
