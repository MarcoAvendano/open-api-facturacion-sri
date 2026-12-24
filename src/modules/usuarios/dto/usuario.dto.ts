import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { UserRole } from '../../auth/dto/auth.dto';

/** Como `IsOptional`, pero un `null` se rechaza en lugar de ignorarse. */
const IfPresent = () => ValidateIf((_, value) => value !== undefined);

export class QueryUsuariosDto {
  @ApiPropertyOptional({
    description: 'Texto a buscar en el email, sin distinguir mayúsculas',
    maxLength: 100,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: UserRole })
  @IsOptional()
  @IsEnum(UserRole)
  rol?: UserRole;

  @ApiPropertyOptional({ type: Boolean })
  // Boolean('false') es true: la conversión tiene que ser explícita
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsOptional()
  @IsBoolean()
  activo?: boolean;

  @ApiPropertyOptional({ description: 'Solo los usuarios de este tenant' })
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional({
    description: 'ID del último usuario de la página anterior',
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

export class UpdateUsuarioDto {
  @ApiPropertyOptional({ enum: UserRole })
  @IfPresent()
  @IsEnum(UserRole)
  rol?: UserRole;

  @ApiPropertyOptional({
    description:
      'Tenant activo del usuario. Obligatorio para ADMIN y USER si no tiene uno',
  })
  @IfPresent()
  @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional()
  @IfPresent()
  @IsBoolean()
  activo?: boolean;
}

export class UsuarioResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty({ enum: UserRole })
  rol: UserRole;

  @ApiProperty({ type: String, nullable: true })
  tenantId: string | null;

  @ApiProperty({ type: String, nullable: true })
  tenantNombre: string | null;

  @ApiProperty()
  activo: boolean;

  @ApiProperty({ type: Date, nullable: true })
  lastLogin: Date | null;

  @ApiProperty()
  createdAt: Date;
}

export class PaginatedUsuariosResponseDto {
  @ApiProperty({ type: [UsuarioResponseDto] })
  data: UsuarioResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Cursor de la página siguiente; null si no hay más',
  })
  nextCursor: string | null;

  @ApiProperty()
  hasMore: boolean;
}
