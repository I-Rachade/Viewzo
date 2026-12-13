import { ProfileType } from '@prisma/client';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsPassword } from './password.decorator';

export class RegisterCompleteDto {
  @IsString()
  ticket!: string;

  // Left out only after a Google check, which needs no password.
  @IsOptional()
  @IsPassword()
  password?: string;

  // The starting role; the other one can be added later in the profile.
  @IsIn([ProfileType.CREATOR, ProfileType.ADVERTISER])
  role!: ProfileType;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  firstName?: string;

  // Required for email sign-ups; a phone number carries its own country.
  @IsOptional()
  @Matches(/^[A-Z]{2}$/)
  country?: string;

  // Typed at a phone sign-up; kept to confirm later in the profile.
  @IsOptional()
  @IsEmail({}, { message: 'Adresse e-mail invalide' })
  @MaxLength(254)
  email?: string;
}
