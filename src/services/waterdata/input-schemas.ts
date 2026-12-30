/**
 * @fileoverview Zod schemas for the input formats the tools accept, shared by every tool that
 * forwards a value into a USGS Water Data query, so a malformed value is rejected at the edge
 * before any request is sent.
 *
 * Attach tool-specific guidance with `.describe()` at the definition site. The `.regex()`
 * constraints also serialize into each tool's advertised JSON Schema as `pattern`, so a calling
 * model sees the format rule rather than only reading it in prose.
 * @module services/waterdata/input-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';

/**
 * A site number as callers copy it: the bare digits, or the ID the USGS site pages and APIs print
 * (`USGS-01646500`; WaterServices wrote `USGS:01646500`), whitespace around either. Case classes
 * stand in for the `i` flag, which a JSON Schema `pattern` cannot carry. Only the `USGS` prefix is
 * read: another agency's site resolves by its number alone. The supplied spelling is kept so the
 * handler can report the conversion.
 */
export const SiteNumberSchema = z
  .string()
  .regex(
    /^\s*(?:[Uu][Ss][Gg][Ss][-:\s]?\s*)?\d{7,15}\s*$/,
    'Site number must be 7–15 digits, alone or after a USGS prefix (e.g. "01646500" or "USGS-01646500"). Pass a site held by another agency as its digits alone. Use water_find_sites to discover valid site numbers.',
  )
  .describe(
    'USGS site number from water_find_sites (7–15 digits), with or without its USGS- prefix. Seven digits get one leading zero before lookup (1646500 → 01646500).',
  );

/**
 * What results (`siteNumber`), staged tables (`site_number`), and the site resource's URI
 * (`siteId`) call a site number, accepted as `site` by the tools that read one site. Explicit
 * aliases also work when the framework's case-style matching is disabled.
 */
export const SITE_ALIASES = { siteNumber: 'site', site_number: 'site', siteId: 'site' } as const;

/** The same names, singular and plural, accepted as `sites` by the tools that read a list. */
export const SITES_ALIASES = {
  site: 'sites',
  siteNumber: 'sites',
  siteNumbers: 'sites',
  site_number: 'sites',
  site_numbers: 'sites',
  siteId: 'sites',
} as const;

/** Conversion details are absent for callers already using canonical numbers. */
export const SiteNumberNoticeSchema = z
  .string()
  .optional()
  .describe('Site numbers looked up without their USGS prefix or with a leading zero added.');

/** The number to look up. Apply only to validated spellings, whose only digits are the number's. */
export function canonicalSiteNumber(site: string): string {
  return site.replace(/\D+/g, '').padStart(8, '0');
}

/**
 * Report each prefixed or short spelling once with the number looked up, even if a canonical
 * spelling came first. Trimmed whitespace changes no number, so it goes unreported.
 */
export function siteNumberNotice(sites: readonly string[]): string | undefined {
  const unprefixed = new Set<string>();
  const padded = new Set<string>();
  for (const site of sites) {
    const spelling = site.trim().replace(/\s+/g, ' ');
    const canonical = canonicalSiteNumber(spelling);
    if (spelling === canonical) continue;
    (/^\d/.test(spelling) ? padded : unprefixed).add(`${spelling} → ${canonical}`);
  }
  const sentences: string[] = [];
  if (unprefixed.size) sentences.push(`Removed the USGS prefix (${[...unprefixed].join(', ')}).`);
  if (padded.size) sentences.push(`Added a leading zero (${[...padded].join(', ')}).`);
  return sentences.length ? sentences.join(' ') : undefined;
}

/** A single 5-digit USGS parameter code (e.g. "00060"). */
export const ParameterCdSchema = z
  .string()
  .regex(
    /^\d{5}$/,
    'Parameter code must be exactly 5 digits (e.g. "00060"). Use water_list_parameters to discover codes.',
  );

/** One or more 5-digit parameter codes, comma-separated. */
export const ParameterCdListSchema = z
  .string()
  .regex(
    /^\s*\d{5}(?:\s*,\s*\d{5})*\s*$/,
    'Parameter codes must be 5 digits each, comma-separated (e.g. "00060" or "00060, 00065").',
  )
  .overwrite((value) => value.replaceAll(/\s+/g, ''));

/**
 * ISO 8601 duration, sent as a `time` filter that ends now. The OGC collections reject a negative
 * duration ("P-T2H" → 400 "Invalid ISO 8601 duration"), which this pattern excludes by
 * construction.
 */
export const PeriodSchema = z
  .string()
  .regex(
    /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/,
    'Must be an ISO 8601 duration (e.g. "PT2H", "P1D", "P7D"). Negative durations are not supported.',
  );

/**
 * Hydrologic Unit Code: a 2-digit region or an 8-digit subbasin, the two levels the WaterServices
 * filter took. It matches every site whose HUC starts with it, 12-digit HUCs included.
 */
export const HucSchema = z
  .string()
  .regex(
    /^(\d{2}|\d{8})$/,
    'huc must be a 2-digit region (e.g. "02") or an 8-digit subbasin (e.g. "02070008").',
  );

/** FIPS county code(s) — bare 5-digit codes, comma-separated, up to 20 per call. */
export const CountyCdSchema = z
  .string()
  .regex(
    /^\d{5}(,\d{5}){0,19}$/,
    'countyCd must be bare 5-digit FIPS code(s), comma-separated, max 20 (e.g. "51013" or "51059,51061").',
  );

/** 2-letter US state or territory postal code, any case. */
export const StateCdSchema = z
  .string()
  .regex(/^[A-Za-z]{2}$/, 'stateCd must be a 2-letter state or territory postal code (e.g. "VA").');

/**
 * Compare decimal coordinates exactly. Rounding the whole string to a double would accept
 * 90.000000000000001 as 90 and can collapse inverted latitude bounds into equal values.
 */
function greaterDegrees(left: string, right: string): boolean {
  const negative = left.startsWith('-');
  if (negative !== right.startsWith('-')) {
    return !negative && (/[1-9]/.test(left) || /[1-9]/.test(right));
  }
  const [a, fractionA = ''] = left.split('.');
  const [b, fractionB = ''] = right.split('.');
  if (Number(a) !== Number(b)) return Number(a) > Number(b);
  const width = Math.max(fractionA.length, fractionB.length);
  const first = fractionA.padEnd(width, '0');
  const second = fractionB.padEnd(width, '0');
  return negative ? first < second : first > second;
}

/** Longitudes can cross the antimeridian, so only the latitudes must be ordered. */
export const BboxSchema = z
  .string()
  .regex(/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}$/, {
    error:
      'bbox must be 4 comma-separated decimal numbers as "west,south,east,north" (e.g. "-77.5,38.5,-76.5,39.5").',
    abort: true,
  })
  .superRefine((bbox, ctx) => {
    // The syntax check aborts unless all four decimal tokens are present.
    const [west, south, east, north] = bbox.split(',') as [string, string, string, string];
    const problems: string[] = [];
    for (const [axis, value] of Object.entries({ west, south, east, north })) {
      const limit = axis === 'west' || axis === 'east' ? '180' : '90';
      const magnitude = value.replace(/^-/, '');
      if (greaterDegrees(magnitude, limit)) {
        problems.push(`${axis}=${value} is outside [-${limit}, ${limit}]`);
      }
    }
    if (!problems.length && greaterDegrees(south, north)) {
      problems.push(`south=${south} exceeds north=${north}`);
    }
    if (problems.length) {
      ctx.addIssue({
        code: 'custom',
        message: `Use longitude first (west,south,east,north). ${problems.join('. ')}.`,
      });
    }
  });
