/**
 * @fileoverview The legend travels with each qualifier item in the advertised tool schemas.
 * @module tests/tools/qualifiers.test
 */

import { describe, expect, it } from 'vitest';
import { waterGetConditions } from '@/mcp-server/tools/definitions/water-get-conditions.tool.js';
import { waterGetReadings } from '@/mcp-server/tools/definitions/water-get-readings.tool.js';
import { waterGetSeries } from '@/mcp-server/tools/definitions/water-get-series.tool.js';

describe('observation qualifiers', () => {
  it.each([
    ['conditions', waterGetConditions.output.shape.conditions.element.shape.qualifiers],
    [
      'readings',
      waterGetReadings.output.shape.readings.element.shape.values.element.shape.qualifiers,
    ],
    ['series', waterGetSeries.output.shape.values.element.shape.qualifiers],
  ] as const)('defines every coded status and qualifier for %s', (_, qualifiers) => {
    const legend = qualifiers.element.description;
    for (const meaning of [
      'A approved',
      'P provisional',
      'e estimated',
      'R revised after approval',
      'Rat rating in development',
      '< less than',
      '> greater than',
      'Ice ice',
      'Bkw backwater',
      'Fld flood',
      'Dry dry',
      'ZFL zero flow',
      'Mnt maintenance',
      'Eqp equipment malfunction',
      'Ssn seasonal',
      'Dis discontinued',
      '*** unavailable',
    ])
      expect(legend).toContain(meaning);
    expect(legend).toContain('first when present');
    expect(legend).toContain('Peaks carry no approval status');
    expect(legend).toContain('verbatim');
  });
});
