import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import type { AuditService } from '../services/audit.service';
import { AuditInterceptor } from './audit.interceptor';

describe('AuditInterceptor', () => {
  const log = jest.fn();
  const interceptor = new AuditInterceptor({ log } as unknown as AuditService);

  const run = async (user: object, fails: boolean) => {
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          url: '/sri/emitir/factura',
          headers: {},
          ip: '10.0.0.1',
          user,
        }),
        getResponse: () => ({ statusCode: 201 }),
      }),
    } as unknown as ExecutionContext;
    const next: CallHandler = {
      handle: () => (fails ? throwError(() => new Error('falló')) : of('ok')),
    };
    await lastValueFrom(interceptor.intercept(context, next)).catch(() => {});
    return (log.mock.calls[0] as [Record<string, unknown>])[0];
  };

  beforeEach(() => log.mockReset());

  it.each([false, true])(
    'con API key no registra usuario y guarda apiKeyId (error: %s)',
    async (fails) => {
      const entry = await run(
        {
          sub: 'key-1',
          email: '',
          tenantId: 'tenant-1',
          apiKey: { id: 'key-1', ambiente: '1' },
        },
        fails,
      );
      expect(entry.usuarioId).toBeUndefined();
      expect(entry.usuarioEmail).toBeUndefined();
      expect(entry.tenantId).toBe('tenant-1');
      expect(entry.exitoso).toBe(!fails);
      expect(entry.metadata).toMatchObject({ apiKeyId: 'key-1' });
    },
  );

  it.each([false, true])(
    'con JWT registra al usuario como antes (error: %s)',
    async (fails) => {
      const entry = await run(
        { sub: 'user-1', email: 'a@test.com', tenantId: 'tenant-1' },
        fails,
      );
      expect(entry.usuarioId).toBe('user-1');
      expect(entry.usuarioEmail).toBe('a@test.com');
      expect(entry.metadata).toStrictEqual(
        fails
          ? { path: '/sri/emitir/factura', errorName: 'Error' }
          : { statusCode: 201, path: '/sri/emitir/factura' },
      );
    },
  );
});
