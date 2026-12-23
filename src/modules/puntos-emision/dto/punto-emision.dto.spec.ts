import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdatePuntoEmisionDto } from './punto-emision.dto';

describe('UpdatePuntoEmisionDto', () => {
  const errores = (body: object) =>
    validateSync(plainToInstance(UpdatePuntoEmisionDto, body)).map(
      (error) => error.property,
    );

  it.each(['', '   ', null, 1])('rechaza la dirección %j', (direccion) => {
    expect(errores({ direccionEstablecimiento: direccion })).toEqual([
      'direccionEstablecimiento',
    ]);
  });

  it('acepta una dirección con texto o ninguna', () => {
    expect(errores({ direccionEstablecimiento: 'Quito' })).toEqual([]);
    expect(errores({ descripcion: 'x' })).toEqual([]);
  });
});
