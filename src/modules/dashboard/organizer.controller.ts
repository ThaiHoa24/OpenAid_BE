import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/index.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import {
  OrganizerCampaignQuery,
  OrganizerDonationQuery,
  OrganizerEvidenceQuery,
  OrganizerListQuery,
  OrganizerVolunteerQuery,
} from './organizer.dto.js';
import { OrganizerService } from './organizer.service.js';

@ApiTags('Organizer')
@ApiBearerAuth('JWT-auth')
@Controller('dashboard/organizations/:organizationId')
export class OrganizerController {
  constructor(private readonly organizer: OrganizerService) {}

  @Get('event-options')
  eventOptions(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ) {
    return this.organizer.eventOptions(actor, organizationId);
  }

  @Get('events')
  events(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrganizerCampaignQuery,
  ) {
    return this.organizer.events(actor, organizationId, query);
  }

  @Get('summary')
  summary(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ) {
    return this.organizer.summary(actor, organizationId);
  }

  @Get('volunteers')
  volunteers(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrganizerVolunteerQuery,
  ) {
    return this.organizer.volunteers(actor, organizationId, query);
  }

  @Get('donations')
  donations(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrganizerDonationQuery,
  ) {
    return this.organizer.donations(actor, organizationId, query);
  }

  @Get('batches')
  batches(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrganizerListQuery,
  ) {
    return this.organizer.batches(actor, organizationId, query);
  }

  @Get('trips')
  trips(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrganizerListQuery,
  ) {
    return this.organizer.trips(actor, organizationId, query);
  }

  @Get('evidence')
  evidence(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() query: OrganizerEvidenceQuery,
  ) {
    return this.organizer.evidence(actor, organizationId, query);
  }
}
