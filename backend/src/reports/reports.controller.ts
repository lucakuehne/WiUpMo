import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SessionGuard } from '../auth/session.guard.js';
import {
  AgentTrendPointDto,
  AgentVersionTrendPointDto,
  UpdateSourceTrendPointDto,
  AgentVersionCountDto,
  MissingAgentDto,
  SummaryDto,
  TrendPointDto,
  MAX_HOURLY_DAYS,
  TrendInterval,
  TrendQueryDto,
  UpdateSourcesReportDto,
} from './dto/reports.dto.js';
import { ReportsService } from './reports.service.js';

@ApiTags('reports')
@Controller('api/reports')
@UseGuards(SessionGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('summary')
  @ApiOperation({ summary: 'Kennzahlen fuer das Dashboard.' })
  summary(): Promise<SummaryDto> {
    return this.reports.summary();
  }

  @Get('update-sources')
  @ApiOperation({ summary: 'Verteilung der Update-Quellen und Quellenwechsel.' })
  updateSources(): Promise<UpdateSourcesReportDto> {
    return this.reports.updateSources();
  }

  @Get('missing-agents')
  @ApiOperation({ summary: 'Im AD bekannte Geraete ohne Agent.' })
  missingAgents(): Promise<MissingAgentDto[]> {
    return this.reports.missingAgents();
  }

  @Get('trend')
  @ApiOperation({ summary: 'Verlauf der offenen Updates ueber die Zeit.' })
  trend(@Query() query: TrendQueryDto): Promise<TrendPointDto[]> {
    return this.reports.trend(query.days, checkedInterval(query));
  }

  @Get('agent-versions')
  @ApiOperation({ summary: 'Verteilung der Agent-Versionen.' })
  agentVersions(): Promise<AgentVersionCountDto[]> {
    return this.reports.agentVersions();
  }

  @Get('agent-trend')
  @ApiOperation({ summary: 'Verlauf der Agent-Abdeckung ueber die Zeit.' })
  agentTrend(@Query() query: TrendQueryDto): Promise<AgentTrendPointDto[]> {
    return this.reports.agentTrend(query.days, checkedInterval(query));
  }

  @Get('agent-version-trend')
  @ApiOperation({ summary: 'Verlauf der Agent-Versionen ueber die Zeit.' })
  agentVersionTrend(@Query() query: TrendQueryDto): Promise<AgentVersionTrendPointDto[]> {
    return this.reports.agentVersionTrend(query.days, checkedInterval(query));
  }

  @Get('update-source-trend')
  @ApiOperation({ summary: 'Verlauf der Update-Quellen ueber die Zeit.' })
  updateSourceTrend(@Query() query: TrendQueryDto): Promise<UpdateSourceTrendPointDto[]> {
    return this.reports.updateSourceTrend(query.days, checkedInterval(query));
  }
}

/** Stuendlich nur fuer kurze Zeitraeume, siehe MAX_HOURLY_DAYS. */
function checkedInterval(query: TrendQueryDto): TrendInterval {
  if (query.interval === 'hour' && query.days > MAX_HOURLY_DAYS) {
    throw new BadRequestException(`Stuendlich geht hoechstens ${MAX_HOURLY_DAYS} Tage zurueck.`);
  }
  return query.interval;
}
