import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequestWithSession, SessionGuard } from '../auth/session.guard.js';
import {
  ReportCatalogDto,
  ReportDefinitionDto,
  ReportResultDto,
  SaveReportDto,
  SavedReportDto,
} from './dto/report-builder.dto.js';
import { ReportBuilderService } from './report-builder.service.js';

@ApiTags('report-builder')
@Controller('api/report-builder')
@UseGuards(SessionGuard)
export class ReportBuilderController {
  constructor(private readonly builder: ReportBuilderService) {}

  @Get('catalog')
  @ApiOperation({ summary: 'Datenquellen, Felder, Kennzahlen und Filter des Auswertungs-Baukastens.' })
  catalog(): Promise<ReportCatalogDto> {
    return this.builder.catalog();
  }

  @Post('run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Fuehrt eine Auswertung aus.' })
  run(@Body() definition: ReportDefinitionDto): Promise<ReportResultDto> {
    return this.builder.run(definition);
  }
}

@ApiTags('report-builder')
@Controller('api/saved-reports')
@UseGuards(SessionGuard)
export class SavedReportsController {
  constructor(private readonly builder: ReportBuilderService) {}

  @Get()
  @ApiOperation({ summary: 'System-Auswertungen und gespeicherte Auswertungen.' })
  list(@Req() request: RequestWithSession): Promise<SavedReportDto[]> {
    return this.builder.list(request.session!.username);
  }

  @Post()
  @ApiOperation({ summary: 'Speichert eine Auswertung.' })
  create(@Body() dto: SaveReportDto, @Req() request: RequestWithSession): Promise<SavedReportDto> {
    return this.builder.create(dto, request.session!.username);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Aendert eine eigene Auswertung.' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveReportDto,
    @Req() request: RequestWithSession,
  ): Promise<SavedReportDto> {
    return this.builder.update(id, dto, request.session!.username);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Loescht eine eigene Auswertung.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Req() request: RequestWithSession): Promise<{ ok: true }> {
    await this.builder.remove(id, request.session!.username);
    return { ok: true };
  }
}
