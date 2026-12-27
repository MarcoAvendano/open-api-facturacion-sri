import { applyDecorators, ForbiddenException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import type { EstadoCatalogo, OrigenCatalogo } from '../../../database/schema';

export const ESTADOS: EstadoCatalogo[] = ['ACTIVO', 'INACTIVO'];
export const ORIGENES: OrigenCatalogo[] = ['PORTAL', 'API'];

/** Recorta el texto; lo que no es texto lo rechaza el validador. */
export const Recortado = () =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() : value,
    ),
  );

/** Texto opcional: vacío o `null` borra el dato. */
export const TextoOpcional = () =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() || null : value,
    ),
  );

/** El tenant sale del JWT, nunca de la petición. */
export function exigirTenant(tenantId: string | null | undefined): string {
  if (!tenantId) {
    throw new ForbiddenException('El catálogo requiere pertenecer a un tenant');
  }
  return tenantId;
}

export class QueryCatalogoDto {
  @ApiPropertyOptional({ description: 'Texto a buscar' })
  @IsOptional()
  @Recortado()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ enum: ESTADOS, default: 'ACTIVO' })
  @IsOptional()
  @IsIn(ESTADOS)
  estado?: EstadoCatalogo;

  @ApiPropertyOptional({ enum: ORIGENES })
  @IsOptional()
  @IsIn(ORIGENES)
  origen?: OrigenCatalogo;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page?: number;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export function paginar<T>(
  data: T[],
  total: number,
  { page = 1, limit = 20 }: QueryCatalogoDto,
) {
  return {
    data,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
  };
}
