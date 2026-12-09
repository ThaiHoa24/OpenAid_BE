import {
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { DistributionPointStatus } from '../../../common/enums/index.js';

export class CreateDistributionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tripBatchId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  distributionPointId!: string;

  @ApiProperty({ minimum: 0.001 })
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  distributedQuantity!: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  beneficiaryCount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class DistributionItemDto extends OmitType(CreateDistributionDto, [
  'distributionPointId',
] as const) {}

export class DistributionEvidenceDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  imageUrl!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  caption?: string;

  @ApiProperty({ enum: [true] })
  @Equals(true)
  privacyConfirmed!: boolean;
}

export class CreateDistributionsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  distributionPointId!: string;

  @ApiProperty({ type: [DistributionItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique((item: DistributionItemDto | null) => item?.tripBatchId)
  @ValidateNested({ each: true })
  @Type(() => DistributionItemDto)
  items!: DistributionItemDto[];

  @ApiProperty({ type: DistributionEvidenceDto })
  @ValidateNested()
  @Type(() => DistributionEvidenceDto)
  @IsObject()
  evidence!: DistributionEvidenceDto;
}

export class UpdateDistributionPointDto {
  @ApiProperty({ enum: DistributionPointStatus })
  @IsEnum(DistributionPointStatus)
  status!: DistributionPointStatus;

  @ApiPropertyOptional({
    description: 'Required by the use case when skipping a point.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  skippedReason?: string;
}
