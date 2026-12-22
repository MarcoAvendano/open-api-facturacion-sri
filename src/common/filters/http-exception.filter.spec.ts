import { ArgumentsHost, Logger, NotFoundException } from '@nestjs/common';
import { AllExceptionsFilter } from './http-exception.filter';

describe('AllExceptionsFilter', () => {
  const logged = (url: string) => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    new AllExceptionsFilter().catch(new NotFoundException('no está'), {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method: 'GET', url }),
      }),
    } as unknown as ArgumentsHost);
    const message = log.mock.calls[0][0] as string;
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

  it('registra el resto de la URL sin cambios', () => {
    expect(logged('/emisores?limit=5&mitoken=1')).toBe(
      'GET /emisores?limit=5&mitoken=1 - 404 - no está',
    );
  });
});
