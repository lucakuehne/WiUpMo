import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  AGGREGATES,
  Aggregate,
  CHART_TYPES,
  ChartType,
  DATE_BUCKETS,
  DateBucket,
  FILTER_OPS,
  FilterOp,
  FilterValue,
  MAX_LIMIT,
} from '../report-query.js';

// --- Beschreibung einer Auswertung ------------------------------------------------

export class ReportDimensionDto {
  @IsString()
  @MaxLength(64)
  field: string;

  @IsIn(DATE_BUCKETS)
  @IsOptional()
  bucket?: DateBucket;

  @IsString()
  @MaxLength(120)
  @IsOptional()
  label?: string;
}

export class ReportMeasureDto {
  @IsIn(AGGREGATES)
  aggregate: Aggregate;

  @IsString()
  @MaxLength(64)
  @IsOptional()
  field?: string;

  @IsString()
  @MaxLength(120)
  @IsOptional()
  label?: string;
}

export class ReportFilterDto {
  @IsString()
  @MaxLength(64)
  field: string;

  @IsIn(FILTER_OPS)
  op: FilterOp;

  /**
   * Text, Zahl, Wahrheitswert, Liste von Texten oder `{ setting: … }` fuer
   * einen Schwellwert aus den Einstellungen. Geprueft wird beim Bauen der
   * Abfrage, passend zum Feld.
   */
  @ApiProperty({ required: false, nullable: true })
  @Allow()
  value?: FilterValue;
}

export class ReportSortDto {
  /** `d0` … fuer Spalten, `m0` … fuer Kennzahlen. */
  @Matches(/^[dm]\d{1,2}$/)
  column: string;

  @IsIn(['asc', 'desc'])
  dir: 'asc' | 'desc';
}

export class ReportChartDto {
  @IsIn(CHART_TYPES)
  type: ChartType;
}

export class ReportDefinitionDto {
  @IsString()
  @MaxLength(64)
  source: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportDimensionDto)
  @ArrayMaxSize(20)
  dimensions: ReportDimensionDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportMeasureDto)
  @ArrayMaxSize(20)
  measures: ReportMeasureDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportFilterDto)
  @ArrayMaxSize(30)
  filters: ReportFilterDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReportSortDto)
  @ArrayMaxSize(5)
  @IsOptional()
  sort?: ReportSortDto[];

  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  @IsOptional()
  limit?: number;

  @ValidateNested()
  @Type(() => ReportChartDto)
  @IsOptional()
  @ApiProperty({ type: () => ReportChartDto, nullable: true, required: false })
  chart?: ReportChartDto | null;

  /** Gliederung: die ersten so vielen Spalten als aufklappbare Ebenen; 0 = flach. */
  @IsInt()
  @Min(0)
  @Max(19)
  @IsOptional()
  hierarchy?: number;
}

// --- Ergebnis --------------------------------------------------------------------

export class ReportResultColumnDto {
  key: string;
  /** Das Feld der Quelle; fehlt bei „Anzahl“. */
  field?: string;
  label: string;
  @ApiProperty({ enum: ['text', 'number', 'date', 'boolean', 'enum'] })
  type: string;
  unit?: string;
  @ApiProperty({ enum: DATE_BUCKETS, required: false })
  bucket?: DateBucket;
  /** Kennzahl statt Spalte. */
  measure: boolean;
}

export class ReportResultDto {
  columns: ReportResultColumnDto[];

  /** Eine Zeile je Ergebnis, die Werte in der Reihenfolge der Spalten. Aufzaehlungen schon als Bezeichnung. */
  @ApiProperty({ type: 'array', items: { type: 'array', items: {} } })
  rows: unknown[][];

  /** In der Einzelliste je Zeile das Geraet, fuer Verweise; sonst `null`. */
  @ApiProperty({ type: [String], nullable: true })
  deviceIds: Array<string | null> | null;

  /**
   * Bei Gliederung je Zeile die Ebene: wie viele der ersten Spalten gruppiert
   * sind (0 = Gesamt, Anzahl Spalten = Detailzeile); sonst `null`.
   */
  @ApiProperty({ type: [Number], nullable: true })
  levels: number[] | null;

  /** Gliederung: so viele Ebenen; 0 = flach. */
  hierarchy: number;

  /** Mehr Zeilen, als die Grenze zulaesst. */
  truncated: boolean;
}

// --- Was sich auswaehlen laesst --------------------------------------------------

export class ReportFieldOptionDto {
  value: string;
  label: string;
}

export class ReportFieldDto {
  key: string;
  label: string;
  @ApiProperty({ enum: ['text', 'number', 'date', 'boolean', 'enum'] })
  type: string;
  unit?: string;
  hint?: string;
  options?: ReportFieldOptionDto[];
  /** Ueberschrift im Auswahlfeld. */
  group?: string;
}

export class ReportSourceDto {
  key: string;
  label: string;
  description: string;
  rowLabel: string;
  fields: ReportFieldDto[];
}

export class ReportCatalogDto {
  sources: ReportSourceDto[];
  /** Je Kennzahl die Feldtypen, fuer die sie taugt; leer bei „Anzahl“, die kein Feld braucht. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } })
  aggregateTypes: Record<string, string[]>;
  /** Je Feldtyp die passenden Filter. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } })
  filterOps: Record<string, string[]>;
  /** Schwellwerte aus den Einstellungen, auf die sich ein Filter beziehen kann, mit ihrem Wert. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  settings: Record<string, number>;
}

// --- Gespeicherte Auswertungen ------------------------------------------------

export class SaveReportDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @IsString()
  @MaxLength(1000)
  @IsOptional()
  description?: string;

  @ValidateNested()
  @Type(() => ReportDefinitionDto)
  definition: ReportDefinitionDto;
}

export class SavedReportDto {
  /** Bei System-Auswertungen `system:…`, sonst eine UUID. */
  id: string;
  name: string;
  description: string | null;
  definition: ReportDefinitionDto;
  /** Vorbereitet, im Code: nicht zu aendern, nur als Kopie zu speichern. */
  system: boolean;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** Ob der angemeldete Benutzer sie aendern und loeschen darf. */
  editable: boolean;
}
