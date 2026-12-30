<div align="center">
  <h1>@cyanheads/usgs-water-mcp-server</h1>
  <p><b>Query real-time and historical water data from ~8,000 USGS stream gages and groundwater wells via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools • 2 Resources</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.9.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/usgs-water-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/usgs-water-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/usgs-water-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/usgs-water-mcp-server/releases/latest/download/usgs-water-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22usgs-water-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fusgs-water-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://usgs-water.caseyjhand.com/mcp](https://usgs-water.caseyjhand.com/mcp)

</div>

---

## Overview

Real-time and historical water data from ~8,000 active USGS stream gages and groundwater wells across the US and territories. Find monitoring sites, pull the latest readings or a historical series, and see how today's flow compares with decades of records. Check lab results for a specific analyte or compare a flood with published flows at the same gage.

### Tools

| Tool | Description |
|:-----|:------------|
| `water_list_parameters` | List well-known USGS parameter codes with names, units, and domain (no network call), or search the full ~19,700-code USGS catalog by name or description, a page at a time. |
| `water_find_sites` | Find USGS monitoring sites by bounding box, state, county, or HUC watershed. Filter by site type, parameter availability, and recency; use `qw` for water-quality samples. Match sets over 500 sites spill to DataCanvas. |
| `water_get_readings` | Get the latest instantaneous values (~15 min real-time) for USGS sites: up to 500 numbers accepted, the first 100 distinct read, the rest returned to resubmit. |
| `water_get_series` | Get a time series of daily, instantaneous, field-measurement (hand-measured), or annual-peak values for a site over a date range. Large ranges spill to DataCanvas. |
| `water_get_samples` | Read water-quality results across sites by parameter code or characteristic group, with non-detects, reporting limits, methods and sample types. |
| `water_get_site_data_catalog` | Discover a site's parameters, sensors, statistics, and full UTC record bounds, plus field measurements, annual peaks and a lab sample inventory, with cursor pagination. |
| `water_get_conditions` | Get current hydrologic conditions at up to 500 USGS sites (the first 100 distinct ranked), each reading ranked against the full period-of-record percentile statistics. Includes NWS flood information and published flood-frequency estimates where available. |
| `water_dataframe_describe` | List tables and columns staged on a DataCanvas by `water_get_series` or `water_find_sites`. |
| `water_dataframe_query` | Run a read-only SQL SELECT against the time-series and site tables staged by `water_get_series` and `water_find_sites`. |
| `water_dataframe_drop` | Drop one staged table from a DataCanvas, leaving the canvas and its other tables in place. Opt-in via `WATER_DATAFRAME_DROP_ENABLED`. |

### Resources

| Resource | Description |
|:---|:---|
| `usgs-water://site/{siteId}` | Site metadata: name, coordinates, type, HUC, state, county, drainage area, and altitude |
| `usgs-water://parameters` | Curated well-known parameter codes (the list `water_list_parameters` returns without a query) |

All resource data is also reachable via tools. Use `water_find_sites` for geographic site discovery.

### Skill

| Skill | Description |
|:---|:---|
| `usgs-water-guide` | Gates and workflows for agents calling the tools: telling live gages from discontinued ones, reading depth-to-water rankings (a shallower depth ranks higher), finding the parameter code a site reports, interpreting lab results and flood reports, time zones and data lag, and SQL over staged series |

Ships in `skills/` for plugin installs, the npm package, the Docker image, and the `.mcpb` bundle, and is served over MCP as `skill://usgs-water-guide/SKILL.md`.

## Capability reference

### `water_list_parameters` <sub>tool</sub>

- Without `query`: the curated, built-in list — no network call — of codes like `00060` (Discharge, ft³/s), `00065` (Gage height, ft), and `72019` (Depth to water level, ft), filtered by `group` (`streamflow`, `groundwater`, `temperature`, `meteorological`, `water-quality`, or `all`, the default)
- With `query`: searches the full ~19,700-code USGS catalog by name or description (a bare 5-digit code returns that code), each entry naming its `source` (`curated` or `usgs-catalog`). `query` can't be combined with a `group` other than `all`
- `limit` (1–4,000, default 25) and `offset` window the matches, or the curated list when there is no `query`: `total` counts every match, and `truncated` with `nextOffset` appear while entries remain. An `offset` past the end returns an empty window with a note naming the valid range
- The catalog is fetched on the first query and cached for 24 hours; a failed fetch fails as a retryable `upstream_error`

---

### `water_find_sites` <sub>tool</sub>

- Exactly one geographic scope per call — `bbox` (`"west,south,east,north"`), 2-letter `stateCd`, up to 20 comma-separated 5-digit FIPS `countyCd` codes, or a 2- or 8-digit `huc` — narrowed by `siteType` (`ST`, `GW`, `LK`, `SP`, …), `parameterCd`, `hasDataTypeCd` (`iv` with aliases `uv` and `rt`, `dv`, `gw`, `pk`, `qw` for samples), and `observedWithin` (an ISO 8601 duration). A `stateCd` beside counties it contains is dropped with a notice. A `bbox` has no area cap. Keep longitudes within ±180° and latitudes within ±90°, with south no greater than north. Clip oversized boxes to these bounds before calling. A missing scope, or any other combination of scopes, fails as `missing_major_filter` / `conflicting_major_filters` before any request
- Every row carries `lastObservedAt`, the UTC time of the site's newest observation among the series the filters select (null when it has none, or none with a recorded time; a field measurement or peak counts from its recorded time of day, else from 00:00 UTC on its date), read in bulk. A sample-only `qw` search without a time filter returns null for `lastObservedAt` because the location profile omits times. With `observedWithin`, the search checks individual activity times. `parameterCd` and `hasDataTypeCd` match sites that have ever reported, discontinued ones included; `observedWithin` keeps only sites whose `lastObservedAt` falls inside the window (a site last observed by a field measurement or peak is kept by its date, so its `lastObservedAt` can fall up to a day before the window starts)
- Include `hasDataTypeCd: "qw"` when searching for lab results, for example `{"countyCd":"34021","hasDataTypeCd":"qw","parameterCd":"54117"}` for PFOS in Mercer County, NJ. The default parameter search covers monitoring series.
- `limit` (1–500, default 25) and `offset` page through the match set, with `truncated` and `upstreamTotal` describing what lies outside the window; `siteOutput: expanded` adds state and county FIPS codes, drainage area, and contributing area
- With `CANVAS_PROVIDER_TYPE=duckdb`, a match set over 500 sites also stages in full to a canvas (`canvas_id` / `table_name`) for `water_dataframe_query`; `latitude`, `longitude`, `drainage_area`, `altitude`, and `contributing_area` are `DOUBLE` columns, and `last_observed_at` is the UTC ISO 8601 text the inline rows carry

---

### `water_get_readings` <sub>tool</sub>

- Up to 500 `sites` per call, an optional `parameterCd` filter, and a `period` lookback (ISO 8601, default `PT2H`, at most 1,100 days). The first 100 distinct site numbers are read, in input order; the rest return in `deferredSites` to pass as `sites` in another call. Returns one series per site, parameter, and sensor (`methodId` is the series' time-series ID, the `timeSeriesId` the site data catalog lists; `methodDescription` names the sensor), capped at 100 series per call (kept round-robin across sites) and the 10 most recent records per series, with `totalSeries`, `totalValues`, and `truncated` reporting what the caps held back
- A sensor that reported nothing in the period still returns, with `totalValues: 0`, an all-dormant batch included; read sites with no series at all are named once in `missingSites`, and `no_data_for_parameter` fires only when no site read returns a series and none was deferred
- Every value carries its qualifier codes (`P` provisional, `A` approved, `e` estimated, `R` revised after approval, `Ssn` seasonal, `Dis` discontinued). A qualifier with no code passes through as the upstream word, e.g. `OTHERAGENCY`. Timestamps are site-local with the UTC offset, or UTC (`+00:00`) for a site with no known time zone

---

### `water_get_series` <sub>tool</sub>

- One `site` and `parameterCd` per call over a `startDate`–`endDate` range; `seriesType` is `daily` (one value per day, the default), `instantaneous` (~15 min), `field` (values measured by hand on a site visit, such as a well's groundwater level or a discharge measurement), or `peak` (annual peaks, one per water year). Without DataCanvas the most recent 500 records return inline, with `totalRecords` and `truncated` reporting the rest
- Returns one named series — by default the daily mean when it has measured values and the sensor series with the most records, a tie going to the site's default sensor over a labeled one and then to the series that began first; `statCd` (`00003` mean, `00001` maximum, `00002` minimum; daily only) and `methodId` (a series' time-series ID, 32 hexadecimal characters) select another, and `otherSeries` lists every alternative, empty ones included, with its record count. An instantaneous range of any length is read in full up to today on the site's clock, in 366-day chunks; for a parameter the site lists no series of, only the last 366 days are read, in one request
- If a different daily statistic has more records than the default and values before its first or after its last, the notice gives both counts, both date spans and the alternative’s `statCd` and `methodId`. Counts include no-data rows. Check the dates for gaps. Selecting either code or method explicitly suppresses this comparison
- An empty result fails as `no_data_for_range`, and the message says why: no such site, no series of the parameter, only other series types or statistics (each listed with its dates), dates outside the listed range, or a gap inside it. A recent instantaneous series can have readings beyond the catalog’s listed end. The recovery names that possibility when the daily values lag.
- For annual discharge peaks (`seriesType: "peak"`, `parameterCd: "00060"`), `floodFrequency` gives the published annual exceedance flows for the site, grouped by study. The estimates apply to the series as a whole.
- Field and peak series carry no statistic: `statCd` is null on them, and passing one fails as `stat_cd_for_field_or_peak`. A site can hold one field series per reading type, each with its own `methodId` (a hyphenated UUID), such as staff-gage readings beside the mean gage height of each discharge measurement. A record's `dateTime` is the instant on the site's clock when a time of day was recorded and a bare `YYYY-MM-DD` when not; `unknownDatePart` (`month` or `day`) marks a date USGS filled in to the 1st. Field records add `observingProcedure`, `measurementRated`, and `controlCondition`; peak records add `waterYear` and `peakSince`
- With `CANVAS_PROVIDER_TYPE=duckdb`, a range over 500 records uses a character-limited preview. When it overflows, the complete series stages on a canvas (`canvas_id` / `table_name`). If the pool is full, the preview returns with `truncated=true` and no table. Pass a prior `canvas_id` to reuse an active canvas. The table's column types are declared, not inferred: `value` is `DOUBLE` (NULL for a no-data record), `date_time` the site-local text, and every table but a daily one ends with `time_utc`, the UTC instant as fixed-width text ending in `Z` (NULL on a field or peak record with no recorded time of day), so a window relative to now is `WHERE CAST(time_utc AS TIMESTAMPTZ) > now() - INTERVAL 6 HOUR`. Field and peak tables carry their extra record fields as columns, and table names mark the series type as `dv`, `iv`, `fm` (field), or `pk` (peak)

---

### `water_get_samples` <sub>tool</sub>

- Pass `sites` and either `parameterCd` (a list of USGS codes) or one `characteristicGroup`. The optional `startDate` and `endDate` include both activity dates. Use `nextOffset` as `offset` with the same filters to continue. The first 100 distinct sites are read. Resubmit `deferredSites` separately. `unknownSites` lists unresolved numbers and `noResultSites` lists resolved sites with no matching results.
- For example, `{"sites":["01400640"],"characteristicGroup":"Organics, PFAS","startDate":"2023-02-15","endDate":"2023-02-15"}` returns individual analytes, including PFOS at 9.7 ng/L.
- A non-detect keeps a null value. The filtered lead result at `05116500` on 2024-01-08 (`01049`) reads `<5.00 ug/L`. A measured value can also have a reporting limit. Check the detection condition, fraction, method, unit and activity type before comparing samples.

### `water_get_site_data_catalog` <sub>tool</sub>

- One `site`, optional `parameterCd` and `seriesType`, and `limit` (1–1000; default 100). Reuse the same filters and limit with `nextCursor` until it is null. An unknown site fails as `not_found`; check both `series` and `samples` before concluding that a site has no matching data
- Each `series` row preserves its OGC `timeSeriesId` (a hyphenated UUID on a field row), parameter name/unit, nullable statistic, sensor description, raw computation fields, and full UTC `beginDate`/`endDate`. `Daily` maps to `daily`; `Points` maps to `instantaneous`, whatever its computation (decumulated precipitation included); a field-measurement series maps to `field` and an annual-peak series (computation `Max At Event Time`) to `peak`; other computations, such as a water-year mean or maximum, have null `seriesType`
- `primary` is `true` for a primary series, `false` for a non-primary series and `null` for field rows or unknown status. USGS retains provisional non-primary data for 120 days, so `beginDate` can reflect retention rather than sensor installation
- A field row also carries `readingType` (`ReferencePrimary` for staff-gage readings, `MeanGageHeight`, `Discharge`), one field series per type; `unit`, `computation`, and `computationPeriod` are null on it, and `readingType` is null on other OGC rows. One cursor-paged list runs across the monitoring series, field series and sample summaries
- Use `seriesType: "sample"` to page through lab inventory. The summary provides characteristic names, groups, counts and activity dates. Filter by `parameterCd` for a specific code. Use `water_get_samples` to retrieve the results.
- For `water_get_series`, take YYYY-MM-DD from the bounds, pass `statCd` only for daily rows, and pass a row's `timeSeriesId` as `methodId` to request that exact series. Bounds may contain gaps and lag observations; null bounds remain unknown
- Site identity and metadata share a 45-second deadline including retries. Malformed or rejected continuation cursors fail as `invalid_cursor`; restart without cursor

---

### `water_get_conditions` <sub>tool</sub>

- Up to 500 `sites` and one `parameterCd` (a single `site` works too). The first 100 distinct sites are ranked, in input order; the rest return in `deferredSites` to resubmit. Returns `conditions`, one row per site with a reading in the last two hours, and `missingSites` naming read sites with none; `no_data_for_parameter` fires only when no site read has a reading and none was deferred
- Each row ranks the current instantaneous reading against the period-of-record daily-mean percentiles for its calendar day as a `percentileClass` — `record-high` (≥p95), `above-normal`, `normal`, `below-normal`, `low`, `record-low` (<p05), or `unknown` for a no-data reading — with `percentileLabel` stating the threshold in plain language and `comparisonBasis` noting that the ranking is approximate, not a flood-stage or drought determination
- For discharge (`00060`) and gage height (`00065`), `nwsFlood` reports the National Weather Service category and observation time, stage and flow thresholds, and the highest remaining forecast point when available. Compare quantities in like units. The highest forecast point may occur at the end of the forecast window. `nwsFloodStatus` and `forecastStatus` distinguish missing records (`no_record`) from failed lookups (`unavailable`).
- For discharge, `floodFrequency` lists GageStats estimates by study with annual exceedance probabilities, years of record and published confidence bounds where supplied. An unavailable source (`floodFrequencyStatus: "unavailable"`) leaves the reading and its ranking intact.
- Depth-below-surface codes (`72019`, `30210`, `99019`, `72276`) rank as water levels: a shallower depth ranks higher, `p95` is the day's shallowest depth and `p05` the deepest, `currentValue` stays the depth as measured, and `percentileLabel` and `comparisonBasis` say so
- The calendar day is the reading's own site-local date. When percentiles can't be applied, the reading still returns with `historicalContext: null` and a `historicalContextStatus` of `no_record` (no daily-mean percentiles for the day), `no_matching_day` (the reported sensor's series has an approved record but none for that day), `no_matching_method`, or `unavailable` (the note identifies a failed Daily metadata, normals or intervals read, or inconsistent historical records). On a multi-sensor site, `methodId` and `methodMatched` name the sensor read and whether the percentiles came from its own daily-mean series, paired by time-series ID, an exact time tie between sensors going to the site's default sensor

---

### `water_dataframe_describe` <sub>tool</sub>

- Lists the tables staged on a canvas by `water_get_series` or `water_find_sites`, with each column's name, DuckDB type, and nullability — call it before `water_dataframe_query` or `water_dataframe_drop` to confirm the exact names
- `row_count` is a DuckDB estimate and may differ from the exact count

---

### `water_dataframe_query` <sub>tool</sub>

- A single read-only `SELECT` against the staged tables; other statements, system-catalog access (`information_schema`, `pg_catalog`, `duckdb_*`), engine-setting functions, dynamic SQL, and file references are rejected. `query()` accepts a single SQL string literal, checked under the same restrictions. `json_serialize_plan` and `json_execute_serialized_sql` are refused. For `histogram` or `histogram_values`, use a static table identifier or a string such as `'main.t'`. Write a three-part name as an identifier (`memory.main.t`).
- Returns at most 5,000 rows per query, or the server's `CANVAS_DEFAULT_ROW_LIMIT` when that is lower; `truncated: true` signals more matched — narrow with `WHERE`/`LIMIT`, or run `SELECT COUNT(*)` for the true total
- Every returned row appears in the text result as in `structuredContent`: cells are escaped (`|`, line breaks as `&#10;` / `&#13;`), lists and structs render as JSON, and a SQL NULL renders as `*null*`, distinct from an empty string

---

### `water_dataframe_drop` <sub>tool</sub>

- Removes one staged table by `table_name` (matched case-insensitively) from the canvas named by `canvas_id`; the canvas and its other tables stay, and the response reports the dropped table's `row_count` and the `remaining_tables`
- A name not staged on the canvas fails as `table_not_found` and changes nothing, so a repeated drop is safe
- Opt-in: callable only with `WATER_DATAFRAME_DROP_ENABLED=true`; otherwise it appears on the landing page as a disabled tool and is absent from `tools/list`. Like the other dataframe tools, it needs `CANVAS_PROVIDER_TYPE=duckdb`

---

### `usgs-water://site/{siteId}` <sub>resource</sub>

- Returns `application/json` site metadata: name, coordinates, type, HUC watershed code, state, county, drainage area, and altitude
- Pass `siteId` as a string of 7–15 digits, whichever agency holds the site; a USGS prefix (`USGS-01646500`) is accepted. Seven digits get one leading zero, so `usgs-water://site/1646500` returns the record for `01646500`

---

### `usgs-water://parameters` <sub>resource</sub>

- The curated table of well-known parameter codes as `application/json` — the list `water_list_parameters` returns without a query
- Takes no parameters; a curated subset of the USGS catalog — search the rest with `water_list_parameters` `query`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

USGS Water-specific:

- Reads the USGS Water Data APIs: the OGC collections at `api.waterdata.usgs.gov/ogcapi/v1` (monitoring locations, latest-value and peak collections, continuous and daily observations, time-series metadata, and the parameter-code and statistic-code tables) the Statistics API at `/statistics/v0` for percentiles and the [Samples Data API](https://api.waterdata.usgs.gov/samples-data/docs) for lab results. Flood information comes from [NWS](https://api.water.noaa.gov/nwps/v1/docs/) and [USGS StreamStats](https://streamstats.usgs.gov/ss/). No API key is required; an optional `USGS_API_KEY` raises the rate limit
- Input formats are checked at the edge against what the APIs accept — site numbers, parameter codes, ISO 8601 periods, HUC, FIPS county, state, and bbox each carry a validated pattern advertised in the tool's JSON Schema
- Site inputs take 7–15 digits, alone or after a USGS prefix (`USGS-01646500`, `USGS:01646500`, `USGS 01646500`); a site another agency holds goes in as its digits alone. The tools report each correction once (`USGS-1646500` → `01646500`), including deferred sites. Every spelling counts toward the 500-input limit but identifies one site for lookup, batching and catalog cursors
- Common names for an input are accepted: `siteNumber`, `site_number`, and `siteId` for `site` and `sites`, `state`, `county`, and `hucCd` on `water_find_sites`, and `timeSeriesId` for `methodId`. Sending an alias beside the input it stands for is refused
- Upstream failures are read from the API's own JSON error body and mapped to a typed failure; a 429 returns as `rate_limited` carrying `retryAfter`, and a rejected key names `USGS_API_KEY`. Every tool call shares one 45-second deadline across its requests and retries
- DataCanvas spillover: `water_get_series` (long date ranges) and `water_find_sites` (match sets past the 500-site cap) stage the full result as a DuckDB-backed table, queryable via `water_dataframe_query`; the spillover and the dataframe tools require `CANVAS_PROVIDER_TYPE=duckdb`, and `water_dataframe_drop` also needs `WATER_DATAFRAME_DROP_ENABLED=true`
- No-data readings stay no-data: a reading USGS reports without a value (a seasonal, discontinued, dry, or malfunctioning gage) returns as an empty `value` with qualifiers naming why (`Ssn`, `Dis`, `Dry`, `Eqp`) — never as a magnitude — and stages as `NULL` on a canvas
- Groundwater depth reads through `72019`: a well with a continuous sensor returns values like any other parameter, and `water_get_series` with `seriesType: "field"` reads the levels measured by hand on a site visit

Agent-friendly output:

- Percentile classification: `water_get_conditions` returns a `percentileClass` that describes the water level (a shallower depth ranks higher for depth-to-water codes), paired with a `percentileLabel` that states the threshold in plain language
- `water_get_readings` and `water_get_conditions` keep partial results, list sites they checked without success in `missingSites`, and return sites beyond the first 100 distinct numbers in `deferredSites`. When a ranking is `unavailable`, only affected rows carry the note. Follow its retry advice for transient failures and honor any rate-limit wait
- Truncation signals: every capped response (`water_get_series`, `water_find_sites`, `water_get_readings`) reports its own count and a `truncated` flag, plus `canvas_id` / `table_name` when the rest is retrievable via SQL
- Structured content and rendered text agree — every cap and count a tool applies appears identically in `structuredContent` and in the markdown

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http usgs-water-mcp-server https://usgs-water.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add usgs-water-mcp-server -- npx -y @cyanheads/usgs-water-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "usgs-water-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/usgs-water-mcp-server"]
    }
  }
}
```

DataCanvas is enabled by default for SQL analytics over large result sets; set `CANVAS_PROVIDER_TYPE=none` to return inline previews only. No API key is required; an optional `USGS_API_KEY` raises the rate limit. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `CANVAS_PROVIDER_TYPE` | DataCanvas spillover for large results from `water_get_series` and `water_find_sites`; set to `none` to disable. The portable desktop bundle sets `none`. | `duckdb` |
| `USGS_USER_AGENT` | Custom User-Agent string sent to the USGS Water Data APIs. USGS requests a descriptive User-Agent per their terms. | `usgs-water-mcp-server/0.9.0 (contact: https://github.com/cyanheads/usgs-water-mcp-server)` |
| `USGS_REQUEST_TIMEOUT_MS` | HTTP request timeout in milliseconds for each USGS Water Data API request. Every tool call also has a shared 45-second deadline across its requests and retries. | `30000` |
| `USGS_API_KEY` | Optional api.data.gov key, sent as the `X-Api-Key` header. Keyed requests stop at the original endpoint. Without one, requests share the anonymous per-IP hourly limit (1,000 on the OGC collections); a shared or hosted deployment should set one. | unset |
| `WATER_DATAFRAME_DROP_ENABLED` | Set to `true` to make `water_dataframe_drop` callable. Off, the tool is listed as disabled. Needs `CANVAS_PROVIDER_TYPE=duckdb` to have anything to drop. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode. The server declares `stateless` in code, matching `.env.example` and the Docker runtime; setting this overrides that, and `auto` resolves to `stateful`. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<project-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/usgs-water-mcp-server.git
  cd usgs-water-mcp-server && bun install
  cp .env.example .env   # optional overrides
  ```

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/usgs-water-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/usgs-water-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/usgs-water-mcp-server:latest"]`. To build locally, `docker build -t usgs-water-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools/resources and inits services. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). |
| `src/mcp-server/resources` | Resource definitions (`*.resource.ts`). |
| `src/services/waterdata` | USGS Water Data client (OGC collections, Statistics and Samples APIs, one deadline per tool call), site discovery, the shared site-list batching rule, observations (daily, instantaneous, field-measurement, and peak), percentile statistics, site-series metadata, parameter-code catalog reader (24-hour cache), and curated parameter table. |
| `src/services/flood` | NWS forecasts and thresholds, USGS GageStats studies and flow estimates. |
| `src/services/canvas` | DataCanvas accessor, caller-supplied `canvas_id` resolution, and deterministic table names for DuckDB-backed spillover. |
| `tests/` | Unit and integration tests mirroring `src/`. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools and resources via the barrels in `src/mcp-server/*/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
