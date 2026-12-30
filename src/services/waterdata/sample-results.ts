/**
 * @fileoverview Discrete results from the USGS Samples Data narrow profile, one row per result.
 * @module services/waterdata/sample-results
 */
import { z } from '@cyanheads/mcp-ts-core';
import { ActivityTimeSchema, activityTime, invalidSampleData, sampleCsv } from './sample-csv.js';
import { fetchSampleCsv, type WaterDataRequest } from './water-data-client.js';

/** Samples code service characteristicgroup values and common names for the same groups. */
export const SAMPLE_GROUPS = [
  'Biological',
  'Information',
  'Inorganics, Major, Metals',
  'Inorganics, Major, Non-metals',
  'Inorganics, Minor, Metals',
  'Inorganics, Minor, Non-metals',
  'Microbiological',
  'Nutrient',
  'Organics, Other',
  'Organics, PCBs',
  'Organics, Pesticide',
  'Organics, PFAS',
  'Physical',
  'Population/Community',
  'Radiochemical',
  'Sediment',
  'Stable Isotopes',
  'Toxicity',
] as const;
const groups = new Map<string, string>(SAMPLE_GROUPS.map((group) => [group.toLowerCase(), group]));
for (const [alias, name] of Object.entries({
  pfas: 'Organics, PFAS',
  nutrients: 'Nutrient',
  pcbs: 'Organics, PCBs',
  pesticides: 'Organics, Pesticide',
  pesticide: 'Organics, Pesticide',
}))
  groups.set(alias, name);

/** Group names contain commas. Match the complete name, not comma-separated tokens. */
export function sampleGroup(input: string) {
  return groups.get(
    input
      .trim()
      .toLowerCase()
      .split(',')
      .map((part) => part.trim())
      .join(', '),
  );
}

const text = z.string();
const NarrowRow = ActivityTimeSchema.extend({
  Location_Identifier: text.min(1),
  Activity_ActivityIdentifier: text.min(1),
  Activity_TypeCode: text,
  Activity_Media: text,
  Activity_MediaSubdivision: text,
  Result_ResultDetectionCondition: text,
  Result_Characteristic: text,
  Result_CharacteristicUserSupplied: text,
  Result_CharacteristicGroup: text,
  Result_MethodSpeciation: text,
  Result_SampleFraction: text,
  Result_MeasureIdentifier: text.min(1),
  Result_Measure: text,
  Result_MeasureUnit: text,
  Result_MeasureQualifierCode: text,
  Result_MeasureStatusIdentifier: text,
  Result_MeasureType: text,
  DataQuality_ResultComment: text,
  DetectionLimit_TypeA: text,
  DetectionLimit_MeasureA: text,
  DetectionLimit_MeasureUnitA: text,
  DetectionLimit_TypeB: text,
  DetectionLimit_MeasureB: text,
  DetectionLimit_MeasureUnitB: text,
  ResultAnalyticalMethod_Identifier: text,
  ResultAnalyticalMethod_IdentifierContext: text,
  ResultAnalyticalMethod_Name: text,
  USGSpcode: text,
});
type Narrow = z.infer<typeof NarrowRow>;

function limit(row: Narrow, slot: 'A' | 'B') {
  const type = row[`DetectionLimit_Type${slot}`] || null;
  const value = row[`DetectionLimit_Measure${slot}`] || null;
  const unit = row[`DetectionLimit_MeasureUnit${slot}`] || null;
  return type || value || unit ? { type, value, unit } : null;
}

function result(row: Narrow, siteNumber: string) {
  const limitA = limit(row, 'A');
  const limitB = limit(row, 'B');
  const censor = [limitA, limitB].find((item) => item?.type === 'Censoring Level');
  const detection = row.Result_ResultDetectionCondition || null;
  const value = row.Result_Measure || null;
  const nonDetect = detection === 'Not Detected' && value === null;
  const unit = row.Result_MeasureUnit || (nonDetect ? censor?.unit : null) || null;
  const amount = nonDetect && censor?.value ? `<${censor.value}` : value;
  const displayUnit = nonDetect ? censor?.unit : unit;
  return {
    siteNumber,
    monitoringLocationIdentifier: row.Location_Identifier,
    activityId: row.Activity_ActivityIdentifier,
    resultId: row.Result_MeasureIdentifier,
    dateTime: activityTime(row),
    date: row.Activity_StartDate || null,
    time: row.Activity_StartTime || null,
    timeZone: row.Activity_StartTimeZone || null,
    activityType: row.Activity_TypeCode || null,
    medium: row.Activity_Media || null,
    mediumSubdivision: row.Activity_MediaSubdivision || null,
    parameterCd: row.USGSpcode || null,
    name: row.Result_CharacteristicUserSupplied || null,
    characteristic: row.Result_Characteristic || null,
    characteristicGroup: row.Result_CharacteristicGroup || null,
    fraction: row.Result_SampleFraction || null,
    speciation: row.Result_MethodSpeciation || null,
    value,
    unit,
    detection,
    censoringLevel: censor?.value ?? null,
    displayValue: amount ? `${amount}${displayUnit ? ` ${displayUnit}` : ''}` : detection,
    qualifier: row.Result_MeasureQualifierCode || null,
    status: row.Result_MeasureStatusIdentifier || null,
    measureType: row.Result_MeasureType || null,
    comment: row.DataQuality_ResultComment || null,
    methodId: row.ResultAnalyticalMethod_Identifier || null,
    methodContext: row.ResultAnalyticalMethod_IdentifierContext || null,
    method: row.ResultAnalyticalMethod_Name || null,
    limitA,
    limitB,
  };
}

type SampleQuery = ({ codes: readonly string[] } | { group: string }) & {
  startDate?: string | undefined;
  endDate?: string | undefined;
};

/** Read one filtered download. Verify every result before deriving counts, missing sites or pages. */
export function sampleResults(
  sites: ReadonlyMap<string, string>,
  filters: SampleQuery,
  request: WaterDataRequest,
) {
  const query = new URLSearchParams();
  for (const id of sites.keys()) query.append('monitoringLocationIdentifier', id);
  const codes = 'codes' in filters ? new Set(filters.codes) : undefined;
  if ('group' in filters) query.set('characteristicGroup', filters.group);
  if (codes) for (const code of codes) query.append('usgsPCode', code);
  if (filters.startDate) query.set('activityStartDateLower', filters.startDate);
  if (filters.endDate) query.set('activityStartDateUpper', filters.endDate);
  return fetchSampleCsv(
    'results/narrow',
    query,
    (body) =>
      sampleCsv(body, NarrowRow).map((row) => {
        const number = sites.get(row.Location_Identifier);
        if (
          !number ||
          (codes && !codes.has(row.USGSpcode)) ||
          ('group' in filters && filters.group !== row.Result_CharacteristicGroup) ||
          (filters.startDate && row.Activity_StartDate < filters.startDate) ||
          (filters.endDate && (!row.Activity_StartDate || row.Activity_StartDate > filters.endDate))
        )
          throw invalidSampleData('results outside the requested filters');
        return result(row, number);
      }),
    request,
  );
}
