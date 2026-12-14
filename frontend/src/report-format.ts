import type {
  ReportAggregate,
  ReportBucket,
  ReportChartType,
  ReportFilterOp,
  ReportResult,
  ReportResultColumn,
  ReportSettingRef,
} from '@/api/types';
import { formatDateTime } from '@/format';

/** Bezeichnungen der Kennzahlen, wie sie im Baukasten zur Wahl stehen. */
export const AGGREGATE_LABELS: Record<ReportAggregate, string> = {
  count: 'Anzahl',
  countDistinct: 'Anzahl verschiedener',
  sum: 'Summe',
  avg: 'Durchschnitt',
  median: 'Median',
  p90: '90-%-Wert',
  min: 'Minimum',
  max: 'Maximum',
  shareTrue: 'Anteil „ja“',
};

export const BUCKET_LABELS: Record<ReportBucket, string> = {
  day: 'je Tag',
  week: 'je Woche',
  month: 'je Monat',
  year: 'je Jahr',
};

export const FILTER_OP_LABELS: Record<ReportFilterOp, string> = {
  eq: 'ist',
  neq: 'ist nicht',
  in: 'ist eines von',
  notIn: 'ist keines von',
  contains: 'enthält',
  notContains: 'enthält nicht',
  gt: 'grösser als',
  gte: 'mindestens',
  lt: 'kleiner als',
  lte: 'höchstens',
  empty: 'ist leer',
  notEmpty: 'ist nicht leer',
  isTrue: 'ja',
  isFalse: 'nein',
  withinDays: 'in den letzten … Tagen',
  olderThanDays: 'länger her als … Tage',
  before: 'vor dem',
  after: 'ab dem',
};

/** Filter, die keinen Wert brauchen. */
export const VALUELESS_OPS: ReportFilterOp[] = ['empty', 'notEmpty', 'isTrue', 'isFalse'];

export const CHART_LABELS: Record<ReportChartType, string> = {
  bar: 'Balken',
  line: 'Linie',
  pie: 'Kreis',
};

export const SETTING_LABELS: Record<ReportSettingRef, string> = {
  staleAgentDays: 'Schwellwert „Kein Check-in seit“',
  criticalOpenDays: 'Schwellwert „Kritisch offen seit“',
};

const NUMBER = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 });

function formatDate(value: string, bucket: ReportBucket | undefined): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  switch (bucket) {
    case 'year':
      return String(date.getFullYear());
    case 'month':
      return date.toLocaleDateString('de-CH', { month: 'long', year: 'numeric' });
    case 'week':
      return `Woche ab ${date.toLocaleDateString('de-CH')}`;
    case 'day':
      return date.toLocaleDateString('de-CH');
    default:
      return formatDateTime(value);
  }
}

/** Ein Wert so, wie ihn Tabelle, Diagramm und Export zeigen. */
export function formatCell(value: unknown, column: ReportResultColumn): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (column.type) {
    case 'number': {
      const number = Number(value);
      if (Number.isNaN(number)) return String(value);
      return column.unit === '%' ? `${NUMBER.format(number)} %` : NUMBER.format(number);
    }
    case 'date':
      return formatDate(String(value), column.bucket);
    case 'boolean':
      return value === true ? 'ja' : value === false ? 'nein' : String(value);
    default:
      return String(value);
  }
}

/** Spaltenkopf mit Einheit, ausser bei Prozent — die stehen am Wert. */
export function columnHeader(column: ReportResultColumn): string {
  return column.unit && column.unit !== '%' ? `${column.label} (${column.unit})` : column.label;
}

/**
 * Die Detailzeilen eines Ergebnisses — bei Gliederung ohne die Zwischensummen.
 */
export function detailRows(result: ReportResult): unknown[][] {
  if (!result.levels) return result.rows;
  const depth = result.columns.filter((c) => !c.measure).length;
  return result.rows.filter((_, i) => result.levels![i] === depth);
}

/**
 * CSV wie der Export der Geräteliste: Semikolon mit `sep=`-Zeile und BOM, damit
 * Excel Spalten und Umlaute erkennt; ein führendes =, +, - oder @ wird
 * entschärft, sonst liest Excel eine Formel.
 */
export function toCsv(result: ReportResult): string {
  const escape = (text: string): string => {
    const guarded = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[";\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
  };
  const header = result.columns.map((column) => escape(columnHeader(column))).join(';');
  // Bei Gliederung die flachen Detailzeilen: In der Tabellenkalkulation lässt sich daraus alles neu gruppieren.
  const lines = detailRows(result).map((row) =>
    row.map((value, index) => (value === null ? '' : escape(formatCell(value, result.columns[index])))).join(';'),
  );
  return `﻿sep=;\r\n${[header, ...lines].join('\r\n')}\r\n`;
}
