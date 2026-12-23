/**
 * @fileoverview The site-number rule every site-taking tool and the site resource share: the
 * spellings accepted, the number each one names, the conversions reported, and the cost of
 * refusing a long value.
 * @module tests/services/input-schemas.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  canonicalSiteNumber,
  SiteNumberSchema,
  siteNumberNotice,
} from '@/services/waterdata/input-schemas.js';
import { expectLinear } from '../helpers/linear-time.js';

/** Each accepted spelling and the number it names. */
const ACCEPTED: [string, string][] = [
  ['12113000', '12113000'],
  ['1646500', '01646500'],
  ['301003091202101', '301003091202101'],
  ['USGS-12113000', '12113000'],
  ['usgs-12113000', '12113000'],
  ['Usgs-12113000', '12113000'],
  ['USGS:12113000', '12113000'],
  ['USGS 12113000', '12113000'],
  ['USGS12113000', '12113000'],
  ['USGS-1646500', '01646500'],
  ['USGS-301003091202101', '301003091202101'],
  [' 12113000 ', '12113000'],
  ['\t12113000\n', '12113000'],
  ['  USGS-  1646500  ', '01646500'],
];

const REJECTED = [
  '',
  ' ',
  'USGS-',
  'USGS-123456',
  'USGS-1234567890123456',
  '123456',
  '1234567890123456',
  '1211 3000',
  '12113000-USGS',
  'USGS--12113000',
  'USGS-USGS-12113000',
  'AR008-301003091202101',
  'MO005-364643089212301',
  'SUSGS-12113000',
  '12113000,12101500',
  'USGS-12113000,USGS-12101500',
];

describe('SiteNumberSchema', () => {
  it.each(ACCEPTED)('accepts %j as site %s', (spelling, number) => {
    expect(SiteNumberSchema.parse(spelling)).toBe(spelling);
    expect(canonicalSiteNumber(spelling)).toBe(number);
  });

  it.each(REJECTED)('refuses %j', (value) => {
    expect(SiteNumberSchema.safeParse(value).success).toBe(false);
  });

  it('advertises a pattern that decides every spelling as the schema does, without flags', () => {
    const { pattern } = z.toJSONSchema(SiteNumberSchema) as { pattern: string };
    const advertised = new RegExp(pattern);
    for (const [spelling] of ACCEPTED) expect(advertised.test(spelling), spelling).toBe(true);
    for (const value of REJECTED) expect(advertised.test(value), value).toBe(false);
  });

  it('names the prefixed form and what to send for another agency’s site when it refuses one', () => {
    const message = SiteNumberSchema.safeParse('AR008-301003091202101').error?.issues[0]?.message;
    expect(message).toContain('"USGS-01646500"');
    expect(message).toContain('another agency');
    expect(message).toContain('digits alone');
  });

  const refusedShapes: [string, (chars: number) => string][] = [
    ['one long run of digits', (n) => '1'.repeat(n)],
    ['spaces before a letter', (n) => `${' '.repeat(n)}x`],
    ['a prefix, then spaces, then a letter', (n) => `USGS-${' '.repeat(n)}x`],
    ['a number, then spaces, then a letter', (n) => `012345678901234${' '.repeat(n)}x`],
    ['repeated prefixes', (n) => 'USGS-'.repeat(n / 5)],
    ['one long line ending in a break', (n) => `${'USGS 1'.repeat(n / 6)}\ny`],
    ['line breaks throughout', (n) => `USGS${'  \r\n'.repeat(n / 4)}`],
  ];
  it.each(refusedShapes)('refuses %s in linear time', { timeout: 0 }, (_case, shape) => {
    let accepted = 0;
    expectLinear(
      shape,
      (value) => {
        if (SiteNumberSchema.safeParse(value).success) accepted++;
      },
      50_000,
    );
    expect(accepted).toBe(0);
  });
});

describe('siteNumberNotice', () => {
  it('says nothing for canonical numbers or surrounding whitespace alone', () => {
    expect(siteNumberNotice(['01646500', ' 12113000 ', '301003091202101'])).toBeUndefined();
  });

  it('keeps the padding sentence for a short number', () => {
    expect(siteNumberNotice(['1646500', ' 1646500 '])).toBe(
      'Added a leading zero (1646500 → 01646500).',
    );
  });

  it('reports a removed prefix as typed, with the number looked up', () => {
    expect(siteNumberNotice(['USGS-12113000'])).toBe(
      'Removed the USGS prefix (USGS-12113000 → 12113000).',
    );
    expect(siteNumberNotice(['usgs:1646500'])).toBe(
      'Removed the USGS prefix (usgs:1646500 → 01646500).',
    );
  });

  it('reports both conversions once each across a mixed list', () => {
    expect(
      siteNumberNotice([
        '1646500',
        'USGS-1646500',
        ' USGS-1646500 ',
        'USGS \n 12113000',
        '01646500',
        '1646500',
      ]),
    ).toBe(
      'Removed the USGS prefix (USGS-1646500 → 01646500, USGS 12113000 → 12113000). Added a leading zero (1646500 → 01646500).',
    );
  });
});
