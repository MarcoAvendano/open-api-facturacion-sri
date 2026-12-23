import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsByteLength,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { UserRole } from '../../auth/dto/auth.dto';

export class CreateInvitacionDto {
  @ApiProperty({ example: 'persona@empresa.com', maxLength: 255 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'El email no es válido' })
  @MaxLength(255)
  email: string;

  @ApiProperty({ enum: UserRole })
  @IsEnum(UserRole)
  rol: UserRole;

  @ApiPropertyOptional({
    description: 'Tenant activo. Obligatorio para ADMIN y USER',
  })
  @IsOptional()
  @IsUUID()
  tenantId?: string;
}

export class TokenInvitacionDto {
  @ApiProperty({ description: 'El token del enlace de invitación' })
  // 32 bytes en base64url. El mensaje no distingue formato de inexistencia
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'La invitación no es válida' })
  token: string;
}

export class AceptarInvitacionDto extends TokenInvitacionDto {
  @ApiProperty({ minLength: 8, description: 'Hasta 72 bytes en UTF-8' })
  @IsString()
  @MinLength(8, { message: 'La contraseña debe tener al menos 8 caracteres' })
  // bcrypt ignora lo que pasa de 72 bytes
  @IsByteLength(0, 72, { message: 'La contraseña es demasiado larga' })
  password: string;
}

export class InvitacionResponseDto {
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
  expiraAt: Date;

  @ApiProperty()
  createdAt: Date;
}

export class InvitacionCreadaResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty()
  expiraAt: Date;

  @ApiProperty({
    description:
      'Token del enlace. Se muestra solo en esta respuesta y no se puede recuperar',
  })
  token: string;
}

/** Lo que ve la persona invitada antes de crear su cuenta. */
export class InvitacionPublicaResponseDto {
  @ApiProperty()
  email: string;

  @ApiProperty({ enum: UserRole })
  rol: UserRole;

  @ApiProperty({ type: String, nullable: true })
  tenantNombre: string | null;

  @ApiProperty()
  expiraAt: Date;
}
