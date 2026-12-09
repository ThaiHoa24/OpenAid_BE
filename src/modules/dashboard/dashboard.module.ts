import { Module } from '@nestjs/common';
import { DashboardService } from './dashboard.service.js';
import {
  DashboardController,
  ReportsController,
} from './dashboard.controller.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import {
  OrganizerController,
  OrganizerEventController,
} from './organizer.controller.js';
import { OrganizerService } from './organizer.service.js';

@Module({
  imports: [OrganizationsModule],
  controllers: [
    DashboardController,
    OrganizerController,
    OrganizerEventController,
    ReportsController,
  ],
  providers: [DashboardService, OrganizerService],
  exports: [DashboardService],
})
export class DashboardModule {}
