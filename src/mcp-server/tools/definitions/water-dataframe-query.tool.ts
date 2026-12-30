/**
 * @fileoverview Run read-only SQL SELECT queries against water data tables staged on a DataCanvas
 * by water_get_series or water_find_sites. Requires CANVAS_PROVIDER_TYPE=duckdb.
 * @module mcp-server/tools/definitions/water-dataframe-query.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  CanvasIdSchema,
  DUCKDB_ERROR_REASONS,
  type QueryResult,
  SQL_GATE_REASONS,
} from '@cyanheads/mcp-ts-core/canvas';
import { config } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { acquireCanvas } from '@/services/canvas/acquire-canvas.js';
import { getCanvas } from '@/services/canvas/canvas-accessor.js';

/**
 * Rows a query returns at most. Every one renders into content[] beside structuredContent, and at
 * this count a staged series table's eight columns stay near 1 MB on each surface. A deployment's
 * canvas row limit (`CANVAS_DEFAULT_ROW_LIMIT`) below it lowers the cap, since the canvas refuses
 * a larger `rowLimit`.
 */
const ROW_LIMIT = 5_000;
const ROW_LIMIT_TEXT = ROW_LIMIT.toLocaleString('en-US');

/** The cap as every description states it, true whichever of the two limits applies. */
const ROW_CAP_TEXT = `${ROW_LIMIT_TEXT} rows, or this server instance's canvas row limit when that is lower`;

/**
 * The table cell a SQL NULL renders as. Emphasis no encoded value can produce, since the encoder
 * escapes every `*` a value holds: a stored "*null*" renders as `\*null\*`, an empty string as an
 * empty cell.
 */
const NULL_CELL = '*null*';

/**
 * One GFM table cell that a CommonMark parse reads back as `value`: a string as itself, anything
 * else (number, boolean, list, struct, interval) as its JSON. Each line is encoded on its own, and
 * each line break written as its numeric reference, since a table row ends at a literal one.
 */
function tableCell(value: unknown): string {
  if (value === null) return NULL_CELL;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text
    .split(/([\r\n])/)
    .map((part, i) =>
      i % 2 === 0 ? escapeMarkdownInline(part) : part === '\r' ? '&#13;' : '&#10;',
    )
    .join('');
}

/**
 * Canvas rejections of the submitted SQL that this tool reports under its `invalid_sql` contract
 * entry: the gate's own refusals, and the engine-side ones the DuckDB provider raises past it — a
 * statement the engine could not parse, a write or file read it refused, a cast that failed on the
 * staged rows. Each keeps the canvas message and `data.recovery`. Both are written for an MCP
 * caller, and the hint follows the rejection's class (a PIVOT without an IN list, a syntax error,
 * an unknown function, a failed conversion) where the contract's one recovery line cannot; the
 * framework fills that line only when the canvas sends no hint. Reasons absent from this set are
 * handled by their own branch in the catch, or re-thrown untouched.
 */
const INVALID_SQL_REASONS: ReadonlySet<string> = new Set([
  SQL_GATE_REASONS.nonSelectStatement,
  SQL_GATE_REASONS.multiStatement,
  SQL_GATE_REASONS.invalidSql,
  SQL_GATE_REASONS.deniedFunction,
  SQL_GATE_REASONS.deniedFunctionInPlan,
  SQL_GATE_REASONS.planOperatorNotAllowed,
  DUCKDB_ERROR_REASONS.sqlParseError,
  DUCKDB_ERROR_REASONS.sqlReadOnly,
  DUCKDB_ERROR_REASONS.sqlExecutionError,
]);

/**
 * Reason the canvas provider sets when a query names a table that is not staged. Not part of
 * `SQL_GATE_REASONS` — it is raised by the provider's prepare step, ahead of the gate.
 */
const MISSING_TABLE_REASON = 'missing_table';

export const waterDataframeQuery = tool('water_dataframe_query', {
  description: `Run a read-only SQL SELECT against water data tables staged on a DataCanvas by water_get_series or water_find_sites. Workflow: run water_get_series or water_find_sites (get canvas_id + table_name) → water_dataframe_describe (confirm the table and its columns) → water_dataframe_query (SQL analysis), then optionally water_dataframe_drop (when this server enables it) to remove a table you are done with. Only SELECT statements are permitted. Returns at most ${ROW_CAP_TEXT}; a query matching more is capped and the response sets truncated=true, with row_count equal to the cap applied — scope with WHERE/LIMIT, and use SELECT COUNT(*) or water_dataframe_describe to learn the true match count. Requires DataCanvas to be enabled on this server instance. Returns an error if DataCanvas is not available.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({
    canvas_id: CanvasIdSchema.describe(
      'Canvas ID returned by water_get_series or water_find_sites. Identifies the canvas holding the data.',
    ),
    sql: z
      .string()
      .describe(
        'Read-only SELECT statement. Reference the table by the table_name from water_get_series or water_find_sites; columns vary by source table, so run water_dataframe_describe first for the exact schema. Example on an instantaneous series table: SELECT time_utc, value FROM water_series_01646500_00060_iv_20261101_20261108 ORDER BY time_utc DESC LIMIT 10. Write a window relative to now as WHERE CAST(time_utc AS TIMESTAMPTZ) > now() - INTERVAL 6 HOUR.',
      ),
  }),
  output: z.object({
    rows: z
      .array(
        z
          .object({})
          .passthrough()
          .describe(
            'A result row whose keys are the selected column names and values are the corresponding cell values.',
          ),
      )
      .describe(
        `Result rows returned, at most ${ROW_CAP_TEXT}. Column names match the SELECT clause.`,
      ),
    row_count: z
      .number()
      .int()
      .describe(
        `Number of rows returned in the rows array (at most ${ROW_CAP_TEXT}), not the total matched by the query. When truncated is true the cap was reached, so row_count equals the cap applied and undercounts the true total. To get the true match count run SELECT COUNT(*) with the same filter, or call water_dataframe_describe for the full row count of the staged table; page large results with LIMIT/OFFSET.`,
      ),
    truncated: z
      .boolean()
      .describe(
        `True when the query matched more rows than the cap (${ROW_CAP_TEXT}) and the result was capped — rows and row_count then cover only the first row_count matches, and the rest are not in this response. False means rows and row_count are the complete result for this query. When true, narrow the query with WHERE, page with LIMIT/OFFSET, or run SELECT COUNT(*) with the same filter for the true total.`,
      ),
  }),

  errors: [
    {
      reason: 'canvas_disabled',
      code: JsonRpcErrorCode.InvalidRequest,
      when: 'DataCanvas is not enabled on this server instance.',
      recovery:
        'DataCanvas is not available on this server instance; read the data directly instead — water_get_series returns the most recent records inline, and water_find_sites pages its matches with limit/offset.',
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The canvas_id does not exist or has expired.',
      recovery:
        'Re-run the tool that staged the data — water_get_series or water_find_sites — to stage it again and get a fresh canvas_id.',
      thrownBy: 'service',
    },
    {
      reason: 'table_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The SQL names a table that is not staged on this canvas — it may have expired, or was never created.',
      recovery:
        'Call water_dataframe_describe with this canvas_id to list the staged tables, or re-run water_get_series or water_find_sites to stage the data again.',
    },
    {
      reason: 'system_catalog_access',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL reads a database system catalog (information_schema, pg_catalog, sqlite_master, duckdb_*) instead of a staged table.',
      recovery:
        'Query the staged tables directly — call water_dataframe_describe with this canvas_id for their names and columns.',
    },
    {
      reason: 'invalid_sql',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL is not a read-only SELECT, contains disallowed functions, is syntactically invalid, or failed on the staged data (a cast or conversion the engine could not apply).',
      recovery:
        'Use only SELECT statements. Do not use file-reading functions (read_csv, read_parquet, etc.). When the message names a value the engine could not convert, wrap the cast in TRY_CAST or filter those rows out first.',
    },
  ],

  async handler(input, ctx) {
    const canvas = getCanvas();
    if (!canvas) {
      ctx.log.info(
        'DataCanvas not enabled; set CANVAS_PROVIDER_TYPE=duckdb to enable SQL queries over staged series.',
      );
      throw ctx.fail('canvas_disabled', 'DataCanvas is not enabled on this server instance.');
    }

    ctx.log.info('Running dataframe query', { canvas_id: input.canvas_id });

    const instance = await acquireCanvas(canvas, input.canvas_id, ctx);

    let result: QueryResult;
    try {
      result = await instance.query(input.sql, {
        signal: ctx.signal,
        denySystemCatalogs: true,
        // The canvas is built from this same core config, and it refuses a rowLimit above its own.
        rowLimit: Math.min(ROW_LIMIT, config.canvas.defaultRowLimit),
      });
    } catch (err: unknown) {
      if (err instanceof McpError) {
        const reason = err.data?.['reason'];
        if (reason === MISSING_TABLE_REASON) {
          const tableName = err.data?.['tableName'];
          const subject =
            typeof tableName === 'string' ? `Table "${tableName}"` : 'A table named in this query';
          throw ctx.fail(
            'table_not_found',
            `${subject} is not staged on canvas ${input.canvas_id}.`,
            undefined,
            { cause: err },
          );
        }
        if (reason === SQL_GATE_REASONS.systemCatalogAccess) {
          /**
           * The canvas message names the catalog it matched, and a column alias or CTE spelled like
           * an internal metadata view is refused too, so that name is what tells the caller which
           * reference to change. The contract recovery names this server's describe tool.
           */
          throw ctx.fail('system_catalog_access', err.message, undefined, { cause: err });
        }
        if (typeof reason === 'string' && INVALID_SQL_REASONS.has(reason)) {
          // These distinct SQL failures share one tool reason. Make the canvas's specific
          // guidance explicit so the generic invalid_sql contract does not replace it.
          const recovery = err.data?.recovery;
          throw ctx.fail(
            'invalid_sql',
            err.message,
            recovery ? { recovery: { ...recovery } } : undefined,
            { cause: err },
          );
        }
      }
      throw err;
    }

    ctx.log.info('Query complete', { rowCount: result.rowCount, truncated: result.truncated });
    return {
      rows: result.rows,
      row_count: result.rowCount,
      truncated: result.truncated ?? false,
    };
  },

  format(result) {
    // A capped result's row_count is the cap the canvas applied, the server's lower limit included.
    const truncationNote = result.truncated
      ? ` — **truncated** at the ${result.row_count.toLocaleString('en-US')}-row cap; more rows matched. Narrow with WHERE, page with LIMIT/OFFSET, or run SELECT COUNT(*) for the true total.`
      : ' — not truncated';
    const lines = [
      `**${result.row_count} row(s)** (${result.rows.length} returned)${truncationNote}\n`,
    ];
    const firstRow = result.rows[0];
    if (firstRow !== undefined) {
      const headers = Object.keys(firstRow);
      lines.push(`| ${headers.map(tableCell).join(' | ')} |`);
      lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
      for (const row of result.rows) {
        lines.push(`| ${headers.map((h) => tableCell(row[h])).join(' | ')} |`);
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
