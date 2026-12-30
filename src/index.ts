#!/usr/bin/env node
/**
 * @fileoverview usgs-water-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { normalizeEnv, parseConfig, resetConfig } from '@cyanheads/mcp-ts-core/config';
import { getServerConfig } from './config/server-config.js';
import {
  waterParametersResource,
  waterSiteResource,
} from './mcp-server/resources/definitions/index.js';
import { waterGetSamples } from './mcp-server/tools/definitions/water-get-samples.tool.js';
import { setCanvas } from './services/canvas/canvas-accessor.js';

// parseConfig() is what loads ./.env under Node (Bun loads it on its own).
parseConfig();
// DataCanvas defaults on; set CANVAS_PROVIDER_TYPE=none to disable it.
process.env.CANVAS_PROVIDER_TYPE =
  normalizeEnv({ provider: process.env.CANVAS_PROVIDER_TYPE }).provider ?? 'duckdb';
resetConfig();

/**
 * Imported after parseConfig(): water_dataframe_drop decides at module load whether it registers
 * as callable, from WATER_DATAFRAME_DROP_ENABLED, so a static import would read the flag before
 * a .env value reaches process.env under Node.
 */
const {
  waterDataframeDescribe,
  waterDataframeDrop,
  waterDataframeQuery,
  waterFindSites,
  waterGetConditions,
  waterGetReadings,
  waterGetSeries,
  waterGetSiteDataCatalog,
  waterListParameters,
} = await import('./mcp-server/tools/definitions/index.js');

await createApp({
  name: 'usgs-water-mcp-server',
  title: 'usgs-water-mcp-server',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: [
    waterListParameters,
    waterFindSites,
    waterGetReadings,
    waterGetSeries,
    waterGetSamples,
    waterGetSiteDataCatalog,
    waterGetConditions,
    waterDataframeQuery,
    waterDataframeDescribe,
    waterDataframeDrop,
  ],
  resources: [waterSiteResource, waterParametersResource],
  prompts: [],
  instructions: `USGS Water Data MCP server — access real-time and historical water data from ~8,000 active USGS stream gages and groundwater wells across the US and territories.
- Start with water_list_parameters to discover parameter codes (00060=Discharge, 00065=Gage height); pass its query to search the full USGS parameter-code catalog for codes beyond the common ones (turbidity, nitrate, chlorophyll, suspended sediment)
- Use water_find_sites to find sites by exactly one of bbox, stateCd (2-letter postal code), countyCd (5-digit FIPS code), or huc (watershed code); every row carries lastObservedAt, and observedWithin (an ISO 8601 duration) keeps only sites that reported inside that window — parameterCd and hasDataTypeCd match sites that have ever reported. Include hasDataTypeCd "qw" for discrete water-quality samples
- Use water_get_site_data_catalog to discover a site's parameters, sensors, statistics and UTC bounds. For rows in series, take YYYY-MM-DD from beginDate/endDate for water_get_series, pass statCd only for daily rows, and pass a row's timeSeriesId as methodId to request that exact series (water_get_readings and water_get_series report the same ID as methodId). For lab inventory, select seriesType "sample" and follow nextCursor
- water_get_readings returns the latest ~15-min real-time values for up to 500 sites (the first 100 distinct are read; the rest return in deferredSites to resubmit), one series per sensor (method) when a site measures a parameter more than one way; a sensor that reported nothing in the period still returns with totalValues 0
- water_get_series returns one historical series — daily, instantaneous, field (values measured by hand on a site visit, such as a well's groundwater level), or peak (annual peaks) — most recent records inline; the daily mean by default, with statCd (daily only) and methodId to pick another statistic or sensor from those listed in otherSeries; large ranges spill the complete series to DataCanvas when enabled and capacity permits — inspect the staged table with water_dataframe_describe, then read it with water_dataframe_query; where this server enables it, water_dataframe_drop removes a staged table you no longer need
- water_get_conditions gives the current reading at up to 500 sites (the first 100 distinct are ranked; the rest return in deferredSites) ranked against the full period-of-record percentiles; depth-to-water codes (72019) rank as water levels, so a shallower depth ranks higher
- For flooding, read the NWS category and thresholds on water_get_conditions (00060 or 00065). The percentile alone cannot establish flooding. For published annual exceedance flows, use 00060 on water_get_conditions or water_get_series with seriesType peak
- Groundwater depth (parameter 72019) from a continuous sensor reads through water_get_readings, water_get_series, and water_get_conditions like streamflow; levels measured by hand come from water_get_series with seriesType field
- Use water_get_samples with sites and either a list of parameterCd codes or one characteristicGroup (e.g. "Organics, PFAS"). Keep non-detects, units, activity type and detection limits with the result
- The usgs-water-guide skill (skill://usgs-water-guide/SKILL.md) carries the gates for telling live gages from discontinued ones, reading depth-to-water rankings, picking a site's parameter code, time zones and data lag, and SQL over staged series`,
  skills: 'skills',

  /**
   * No tool calls `ctx.requestInput`, so no handler needs a session to come back to.
   * Declaring the posture in `src/` keeps it with the code rather than only in
   * `.env.example` and the Dockerfile; `MCP_SESSION_MODE` still wins when set.
   */
  sessionMode: 'stateless',

  setup(core) {
    // Parse server config now so an invalid USGS_* value fails startup, not every tool call.
    getServerConfig();
    setCanvas(core.canvas);
  },
});
