import { Inject, Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { DB } from '../../common/db/db.tokens';
import type { Db } from '../../common/db/db.types';
import { inTransaction } from '../../common/db/transaction';
import { IdentityModule } from '../identity';
import { syncSystemRolePositions } from './reference-data';
import { DirectoryController } from './controllers/directory.controller';
import { PositionsController } from './controllers/positions.controller';
import { EngagementController } from './controllers/engagement.controller';
import { AttendanceController, HrSetupController } from './controllers/hr.controller';
import { PhotoPunchesController } from './controllers/photo-punches.controller';
import { RosterController } from './controllers/roster.controller';
import { WorkforceController } from './controllers/workforce.controller';
import { AttendanceService } from './services/attendance.service';
import { DirectoryService } from './services/directory.service';
import { EngagementService } from './services/engagement.service';
import { HrExportsService } from './services/hr-exports.service';
import { HrSettingsService } from './services/hr-settings.service';
import { HrInsightsService } from './services/insights.service';
import { PhotoPunchesService } from './services/photo-punches.service';
import { HrReportsService } from './services/reports.service';
import { RequestsService } from './services/requests.service';
import { RosterService } from './services/roster.service';
import { ShiftSwapsService } from './services/swaps.service';
import { PositionsService } from './services/positions.service';
import { WorkforceService } from './services/workforce.service';
import { WorkSitesService } from './services/work-sites.service';

/**
 * HR (docs/modules/hr.md, ADR-0131): attendance from the staff app — the work sites, the company
 * schedule and each employee's terms, the punches and what the dashboard makes of them. Depends on
 * identity alone; nobody imports it.
 */
@Module({
  imports: [IdentityModule],
  providers: [
    WorkSitesService,
    HrSettingsService,
    AttendanceService,
    WorkforceService,
    PositionsService,
    RequestsService,
    HrReportsService,
  ],
  exports: [
    WorkSitesService,
    HrSettingsService,
    AttendanceService,
    WorkforceService,
    PositionsService,
    RequestsService,
    HrReportsService,
  ],
})
export class HrModule {}

/** Gives every system role its position before the api serves requests (ADR-0275). */
@Injectable()
export class HrBootstrap implements OnApplicationBootstrap {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationBootstrap(): Promise<void> {
    await inTransaction(this.db, (tx) => syncSystemRolePositions(tx));
  }
}

/** The HTTP side of hr (api only). */
@Module({
  imports: [HrModule, IdentityModule],
  controllers: [
    HrSetupController,
    AttendanceController,
    PhotoPunchesController,
    WorkforceController,
    RosterController,
    PositionsController,
    EngagementController,
    DirectoryController,
  ],
  providers: [
    HrExportsService,
    EngagementService,
    HrInsightsService,
    DirectoryService,
    PhotoPunchesService,
    RosterService,
    ShiftSwapsService,
    HrBootstrap,
  ],
})
export class HrHttpModule {}
