import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Ambiente } from '../../sri/constants';

export class CreateApiKeyDto {
  @ApiProperty({
    description: 'Nombre para reconocer la key',
    example: 'ERP producción',
    maxLength: 100,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  nombre: string;

  @ApiProperty({
    description:
      'Único ambiente del SRI que la key puede usar: 1 pruebas (sk_test_), 2 producción (sk_live_)',
    enum: Ambiente,
    example: Ambiente.PRUEBAS,
  })
  @IsEnum(Ambiente)
  ambiente: Ambiente;

  @ApiPropertyOptional({
    description:
      'Vencimiento en formato ISO 8601. Sin él, la key vale hasta que se revoque',
    example: '2030-01-01T00:00:00Z',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiraAt?: string;
}

export class ApiKeyResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ example: 'ERP producción' })
  nombre: string;

  @ApiProperty({ enum: Ambiente })
  ambiente: Ambiente;

  @ApiProperty({
    description: 'Prefijo y últimos 4 caracteres de la key',
    example: 'sk_live_…x7Qa',
  })
  keyHint: string;

  @ApiProperty({ type: Date, nullable: true })
  expiraAt: Date | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'Último uso, con precisión de un minuto',
  })
  ultimoUsoAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  revocadaAt: Date | null;

  @ApiProperty()
  createdAt: Date;
}

export class ApiKeyCreadaResponseDto extends ApiKeyResponseDto {
  @ApiProperty({
    description:
      'La key completa. Se muestra solo en esta respuesta y no se puede recuperar',
  })
  apiKey: string;
}
