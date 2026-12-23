import {
  ArgumentsHost,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AllExceptionsFilter } from './http-exception.filter';

describe('AllExceptionsFilter', () => {
  let lastStack: string | undefined;
  let lastBody: unknown;

  const logged = (
    url: string,
    error: Error = new NotFoundException('no está'),
  ) => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    new AllExceptionsFilter().catch(error, {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method: 'GET', url }),
      }),
    } as unknown as ArgumentsHost);
    const [message, stack] = log.mock.calls[0] as [string, string?];
    lastStack = stack;
    lastBody = (response.json.mock.calls[0] as unknown[])[0];
    log.mockRestore();
    return message;
  };

  it('no registra credenciales que viajan en la URL', () => {
    expect(logged('/pdfs/others/a.pdf?expires=1&signature=abc-_1')).toBe(
      'GET /pdfs/others/a.pdf?expires=1&signature=*** - 404 - no está',
    );
    expect(logged('/realtime/events?token=a.b.c&x=1')).toBe(
      'GET /realtime/events?token=***&x=1 - 404 - no está',
    );
  });

  it('tampoco si el valor llega entre comillas', () => {
    expect(logged(`/x?token="a.b.c"&y=1`)).toBe(
      'GET /x?token=***&y=1 - 404 - no está',
    );
  });

  it('tampoco si el mensaje o el stack repiten la URL', () => {
    const url = '/x?token=a.b.c';
    expect(logged(url, new NotFoundException(`Cannot GET ${url}`))).toBe(
      'GET /x?token=*** - 404 - Cannot GET /x?token=***',
    );
    expect(logged(url, new Error(`fallo en ${url} "ver"`))).toBe(
      'GET /x?token=*** - 500 - fallo en /x?token=*** "ver"',
    );
    expect(lastStack).toContain('token=***');
    expect(lastStack).not.toContain('a.b.c');
  });

  it.each([
    ['pg', { code: '23505', severity: 'ERROR' }],
    ['red', { code: 'ECONNREFUSED' }],
  ])(
    'registra pero no devuelve el detalle de un error de %s',
    (_kind, props) => {
      const error = Object.assign(new Error('detalle 10.0.0.5:5432'), props);
      expect(logged('/x', error)).toContain('detalle 10.0.0.5:5432');
      expect(lastBody).toEqual({
        success: false,
        error: 'Error interno del servidor',
      });
    },
  );

  it('devuelve los mensajes escritos por la aplicación', () => {
    logged('/x', new Error('Certificado inválido'));
    expect(lastBody).toEqual({ success: false, error: 'Certificado inválido' });
    logged('/x', new ConflictException('ya existe'));
    expect(lastBody).toEqual({ success: false, error: 'ya existe' });
  });

  it('registra el resto de la URL sin cambios', () => {
    expect(logged('/emisores?limit=5&mitoken=1')).toBe(
      'GET /emisores?limit=5&mitoken=1 - 404 - no está',
    );
  });
});
