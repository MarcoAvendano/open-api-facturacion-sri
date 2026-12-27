import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { EstadoCatalogo, OrigenCatalogo } from '../../../database/schema';
import { Recortado, TextoOpcional } from '../../clientes/dto/catalogo.dto';

const presente = (_: object, value: unknown) => value !== undefined;
const conTexto = (_: object, value: unknown) => value != null;

/** Lo opcional, común al alta y a la edición. */
class OpcionalesProductoDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 25 })
  @ValidateIf(conTexto)
  @TextoOpcional()
  @IsString()
  @MaxLength(25)
  codigoAuxiliar?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Código de porcentaje del IVA: '4' es 15%, '0' es 0%",
  })
  @ValidateIf(conTexto)
  @TextoOpcional()
  @IsString()
  @MaxLength(4)
  codigoPorcentajeIva?: string | null;
}

export class UpdateProductoDto extends OpcionalesProductoDto {
  @ApiPropertyOptional({ maxLength: 300 })
  @ValidateIf(presente)
  @Recortado()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  nombre?: string;

  @ApiPropertyOptional({ description: 'Precio sin IVA' })
  @ValidateIf(presente)
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(999999999999)
  precio?: number;
}

// No extiende la edición: heredaría que sus campos puedan faltar
export class CreateProductoDto extends OpcionalesProductoDto {
  @ApiProperty({ maxLength: 25 })
  @Recortado()
  @IsString()
  @IsNotEmpty()
  @MaxLength(25)
  codigo: string;

  @ApiProperty({ maxLength: 300 })
  @Recortado()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  nombre: string;

  @ApiProperty({ description: 'Precio sin IVA' })
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(999999999999)
  precio: number;
}

export class ProductoDto {
  id: string;
  codigo: string;
  codigoAuxiliar: string | null;
  nombre: string;
  precio: number;
  codigoPorcentajeIva: string | null;
  estado: EstadoCatalogo;
  origen: OrigenCatalogo;
  createdAt: Date;
  updatedAt: Date;
}
