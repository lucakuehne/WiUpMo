import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { RestartJobsModule } from '../restart-jobs/restart-jobs.module.js';
import { SettingsCoreModule } from '../settings/settings-core.module.js';
import { InstallJobsController } from './install-jobs.controller.js';
import { InstallJobsService } from './install-jobs.service.js';
import { InstallationsController } from './installations.controller.js';

@Module({
  // Neustarts: fuer Installationen, die den Neustart danach mitbestellen.
  imports: [AuthModule, SettingsCoreModule, RestartJobsModule],
  controllers: [InstallJobsController, InstallationsController],
  providers: [InstallJobsService],
  // Die Agent-Schnittstelle liefert die Auftraege aus und nimmt die Ergebnisse an.
  exports: [InstallJobsService],
})
export class InstallJobsModule {}
