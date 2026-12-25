import {
  IsString,
  IsOptional,
  IsArray,
  ValidateNested,
  Matches,
  IsEnum,
  IsNumber,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  EmisorDto,
  CompradorDto,
  DetalleFacturaDto,
  PagoDto,
  CampoAdicionalDto,
} from './common.dto';
import { ReferenciaExterna } from './referencia-externa';
import { Ambiente, TipoEmision } from '../constants';

export class CreateFacturaDto {
  @ReferenciaExterna()
  referenciaExterna?: string;

  @ApiPropertyOptional({
    description:
      'Ambiente SRI: 1 pruebas, 2 producción. Por defecto, el de la API key o, sin key, el del emisor',
    enum: Ambiente,
  })
  @IsOptional()
  @IsEnum(Ambiente)
  ambiente?: Ambiente;

  @ApiPropertyOptional({
    description: 'Tipo de emisión',
    enum: TipoEmision,
    default: TipoEmision.NORMAL,
  })
  @IsOptional()
  @IsEnum(TipoEmision)
  tipoEmision?: TipoEmision;

  @ApiProperty({ description: 'Fecha de emisión en formato dd/mm/yyyy' })
  @IsString()
  @Matches(/^\d{2}\/\d{2}\/\d{4}$/, {
    message: 'La fecha debe tener el formato dd/mm/yyyy',
  })
  fechaEmision: string;

  @ApiPropertyOptional({
    description:
      'Número secuencial de la factura. Si no se proporciona, se genera automáticamente.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,9}$/, {
    message: 'El secuencial debe ser numérico de hasta 9 dígitos',
  })
  secuencial?: string;

  @ApiProperty({ description: 'Información del emisor', type: EmisorDto })
  @ValidateNested()
  @Type(() => EmisorDto)
  emisor: EmisorDto;

  @ApiProperty({ description: 'Información del comprador', type: CompradorDto })
  @ValidateNested()
  @Type(() => CompradorDto)
  comprador: CompradorDto;

  @ApiProperty({
    description: 'Detalles de la factura',
    type: [DetalleFacturaDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DetalleFacturaDto)
  detalles: DetalleFacturaDto[];

  @ApiProperty({ description: 'Formas de pago', type: [PagoDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PagoDto)
  pagos: PagoDto[];

  @ApiPropertyOptional({
    description:
      'Propina en dólares. Se suma al total de la factura, no a la base ni al IVA. Los pagos deben incluirla',
    example: 10.5,
    minimum: 0,
  })
  // No IsOptional: dejaría pasar null
  @ValidateIf((_, value) => value !== undefined)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  propina?: number;

  @ApiPropertyOptional({
    description: 'Información adicional',
    type: [CampoAdicionalDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CampoAdicionalDto)
  infoAdicional?: CampoAdicionalDto[];

  @ApiPropertyOptional({ description: 'Número de guía de remisión' })
  @IsOptional()
  @IsString()
  guiaRemision?: string;
}

/** Cuerpo de la emisión: con API key, `emisor` se puede omitir. */
export class EmitirFacturaDto extends OmitType(CreateFacturaDto, [
  'emisor',
] as const) {
  @ApiPropertyOptional({
    description:
      'Información del emisor. Obligatoria con JWT. Con API key, si se omite se completa con el emisor activo del tenant y su único punto de emisión activo',
    type: EmisorDto,
  })
  // ValidateNested admite `undefined`; el controlador exige el emisor sin key
  @ValidateNested()
  @Type(() => EmisorDto)
  emisor?: EmisorDto;
}

export class FacturaResponseDto {
  @ApiProperty({ description: 'Indica si la operación fue exitosa' })
  success: boolean;

  @ApiProperty({ description: 'Clave de acceso de 49 dígitos' })
  claveAcceso: string;

  @ApiProperty({ description: 'Estado del comprobante' })
  estado: string;

  @ApiPropertyOptional({ description: 'Fecha de autorización' })
  fechaAutorizacion?: string;

  @ApiPropertyOptional({ description: 'Número de autorización' })
  numeroAutorizacion?: string;

  @ApiPropertyOptional({ description: 'XML del comprobante autorizado' })
  xmlAutorizado?: string;

  @ApiPropertyOptional({ description: 'Mensajes del SRI' })
  mensajes?: any[];

  @ApiPropertyOptional({
    description: 'La referencia externa ya se había emitido (200)',
  })
  duplicado?: boolean;
}

export class SincronizarComprobanteResponseDto {
  @ApiProperty({ description: 'Clave de acceso de 49 dígitos' })
  claveAcceso: string;

  @ApiProperty({ description: 'Estado guardado después de sincronizar' })
  estado: string;

  @ApiProperty({ description: 'Estado antes de sincronizar' })
  estadoAnterior: string;

  @ApiPropertyOptional({
    description:
      'Estado que respondió el SRI, o `NO EXISTE`. Ausente si no se consultó',
  })
  estadoSri?: string;

  @ApiProperty({ description: 'Si cambió el estado guardado' })
  actualizado: boolean;

  @ApiPropertyOptional({ description: 'Solo si está AUTORIZADO' })
  fechaAutorizacion?: string;

  @ApiPropertyOptional({ description: 'Solo si está AUTORIZADO' })
  numeroAutorizacion?: string;

  @ApiProperty({ description: 'Resultado en texto' })
  mensaje: string;

  @ApiPropertyOptional({ description: 'Mensajes del SRI', type: [String] })
  errores?: string[];
}

export class ConsultaAutorizacionDto {
  @ApiProperty({ description: 'Clave de acceso de 49 dígitos' })
  @IsString()
  @Matches(/^\d{49}$/, {
    message: 'La clave de acceso debe tener exactamente 49 dígitos numéricos',
  })
  claveAcceso: string;
}
