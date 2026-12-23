import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Ambiente } from '../../sri/constants';
import { ApiKeyResponseDto } from './api-key.dto';

/** Una key revocada figura como tal aunque además haya vencido. */
export enum EstadoApiKey {
  VIGENTE = 'VIGENTE',
  VENCIDA = 'VENCIDA',
  REVOCADA = 'REVOCADA',
}

export class QueryApiKeysDto {
  @ApiPropertyOptional({
    description: 'Texto a buscar en el nombre de la key o del tenant',
    maxLength: 100,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional({ enum: Ambiente })
  @IsOptional()
  @IsEnum(Ambiente)
  ambiente?: Ambiente;

  @ApiPropertyOptional({ enum: EstadoApiKey })
  @IsOptional()
  @IsEnum(EstadoApiKey)
  estado?: EstadoApiKey;

  @ApiPropertyOptional({
    description: 'ID de la última key de la página anterior',
  })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AdminApiKeyResponseDto extends ApiKeyResponseDto {
  @ApiProperty({ enum: EstadoApiKey })
  estado: EstadoApiKey;

  @ApiProperty()
  tenantId: string;

  @ApiProperty()
  tenantNombre: string;
}

export class PaginatedApiKeysResponseDto {
  @ApiProperty({ type: [AdminApiKeyResponseDto] })
  data: AdminApiKeyResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Cursor de la página siguiente; null si no hay más',
  })
  nextCursor: string | null;

  @ApiProperty()
  hasMore: boolean;
}
