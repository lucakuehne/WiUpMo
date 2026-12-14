/**
 * Der Auswertungs-Baukasten: aus der Beschreibung wird SQL — nur ueber Felder
 * der Quelle, Werte immer als Parameter, Unpassendes mit Meldung abgelehnt.
 *
 * Setzt `pnpm build` voraus.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReportDefinitionError, buildReportQuery, groupingDepth } from '../dist/src/report-builder/report-query.js';
import { SYSTEM_REPORTS } from '../dist/src/report-builder/system-reports.js';

const settings = { staleAgentDays: 14, criticalOpenDays: 30 };

test('Liste ohne Kennzahlen: keine Gruppierung, Geraet fuer Verweise dabei', () => {
  const built = buildReportQuery({ source: 'devices', dimensions: [{ field: 'hostname' }], measures: [], filters: [] }, settings);
  assert.doesNotMatch(built.sql, /^GROUP BY/m);
  assert.match(built.sql, /AS "_device"/);
  assert.equal(built.deviceColumn, '_device');
  assert.deepEqual(built.columns.map((c) => [c.key, c.label, c.measure]), [['d0', 'Gerät', false]]);
});

test('Mit Kennzahlen: gruppiert nach den Spalten, Kennzahlen mit Bezeichnung', () => {
  const built = buildReportQuery(
    {
      source: 'devices',
      dimensions: [{ field: 'updateSource' }],
      measures: [{ aggregate: 'count' }, { aggregate: 'median', field: 'patchAgeDays' }, { aggregate: 'shareTrue', field: 'secureBoot' }],
      filters: [],
    },
    settings,
  );
  assert.match(built.sql, /^GROUP BY/m);
  assert.match(built.sql, /percentile_cont\(0\.5\)/);
  assert.equal(built.deviceColumn, null);
  assert.deepEqual(
    built.columns.map((c) => [c.label, c.unit ?? null]),
    [['Update-Quelle', null], ['Anzahl Geräte', null], ['Median Patch-Alter', 'Tage'], ['Anteil Secure Boot', '%']],
  );
  // Aufzaehlungen in ihrer Reihenfolge, nicht alphabetisch — ohne eigene Sortierung nach der ersten Kennzahl.
  assert.match(built.sql, /ORDER BY "m0" DESC/);
});

test('Werte gehen als Parameter, nie in den Text', () => {
  const built = buildReportQuery(
    {
      source: 'devices',
      dimensions: [{ field: 'hostname' }],
      measures: [],
      filters: [
        { field: 'hostname', op: 'contains', value: "x'; DROP TABLE devices; --" },
        { field: 'openUpdates', op: 'gte', value: 3 },
        { field: 'lastSeenAt', op: 'olderThanDays', value: { setting: 'staleAgentDays' } },
      ],
    },
    settings,
  );
  assert.doesNotMatch(built.sql, /DROP TABLE/);
  assert.ok(built.params.includes("x'; DROP TABLE devices; --"));
  assert.ok(built.params.includes(3));
  assert.ok(built.params.includes(14), 'Schwellwert aus den Einstellungen');
});

test('Zeitstufen nur fuer Datumsfelder, Grenze und Sortierung', () => {
  const built = buildReportQuery(
    {
      source: 'installJobs',
      dimensions: [{ field: 'createdAt', bucket: 'month' }],
      measures: [{ aggregate: 'count' }],
      filters: [],
      sort: [{ column: 'd0', dir: 'desc' }, { column: 'x9', dir: 'asc' }],
      limit: 50,
    },
    settings,
  );
  assert.match(built.sql, /date_trunc\('month'/);
  assert.match(built.sql, /LIMIT 51/, 'eine Zeile mehr, um Abschneiden zu erkennen');
  assert.equal(built.columns[0].label, 'Angelegt (Monat)');
  assert.throws(
    () => buildReportQuery({ source: 'devices', dimensions: [{ field: 'hostname', bucket: 'month' }], measures: [], filters: [] }, settings),
    ReportDefinitionError,
  );
});

test('Abgelehnt: unbekannte Quelle, unbekanntes Feld, unpassende Kennzahl und unpassender Filter', () => {
  const base = { dimensions: [{ field: 'hostname' }], measures: [], filters: [] };
  const fails = (definition, pattern) =>
    assert.throws(() => buildReportQuery({ ...base, ...definition }, settings), (error) => {
      assert.ok(error instanceof ReportDefinitionError);
      assert.match(error.message, pattern);
      return true;
    });

  fails({ source: 'gibtsnicht' }, /Datenquelle/);
  fails({ source: 'devices', dimensions: [{ field: 'd.id; --' }] }, /gibt es/);
  fails({ source: 'devices', measures: [{ aggregate: 'sum', field: 'hostname' }] }, /geht nicht mit/);
  fails({ source: 'devices', filters: [{ field: 'hostname', op: 'gt', value: 3 }] }, /passt nicht/);
  fails({ source: 'devices', filters: [{ field: 'openUpdates', op: 'gt', value: 'viele' }] }, /Zahl/);
  fails({ source: 'devices', filters: [{ field: 'updateSource', op: 'in', value: [] }] }, /mindestens einen/);
  fails({ source: 'devices', dimensions: [], measures: [] }, /Mindestens eine/);
});

test('Jede System-Auswertung laesst sich bauen, jeder Parameter kommt im SQL vor', () => {
  for (const report of SYSTEM_REPORTS) {
    const built = buildReportQuery(report.definition, settings);
    // Ein Parameter, der im Text fehlt, hat fuer PostgreSQL keinen Typ: Die Abfrage bricht ab.
    built.params.forEach((_, i) => {
      assert.match(built.sql, new RegExp(`\\$${i + 1}(?!\\d)`), `${report.name}: $${i + 1} fehlt im SQL`);
    });
  }
});

test('Gliederung: Zwischensummen je Ebene per GROUPING SETS, Summen zuerst', () => {
  const definition = {
    source: 'devices',
    dimensions: [{ field: 'manufacturer' }, { field: 'model' }, { field: 'osName' }],
    measures: [{ aggregate: 'count' }],
    filters: [],
    hierarchy: 2,
  };
  const built = buildReportQuery(definition, settings);
  assert.equal(built.hierarchy, 2);
  assert.equal(built.groupingColumn, '_grouping');
  assert.match(built.sql, /GROUP BY GROUPING SETS \(/);
  // Detail, zwei Ebenen, Gesamt.
  assert.match(built.sql, /, \(\)\)\nORDER BY/);
  assert.match(built.sql, /ORDER BY "_grouping" DESC, "m0" DESC/);

  assert.equal(groupingDepth(0, 3), 3);
  assert.equal(groupingDepth(1, 3), 2);
  assert.equal(groupingDepth(3, 3), 1);
  assert.equal(groupingDepth(7, 3), 0);

  const flat = buildReportQuery({ ...definition, hierarchy: 0 }, settings);
  assert.doesNotMatch(flat.sql, /GROUPING/);
  assert.equal(flat.groupingColumn, null);

  assert.throws(() => buildReportQuery({ ...definition, hierarchy: 3 }, settings), ReportDefinitionError);
  assert.throws(() => buildReportQuery({ ...definition, measures: [], hierarchy: 1 }, settings), ReportDefinitionError);
});
