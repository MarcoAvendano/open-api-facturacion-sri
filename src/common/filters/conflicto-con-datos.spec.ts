import { ArgumentsHost, ConflictException } from '@nestjs/common';
import { ConflictoConDatos } from './conflicto-con-datos';
import { AllExceptionsFilter } from './http-exception.filter';

function cuerpo(exception: unknown): unknown {
  const json = jest.fn();
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status: () => ({ json }) }),
      getRequest: () => ({ method: 'POST', url: '/clientes' }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return (json.mock.calls[0] as unknown[])[0];
}

describe('409 con datos', () => {
  it('agrega solo id, estado y claveAcceso junto a error', () => {
    const datos = {
      id: '1',
      estado: 'ACTIVO',
      claveAcceso: '2',
      success: true,
      error: 'otro',
      tenantId: 'secreto',
    };
    expect(cuerpo(new ConflictoConDatos('Repetido', datos))).toEqual({
      success: false,
      error: 'Repetido',
      id: '1',
      estado: 'ACTIVO',
      claveAcceso: '2',
    });
  });

  it('otra excepción no expone sus campos', () => {
    const error = new ConflictException({ message: 'Repetido', id: '1' });
    expect(cuerpo(error)).toEqual({ success: false, error: 'Repetido' });
  });
});
