import {
  DonationStatus,
  EventStatus,
  EvidenceReviewStatus,
  VolunteerApplicationStatus,
} from '@prisma/client';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto.js';

export class OrganizerListQuery extends PaginationDto {
  @IsOptional()
  @IsUUID()
  eventId?: string;
}

export class OrganizerCampaignQuery extends PaginationDto {
  @IsOptional()
  @IsEnum(EventStatus)
  status?: EventStatus;
}

export class OrganizerVolunteerQuery extends OrganizerListQuery {
  @IsOptional()
  @IsEnum(VolunteerApplicationStatus)
  status?: VolunteerApplicationStatus;
}

export class OrganizerDonationQuery extends OrganizerListQuery {
  @IsOptional()
  @IsEnum(DonationStatus)
  status?: DonationStatus;
}

export class OrganizerEvidenceQuery extends OrganizerListQuery {
  @IsOptional()
  @IsEnum(EvidenceReviewStatus)
  status?: EvidenceReviewStatus;
}
