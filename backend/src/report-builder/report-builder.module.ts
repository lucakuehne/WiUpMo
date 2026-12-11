import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { SettingsCoreModule } from '../settings/settings-core.module.js';
import { ReportBuilderController, SavedReportsController } from './report-builder.controller.js';
import { ReportBuilderService } from './report-builder.service.js';

@Module({
  imports: [AuthModule, SettingsCoreModule],
  controllers: [ReportBuilderController, SavedReportsController],
  providers: [ReportBuilderService],
})
export class ReportBuilderModule {}
