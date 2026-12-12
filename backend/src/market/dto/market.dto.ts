import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ProductCondition } from '@prisma/client';

export class ShopDto {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  // Lowercase letters, digits and dashes; taken from the name when missing.
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/, {
    message:
      'Le lien ne peut contenir que des lettres minuscules, des chiffres et des tirets (3 à 40)',
  })
  slug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  tagline?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1500)
  description?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  logoId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  coverId?: string | null;

  @IsString()
  @Matches(/^[A-Za-z]{2}$/)
  country!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  city?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  address?: string | null;

  @IsString()
  @MinLength(6)
  @MaxLength(24)
  whatsapp!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @IsString()
  @Matches(/^@?[A-Za-z0-9._]{2,24}$/, {
    message: 'Nom TikTok invalide',
  })
  tiktok?: string | null;

  // Delivery by Zedeka (Lomé) and the pickup point.
  @IsOptional()
  @IsBoolean()
  zedeka?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  pickupAddress?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber()
  @Min(-90)
  @Max(90)
  pickupLatitude?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber()
  @Min(-180)
  @Max(180)
  pickupLongitude?: number | null;
}

export class VariantDto {
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  name!: string;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(30, { each: true })
  values!: string[];
}

export class MarketProductDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  // FCFA.
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  price!: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  stock?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  categoryId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsEnum(ProductCondition)
  condition?: ProductCondition | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsUUID('4', { each: true })
  images?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants?: VariantDto[];

  @IsOptional()
  @IsBoolean()
  published?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateMarketProductDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  price?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  stock?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  categoryId?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsEnum(ProductCondition)
  condition?: ProductCondition | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsUUID('4', { each: true })
  images?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants?: VariantDto[];

  @IsOptional()
  @IsBoolean()
  published?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export const SORTS = ['recent', 'price_asc', 'price_desc', 'popular'] as const;
export type MarketSort = (typeof SORTS)[number];

export class MarketQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  city?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  min?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  max?: number;

  @IsOptional()
  @IsIn(SORTS)
  sort?: MarketSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;
}

// The buyer's drop-off point for a delivery by Zedeka.
export class OrderDeliveryDto {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(24)
  phone!: string;

  // Quartier and a landmark ("Bè Kpota, près de la pharmacie").
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  address!: string;

  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;
}

export class OrderDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  quantity?: number;

  // "Taille : M, Couleur : noir"
  @IsOptional()
  @IsString()
  @MaxLength(120)
  variant?: string;

  // "Acheter" pressed on a live of the Marché's programme.
  @IsOptional()
  @IsUUID()
  sessionId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => OrderDeliveryDto)
  delivery?: OrderDeliveryDto;
}

export class TrackOrderDto {
  @IsString()
  @Matches(/^[A-Za-z0-9]{7}$/, { message: 'Code de commande invalide' })
  code!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(24)
  phone!: string;
}

export class RemittedDto {
  @IsBoolean()
  paid!: boolean;
}

export class ReportDto {
  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  shopId?: string;

  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class StaffReasonDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class CategoryDto {
  @IsString()
  @Matches(/^[a-z0-9-]{2,40}$/)
  id!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(40)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  emoji?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  position?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateCategoryDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  name?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(8)
  emoji?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  position?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
