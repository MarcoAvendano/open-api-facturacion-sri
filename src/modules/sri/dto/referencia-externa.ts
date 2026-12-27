import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length } from 'class-validator';

/** Campo `referenciaExterna` de las emisiones. */
export const ReferenciaExterna = () =>
  applyDecorators(
    ApiPropertyOptional({
      maxLength: 100,
      description:
        'Número de orden en el sistema que emite. Única por emisor, ambiente y tipo de comprobante: repetir el mismo pedido devuelve el comprobante ya emitido (200, `duplicado: true`)',
    }),
    IsOptional(),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() : value,
    ),
    IsString(),
    Length(1, 100),
  );
