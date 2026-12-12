import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { BOOKING_MAX_HOURS, BOOKING_MIN_HOURS } from '../billing';

/** The creator's price of the hour and when they can be booked. */
export class AvailabilityDto {
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  hourlyRate!: number;

  // [{ day: 0-6 (Monday = 0), from: "18:00", to: "22:00" }]; checked in the service.
  @IsArray()
  @ArrayMaxSize(21)
  windows!: unknown[];

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

/** A shop books a creator's live. */
export class BookLiveDto {
  @IsUUID()
  creatorId!: string;

  @IsDateString()
  startsAt!: string;

  @IsInt()
  @Min(BOOKING_MIN_HOURS)
  @Max(BOOKING_MAX_HOURS)
  hours!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(80)
  title!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  productIds?: string[];
}
