import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { returnedRows } from '../common/query-result.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  ReportCatalogDto,
  ReportDefinitionDto,
  ReportResultDto,
  SaveReportDto,
  SavedReportDto,
} from './dto/report-builder.dto.js';
import {
  AGGREGATES,
  FILTER_OPS_BY_TYPE,
  ReportDefinition,
  ReportDefinitionError,
  SettingRef,
  buildReportQuery,
  groupingDepth,
} from './report-query.js';
import { REPORT_SOURCES } from './report-sources.js';
import { SYSTEM_REPORTS } from './system-reports.js';

/** Laenger darf eine Auswertung die Datenbank nicht beschaeftigen. */
const STATEMENT_TIMEOUT = '30s';

/** Feldtypen je Kennzahl fuer den Katalog — dieselbe Tabelle wie beim Bauen. */
const AGGREGATE_TYPES: Record<string, string[]> = {
  count: [],
  countDistinct: ['text', 'number', 'date', 'boolean', 'enum'],
  sum: ['number'],
  avg: ['number'],
  median: ['number'],
  p90: ['number'],
  min: ['number', 'date'],
  max: ['number', 'date'],
  shareTrue: ['boolean'],
};

interface SavedRow {
  id: string;
  name: string;
  description: string | null;
  definition: ReportDefinition;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

/**
 * Der Auswertungs-Baukasten: was sich auswaehlen laesst, eine Auswertung
 * ausfuehren, Auswertungen speichern.
 *
 * Gespeicherte Auswertungen sehen alle; aendern und loeschen darf, wer sie
 * angelegt hat. Die vorbereiteten System-Auswertungen kommen aus dem Code.
 */
@Injectable()
export class ReportBuilderService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: SettingsService,
  ) {}

  async catalog(): Promise<ReportCatalogDto> {
    return {
      sources: REPORT_SOURCES.map((source) => ({
        key: source.key,
        label: source.label,
        description: source.description,
        rowLabel: source.rowLabel,
        fields: source.fields.map(({ key, label, type, unit, hint, options, group }) => ({
          key,
          label,
          type,
          unit,
          hint,
          options,
          group,
        })),
      })),
      aggregateTypes: Object.fromEntries(AGGREGATES.map((a) => [a, AGGREGATE_TYPES[a]])),
      filterOps: FILTER_OPS_BY_TYPE,
      settings: await this.settingValues(),
    };
  }

  async run(definition: ReportDefinitionDto): Promise<ReportResultDto> {
    const built = this.build(definition, await this.settingValues());

    // In einer eigenen Transaktion, damit das Zeitlimit nur hier gilt.
    const rows: Array<Record<string, unknown>> = await this.dataSource.transaction(async (manager) => {
      await manager.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
      try {
        return (await manager.query(built.sql, built.params)) as Array<Record<string, unknown>>;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('statement timeout')) {
          throw new BadRequestException(
            'Die Auswertung dauerte zu lange. Weniger Zeilen, weniger Spalten oder einen Filter wählen.',
          );
        }
        throw error;
      }
    });

    const truncated = rows.length > built.limit;
    const kept = truncated ? rows.slice(0, built.limit) : rows;

    return {
      columns: built.columns.map(({ key, field, label, type, unit, bucket, measure }) => ({
        key,
        field,
        label,
        type,
        unit,
        bucket,
        measure,
      })),
      rows: kept.map((row) =>
        built.columns.map((column) => present(row[column.key], column.type, built.optionLabels.get(column.key))),
      ),
      deviceIds: built.deviceColumn ? kept.map((row) => (row[built.deviceColumn!] as string | null) ?? null) : null,
      levels: built.groupingColumn
        ? kept.map((row) =>
            groupingDepth(Number(row[built.groupingColumn!]), built.columns.filter((c) => !c.measure).length),
          )
        : null,
      hierarchy: built.hierarchy,
      truncated,
    };
  }

  // --- Gespeicherte Auswertungen -------------------------------------------------

  async list(username: string): Promise<SavedReportDto[]> {
    const rows: SavedRow[] = await this.dataSource.query(
      `SELECT id, name, description, definition, created_by, created_at, updated_at
         FROM saved_reports
        ORDER BY lower(name)`,
    );

    return [
      ...SYSTEM_REPORTS.map((report) => ({
        id: report.id,
        name: report.name,
        description: report.description,
        definition: report.definition as ReportDefinitionDto,
        system: true,
        createdBy: null,
        createdAt: null,
        updatedAt: null,
        editable: false,
      })),
      ...rows.map((row) => toView(row, username)),
    ];
  }

  async create(dto: SaveReportDto, username: string): Promise<SavedReportDto> {
    this.build(dto.definition, await this.settingValues());
    const [row] = (await this.dataSource.query(
      `INSERT INTO saved_reports (name, description, definition, created_by)
       VALUES ($1, $2, $3::jsonb, $4)
       RETURNING id, name, description, definition, created_by, created_at, updated_at`,
      [dto.name.trim(), dto.description?.trim() || null, JSON.stringify(dto.definition), username],
    )) as SavedRow[];
    return toView(row, username);
  }

  async update(id: string, dto: SaveReportDto, username: string): Promise<SavedReportDto> {
    await this.requireOwn(id, username);
    this.build(dto.definition, await this.settingValues());
    // UPDATE … RETURNING kommt bei TypeORM als [Zeilen, Anzahl] zurueck.
    const [row] = returnedRows<SavedRow>(
      await this.dataSource.query(
        `UPDATE saved_reports SET name = $2, description = $3, definition = $4::jsonb, updated_at = now()
          WHERE id = $1
          RETURNING id, name, description, definition, created_by, created_at, updated_at`,
        [id, dto.name.trim(), dto.description?.trim() || null, JSON.stringify(dto.definition)],
      ),
    );
    return toView(row, username);
  }

  async remove(id: string, username: string): Promise<void> {
    await this.requireOwn(id, username);
    await this.dataSource.query('DELETE FROM saved_reports WHERE id = $1', [id]);
  }

  private async requireOwn(id: string, username: string): Promise<void> {
    const rows: Array<{ created_by: string }> = await this.dataSource.query(
      'SELECT created_by FROM saved_reports WHERE id = $1',
      [id],
    );
    if (rows.length === 0) throw new NotFoundException('Auswertung nicht gefunden.');
    if (rows[0].created_by !== username) {
      throw new ForbiddenException(`Ändern und löschen kann sie nur, wer sie angelegt hat (${rows[0].created_by}).`);
    }
  }

  private build(definition: ReportDefinition, settings: Record<SettingRef, number>) {
    try {
      return buildReportQuery(definition, settings);
    } catch (error) {
      if (error instanceof ReportDefinitionError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private async settingValues(): Promise<Record<SettingRef, number>> {
    const { staleAgentDays, criticalOpenDays } = await this.settings.getThresholds();
    return { staleAgentDays, criticalOpenDays };
  }
}

function toView(row: SavedRow, username: string): SavedReportDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    definition: row.definition as ReportDefinitionDto,
    system: false,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    editable: row.created_by === username,
  };
}

/** Werte so, wie die Oberflaeche sie zeigt: Zahlen als Zahl, Datum als ISO, Aufzaehlungen als Bezeichnung. */
function present(value: unknown, type: string, labels: Map<string, string> | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (labels && typeof value === 'string') return labels.get(value) ?? value;
  if (type === 'number' && typeof value === 'string') return Number(value);
  if (typeof value === 'bigint') return Number(value);
  return value;
}
