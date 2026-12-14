import { FieldType, ReportField, ReportSource, sourceOf } from './report-sources.js';

/**
 * Eine Auswertung als Beschreibung — und daraus das SQL.
 *
 * Spalten (`dimensions`) ohne Kennzahlen ergeben eine Liste, eine Zeile je
 * Datensatz der Quelle. Mit Kennzahlen (`measures`) werden die Spalten zur
 * Gruppierung: eine Zeile je Kombination, dazu Anzahl, Summe, Durchschnitt …
 *
 * Alle Feldnamen kommen aus der Liste der Quelle, alle Werte gehen als
 * Parameter. Was nicht passt, wird mit einer verstaendlichen Meldung
 * abgelehnt, statt still etwas anderes zu rechnen.
 */

export const AGGREGATES = ['count', 'countDistinct', 'sum', 'avg', 'median', 'p90', 'min', 'max', 'shareTrue'] as const;
export type Aggregate = (typeof AGGREGATES)[number];

export const DATE_BUCKETS = ['day', 'week', 'month', 'year'] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];

export const FILTER_OPS = [
  'eq',
  'neq',
  'in',
  'notIn',
  'contains',
  'notContains',
  'gt',
  'gte',
  'lt',
  'lte',
  'empty',
  'notEmpty',
  'isTrue',
  'isFalse',
  'withinDays',
  'olderThanDays',
  'before',
  'after',
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const CHART_TYPES = ['bar', 'line', 'pie'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** Schwellwerte aus den Einstellungen, die eine Auswertung als Filterwert benutzen kann. */
export const SETTING_REFS = ['staleAgentDays', 'criticalOpenDays'] as const;
export type SettingRef = (typeof SETTING_REFS)[number];

export type FilterValue = string | number | boolean | string[] | { setting: SettingRef } | null;

export interface ReportDimension {
  field: string;
  /** Nur bei Datumsfeldern: auf Tag, Woche, Monat oder Jahr zusammenfassen. */
  bucket?: DateBucket;
  label?: string;
}

export interface ReportMeasure {
  aggregate: Aggregate;
  /** Entfaellt bei `count`: gezaehlt werden die Zeilen. */
  field?: string;
  label?: string;
}

export interface ReportFilter {
  field: string;
  op: FilterOp;
  value?: FilterValue;
}

export interface ReportSort {
  /** `d0`, `d1` … fuer Spalten, `m0`, `m1` … fuer Kennzahlen. */
  column: string;
  dir: 'asc' | 'desc';
}

export interface ReportDefinition {
  source: string;
  dimensions: ReportDimension[];
  measures: ReportMeasure[];
  filters: ReportFilter[];
  sort?: ReportSort[];
  limit?: number;
  chart?: { type: ChartType } | null;
  /**
   * Gliederung: Die ersten so vielen Spalten werden zu aufklappbaren Ebenen
   * mit Zwischensummen (z. B. Hersteller › Modelle). 0 oder fehlend: flach.
   * Nur mit Kennzahlen, und mindestens eine Spalte bleibt fuer die Zeilen.
   */
  hierarchy?: number;
}

export const DEFAULT_LIMIT = 1000;
export const MAX_LIMIT = 10000;

/** Welche Kennzahl fuer welchen Feldtyp taugt. */
const AGGREGATE_TYPES: Record<Aggregate, FieldType[] | 'none'> = {
  count: 'none',
  countDistinct: ['text', 'number', 'date', 'boolean', 'enum'],
  sum: ['number'],
  avg: ['number'],
  median: ['number'],
  p90: ['number'],
  min: ['number', 'date'],
  max: ['number', 'date'],
  shareTrue: ['boolean'],
};

/** Welcher Filter fuer welchen Feldtyp taugt. */
export const FILTER_OPS_BY_TYPE: Record<FieldType, FilterOp[]> = {
  text: ['eq', 'neq', 'in', 'notIn', 'contains', 'notContains', 'empty', 'notEmpty'],
  enum: ['in', 'notIn', 'eq', 'neq', 'empty', 'notEmpty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'empty', 'notEmpty'],
  date: ['withinDays', 'olderThanDays', 'before', 'after', 'empty', 'notEmpty'],
  boolean: ['isTrue', 'isFalse', 'empty', 'notEmpty'],
};

export const AGGREGATE_LABELS: Record<Aggregate, string> = {
  count: 'Anzahl',
  countDistinct: 'Anzahl verschiedener',
  sum: 'Summe',
  avg: 'Durchschnitt',
  median: 'Median',
  p90: '90-%-Wert',
  min: 'Minimum',
  max: 'Maximum',
  shareTrue: 'Anteil',
};

export const BUCKET_LABELS: Record<DateBucket, string> = {
  day: 'Tag',
  week: 'Woche',
  month: 'Monat',
  year: 'Jahr',
};

export class ReportDefinitionError extends Error {}

/** Eine Spalte des Ergebnisses. */
export interface ResultColumn {
  key: string;
  /** Das Feld der Quelle; fehlt bei „Anzahl“. */
  field?: string;
  label: string;
  type: FieldType;
  unit?: string;
  /** Bei Gruppierung nach Datum: die Stufe — fuer die Anzeige. */
  bucket?: DateBucket;
  /** Kennzahl statt Spalte. */
  measure: boolean;
}

export interface BuiltQuery {
  sql: string;
  params: unknown[];
  columns: ResultColumn[];
  /** Je Spalte die Bezeichnungen der Werte, wo es welche gibt. */
  optionLabels: Map<string, Map<string, string>>;
  limit: number;
  /** In der Einzelliste: die Spalte mit der Geraete-Kennung, fuer Verweise. */
  deviceColumn: string | null;
  /** Gliederung: so viele Ebenen; 0 = flach. */
  hierarchy: number;
  /** Bei Gliederung die Spalte mit der Gruppierungs-Maske (GROUPING()). */
  groupingColumn: string | null;
}

/**
 * Aus der Maske von GROUPING(d0 … dn-1) die Ebene: wie viele der ersten
 * Spalten die Zeile gruppiert. n = Detailzeile, 0 = Gesamtsumme.
 */
export function groupingDepth(mask: number, dimensionCount: number): number {
  return dimensionCount - Math.round(Math.log2(Number(mask) + 1));
}

/** Nur fuer Werte aus der Feldliste — nie fuer Eingaben. */
function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

function fieldOf(source: ReportSource, key: string | undefined, what: string): ReportField {
  const field = source.fields.find((f) => f.key === key);
  if (!field) throw new ReportDefinitionError(`${what}: Feld „${key ?? ''}“ gibt es in „${source.label}“ nicht.`);
  return field;
}

/** Ein Wert aus der Beschreibung oder ein Schwellwert aus den Einstellungen. */
function resolve(value: FilterValue | undefined, settings: Record<SettingRef, number>): FilterValue | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'setting' in value) {
    const resolved = settings[value.setting];
    if (resolved === undefined) throw new ReportDefinitionError(`Unbekannter Schwellwert „${value.setting}“.`);
    return resolved;
  }
  return value;
}

function numberValue(value: FilterValue | undefined, label: string): number {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) {
    throw new ReportDefinitionError(`Filter „${label}“: eine Zahl angeben.`);
  }
  return number;
}

function textValue(value: FilterValue | undefined, label: string): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'string' || value === '') throw new ReportDefinitionError(`Filter „${label}“: einen Wert angeben.`);
  return value;
}

function listValue(value: FilterValue | undefined, label: string): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' && value !== '' ? [value] : [];
  if (list.length === 0) throw new ReportDefinitionError(`Filter „${label}“: mindestens einen Wert wählen.`);
  return list.map(String);
}

function filterSql(field: ReportField, op: FilterOp, raw: FilterValue | undefined, params: Params): string {
  const expr = `(${field.sql})`;
  const label = field.label;
  if (!FILTER_OPS_BY_TYPE[field.type].includes(op)) {
    throw new ReportDefinitionError(`Filter „${label}“: „${op}“ passt nicht zu diesem Feld.`);
  }

  switch (op) {
    case 'empty':
      return `${expr} IS NULL`;
    case 'notEmpty':
      return `${expr} IS NOT NULL`;
    case 'isTrue':
      return `${expr} IS TRUE`;
    case 'isFalse':
      return `${expr} IS FALSE`;
    case 'in':
      return `${expr} = ANY(${params.add(listValue(raw, label))}::text[])`;
    case 'notIn':
      return `(${expr} IS NULL OR NOT (${expr} = ANY(${params.add(listValue(raw, label))}::text[])))`;
    case 'contains':
      return `position(lower(${params.add(textValue(raw, label))}) IN lower(${expr})) > 0`;
    case 'notContains':
      return `(${expr} IS NULL OR position(lower(${params.add(textValue(raw, label))}) IN lower(${expr})) = 0)`;
    case 'withinDays':
      return `${expr} >= now() - make_interval(days => ${params.add(Math.trunc(numberValue(raw, label)))}::int)`;
    case 'olderThanDays':
      return `${expr} < now() - make_interval(days => ${params.add(Math.trunc(numberValue(raw, label)))}::int)`;
    case 'before':
    case 'after': {
      const text = textValue(raw, label);
      if (Number.isNaN(Date.parse(text))) throw new ReportDefinitionError(`Filter „${label}“: ein Datum angeben.`);
      return `${expr} ${op === 'before' ? '<' : '>='} ${params.add(text)}::timestamptz`;
    }
    default: {
      const operator = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[op];
      if (field.type === 'number') {
        return `${expr} ${operator} ${params.add(numberValue(raw, label))}::numeric`;
      }
      const value = params.add(textValue(raw, label));
      return op === 'neq' ? `(${expr} IS NULL OR ${expr} <> ${value})` : `${expr} ${operator} ${value}`;
    }
  }
}

function measureSql(source: ReportSource, measure: ReportMeasure): { sql: string; column: Omit<ResultColumn, 'key'> } {
  const allowed = AGGREGATE_TYPES[measure.aggregate];
  if (!allowed) throw new ReportDefinitionError(`Unbekannte Kennzahl „${measure.aggregate}“.`);

  if (allowed === 'none') {
    return {
      sql: 'count(*)',
      column: { label: measure.label || `Anzahl ${source.rowLabel}`, type: 'number', measure: true },
    };
  }

  const field = fieldOf(source, measure.field, AGGREGATE_LABELS[measure.aggregate]);
  if (!allowed.includes(field.type)) {
    throw new ReportDefinitionError(`„${AGGREGATE_LABELS[measure.aggregate]}“ geht nicht mit „${field.label}“.`);
  }

  const expr = `(${field.sql})`;
  const sql = {
    countDistinct: `count(DISTINCT ${expr})`,
    sum: `sum(${expr})`,
    avg: `round(avg(${expr})::numeric, 1)`,
    median: `round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ${expr}))::numeric, 1)`,
    p90: `round((percentile_cont(0.9) WITHIN GROUP (ORDER BY ${expr}))::numeric, 1)`,
    min: `min(${expr})`,
    max: `max(${expr})`,
    shareTrue: `round(100.0 * count(*) FILTER (WHERE ${expr}) / nullif(count(${expr}), 0), 1)`,
  }[measure.aggregate as Exclude<Aggregate, 'count'>];

  const type: FieldType = measure.aggregate === 'min' || measure.aggregate === 'max' ? field.type : 'number';
  const unit =
    measure.aggregate === 'shareTrue'
      ? '%'
      : measure.aggregate === 'countDistinct'
        ? undefined
        : field.unit;

  return {
    sql,
    column: {
      label: measure.label || `${AGGREGATE_LABELS[measure.aggregate]} ${field.label}`,
      type,
      unit,
      measure: true,
    },
  };
}

/**
 * Baut die Abfrage. `settings` liefert die Schwellwerte fuer Filter, die sich
 * auf die Einstellungen beziehen.
 */
export function buildReportQuery(definition: ReportDefinition, settings: Record<SettingRef, number>): BuiltQuery {
  const source = sourceOf(definition.source);
  if (!source) throw new ReportDefinitionError(`Datenquelle „${definition.source}“ gibt es nicht.`);

  const dimensions = definition.dimensions ?? [];
  const measures = definition.measures ?? [];
  if (dimensions.length === 0 && measures.length === 0) {
    throw new ReportDefinitionError('Mindestens eine Spalte oder Kennzahl wählen.');
  }

  const params = new Params();
  const select: string[] = [];
  const groupBy: string[] = [];
  const columns: ResultColumn[] = [];
  const orderExpr = new Map<string, string>();
  const optionLabels = new Map<string, Map<string, string>>();

  dimensions.forEach((dimension, index) => {
    const field = fieldOf(source, dimension.field, 'Spalte');
    const key = `d${index}`;
    let expr = `(${field.sql})`;
    if (dimension.bucket) {
      if (field.type !== 'date') throw new ReportDefinitionError(`„${field.label}“ ist kein Datum.`);
      if (!DATE_BUCKETS.includes(dimension.bucket)) throw new ReportDefinitionError('Unbekannte Zeitstufe.');
      expr = `date_trunc('${dimension.bucket}', ${expr})`;
    }
    select.push(`${expr} AS "${key}"`);
    groupBy.push(expr);
    // Aufzaehlungen in ihrer natuerlichen Reihenfolge, nicht nach dem Alphabet.
    // Die Werte stehen als Literal im Text: Sie kommen aus der Feldliste, nicht
    // von aussen — und als Parameter fehlte ihnen der Typ, sobald nach etwas
    // anderem sortiert wird und sie im SQL gar nicht vorkommen.
    orderExpr.set(
      key,
      field.type === 'enum' && field.options
        ? `array_position(ARRAY[${field.options.map((o) => sqlLiteral(o.value)).join(', ')}]::text[], ${expr})`
        : expr,
    );
    if (field.options) optionLabels.set(key, new Map(field.options.map((o) => [o.value, o.label])));
    columns.push({
      key,
      field: field.key,
      label: dimension.label || (dimension.bucket ? `${field.label} (${BUCKET_LABELS[dimension.bucket]})` : field.label),
      type: field.type,
      unit: field.unit,
      bucket: dimension.bucket,
      measure: false,
    });
  });

  measures.forEach((measure, index) => {
    const key = `m${index}`;
    const { sql, column } = measureSql(source, measure);
    select.push(`${sql} AS "${key}"`);
    orderExpr.set(key, `"${key}"`);
    columns.push({ key, field: measure.field, ...column });
  });

  // In der Einzelliste die Geraete-Kennung mit, damit die Oberflaeche verweisen kann.
  const detail = measures.length === 0;
  const deviceColumn = detail && source.deviceIdSql ? '_device' : null;
  if (deviceColumn) select.push(`${source.deviceIdSql} AS "${deviceColumn}"`);

  const where = (definition.filters ?? []).map((filter) =>
    filterSql(fieldOf(source, filter.field, 'Filter'), filter.op, resolve(filter.value, settings), params),
  );

  const sort = (definition.sort ?? []).filter((s) => orderExpr.has(s.column));
  const order =
    sort.length > 0
      ? sort.map((s) => `${orderExpr.get(s.column)} ${s.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`)
      : detail
        ? [`${orderExpr.get('d0')} ASC NULLS LAST`]
        : measures.length > 0 && dimensions.length > 0
          ? [`"m0" DESC NULLS LAST`]
          : [];

  const hierarchy = Math.trunc(definition.hierarchy ?? 0);
  if (hierarchy !== 0) {
    if (detail) throw new ReportDefinitionError('Eine Gliederung braucht mindestens eine Kennzahl.');
    if (!(hierarchy >= 1 && hierarchy < dimensions.length)) {
      throw new ReportDefinitionError('Gliederung: Unter der letzten Ebene muss mindestens eine Spalte bleiben.');
    }
  }
  // Mit Gliederung rechnet die Datenbank die Zwischensummen selbst (GROUPING
  // SETS) — so stimmen auch Median und „Anzahl verschiedener“, die sich nicht
  // aus den Detailzeilen aufaddieren lassen. Die Summenzeilen kommen zuerst,
  // damit eine abgeschnittene Liste nie eine Summe verliert.
  const groupingColumn = hierarchy > 0 ? '_grouping' : null;
  const groupSets = groupingColumn
    ? [groupBy, ...Array.from({ length: hierarchy + 1 }, (_, i) => groupBy.slice(0, hierarchy - i))]
        .map((set) => `(${set.join(', ')})`)
        .join(', ')
    : null;
  if (groupingColumn) {
    select.push(`GROUPING(${groupBy.join(', ')}) AS "${groupingColumn}"`);
    order.unshift(`"${groupingColumn}" DESC`);
  }

  const limit = Math.min(Math.max(Math.trunc(definition.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);

  const sql = [
    source.ctes.length > 0 ? `WITH ${source.ctes.join(',\n')}` : '',
    `SELECT ${select.join(',\n       ')}`,
    `FROM ${source.from}`,
    where.length > 0 ? `WHERE ${where.join('\n  AND ')}` : '',
    groupSets
      ? `GROUP BY GROUPING SETS (${groupSets})`
      : !detail && groupBy.length > 0
        ? `GROUP BY ${groupBy.join(', ')}`
        : '',
    order.length > 0 ? `ORDER BY ${order.join(', ')}` : '',
    // Eine Zeile mehr: So zeigt sich, dass abgeschnitten wurde.
    `LIMIT ${limit + 1}`,
  ]
    .filter(Boolean)
    .join('\n');

  return { sql, params: params.values, columns, optionLabels, limit, deviceColumn, hierarchy, groupingColumn };
}
