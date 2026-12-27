import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { EstadoCatalogo, OrigenCatalogo } from '../../../database/schema';
import { Recortado, TextoOpcional } from './catalogo.dto';

/** Sin '07': consumidor final nunca es un cliente. */
const TIPOS = ['04', '05', '06', '08'];

const presente = (_: object, value: unknown) => value !== undefined;
const conTexto = (_: object, value: unknown) => value != null;

/** Lo opcional, común al alta y a la edición. */
class DatosContactoDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  @ValidateIf(conTexto)
  @TextoOpcional()
  @IsString()
  @MaxLength(300)
  direccion?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 255 })
  @ValidateIf(conTexto)
  @TextoOpcional()
  @IsString()
  @MaxLength(255)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 20 })
  @ValidateIf(conTexto)
  @TextoOpcional()
  @IsString()
  @MaxLength(20)
  telefono?: string | null;
}

export class UpdateClienteDto extends DatosContactoDto {
  @ApiPropertyOptional({ maxLength: 300 })
  @ValidateIf(presente)
  @Recortado()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  razonSocial?: string;
}

// No extiende la edición: heredaría que sus campos puedan faltar
export class CreateClienteDto extends DatosContactoDto {
  @ApiProperty({ enum: TIPOS })
  @IsIn(TIPOS)
  tipoIdentificacion: string;

  @ApiProperty({ maxLength: 20 })
  @Recortado()
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  identificacion: string;

  @ApiProperty({ maxLength: 300 })
  @Recortado()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  razonSocial: string;
}

export class ClienteDto {
  id: string;
  tipoIdentificacion: string;
  identificacion: string;
  razonSocial: string;
  direccion: string | null;
  email: string | null;
  telefono: string | null;
  estado: EstadoCatalogo;
  origen: OrigenCatalogo;
  createdAt: Date;
  updatedAt: Date;
}
