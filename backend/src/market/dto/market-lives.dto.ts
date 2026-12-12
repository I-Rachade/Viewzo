import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ScheduleLiveDto {
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  title!: string;

  @IsDateString()
  startsAt!: string;

  // The shop's TikTok account when missing.
  @IsOptional()
  @IsString()
  @Matches(/^@?[A-Za-z0-9._]{2,24}$/, {
    message: 'Nom d’utilisateur TikTok invalide',
  })
  tiktokUsername?: string;

  // Products put forward; empty means every published product.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  productIds?: string[];

  @IsOptional()
  @IsBoolean()
  public?: boolean;
}

export class LivePublicDto {
  @IsBoolean()
  public!: boolean;
}

export class ProgrammeQueryDto {
  @IsOptional()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string;
}
