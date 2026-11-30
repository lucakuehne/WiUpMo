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
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { SessionGuard } from '../auth/session.guard.js';
import { DevicesService } from './devices.service.js';
import {
  ArchiveDeviceDto,
  DeviceDetailDto,
  DeviceLogonUserDto,
  TimelineDto,
  TimelineQueryDto,
} from './dto/device-detail.dto.js';
import {
  DeviceBulkDeleteResultDto,
  DeviceListDto,
  DeviceOuDto,
  DeviceOuQueryDto,
  DeviceQueryDto,
  DeviceSelectionDto,
} from './dto/device-query.dto.js';

@ApiTags('devices')
@Controller('api/devices')
@UseGuards(SessionGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @ApiOperation({ summary: 'Geraeteliste mit Filter, Sortierung und Seiten.' })
  list(@Query() query: DeviceQueryDto): Promise<DeviceListDto> {
    return this.devices.list(query);
  }

  /**
   * Muss vor `:id` stehen — sonst faengt die Detailroute den Pfad ab und der
   * UUID-Filter weist "export" als ungueltige Kennung zurueck.
   */
  @Get('export')
  @ApiOperation({ summary: 'Die gefilterte Geraeteliste als CSV.' })
  async export(@Query() query: DeviceQueryDto, @Res() response: Response): Promise<void> {
    sendCsv(response, await this.devices.exportCsv(query));
  }

  @Post('export')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Die ausgewaehlten Geraete als CSV.' })
  async exportSelection(@Body() dto: DeviceSelectionDto, @Res() response: Response): Promise<void> {
    sendCsv(response, await this.devices.exportCsv(new DeviceQueryDto(), dto.ids));
  }

  /** Mehrere auf einmal; nur archivierte werden geloescht, aktive uebergangen. */
  @Post('delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Loescht die archivierten Geraete einer Auswahl endgueltig.' })
  removeMany(@Body() dto: DeviceSelectionDto): Promise<DeviceBulkDeleteResultDto> {
    return this.devices.removeMany(dto.ids);
  }

  /** Ebenfalls vor `:id` — aus demselben Grund wie `export`. */
  @Get('organizational-units')
  @ApiOperation({ summary: 'Organisationseinheiten mit Geraeten, fuer die Navigation.' })
  organizationalUnits(@Query() query: DeviceOuQueryDto): Promise<DeviceOuDto[]> {
    return this.devices.organizationalUnits(query.status);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Gerät mit aktuellen Update-Zustaenden und Check-in-Historie.' })
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<DeviceDetailDto> {
    return this.devices.detail(id);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archiviert ein Geraet. Daten bleiben erhalten.' })
  archive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ArchiveDeviceDto,
  ): Promise<DeviceDetailDto> {
    return this.devices.setArchived(id, true, dto.reason ?? 'Von Hand archiviert.');
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Hebt die Archivierung auf.' })
  restore(@Param('id', ParseUUIDPipe) id: string): Promise<DeviceDetailDto> {
    return this.devices.setArchived(id, false, null);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Loescht ein archiviertes Geraet endgueltig, samt Historie.' })
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<{ ok: true }> {
    await this.devices.remove(id);
    return { ok: true };
  }

  @Get(':id/timeline')
  @ApiOperation({ summary: 'Zeitreihe der Update-Ereignisse eines Geraets.' })
  timeline(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: TimelineQueryDto,
  ): Promise<TimelineDto> {
    return this.devices.timeline(id, query);
  }

  @Get(':id/logons')
  @ApiOperation({ summary: 'Wer sich am Geraet angemeldet hat, je Konto mit Verlauf (Agent ab 0.11.0).' })
  logons(@Param('id', ParseUUIDPipe) id: string): Promise<DeviceLogonUserDto[]> {
    return this.devices.logons(id);
  }
}

function sendCsv(response: Response, csv: string): void {
  const stamp = new Date().toISOString().slice(0, 10);

  response
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="geraete-${stamp}.csv"`)
    .send(csv);
}
