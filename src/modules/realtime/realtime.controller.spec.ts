import { Test } from '@nestjs/testing';
import {
  CallHandler,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { of } from 'rxjs';
import { RealtimeController } from './realtime.controller';
import { RealtimeService } from './realtime.service';
import { UserRole } from '../auth/dto/auth.dto';

describe('GET /realtime/events', () => {
  const realtimeService = {
    validateToken: jest.fn(),
    createConnection: jest.fn(),
  };
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RealtimeController],
      providers: [{ provide: RealtimeService, useValue: realtimeService }],
    }).compile();
    app = module.createNestApplication();
    // La app real tiene interceptores globales, que abren el stream antes de
    // ejecutar el handler.
    app.useGlobalInterceptors({
      intercept: (_context: ExecutionContext, next: CallHandler) =>
        next.handle(),
    });
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/realtime/events`;
  });

  beforeEach(() => jest.resetAllMocks());
  afterAll(() => app.close());

  it.each(['', '?token=', '?token=a&token=b'])(
    'responde 401 sin un token (%j)',
    async (query) => {
      expect((await fetch(url + query)).status).toBe(401);
      expect(realtimeService.validateToken).not.toHaveBeenCalled();
      expect(realtimeService.createConnection).not.toHaveBeenCalled();
    },
  );

  it('responde 401 con un token inválido', async () => {
    realtimeService.validateToken.mockResolvedValue(null);
    expect((await fetch(`${url}?token=t`)).status).toBe(401);
    expect(realtimeService.createConnection).not.toHaveBeenCalled();
  });

  it('responde 401 si el usuario perdió el acceso', async () => {
    realtimeService.validateToken.mockRejectedValue(
      new UnauthorizedException('El tenant está suspendido o inactivo'),
    );
    expect((await fetch(`${url}?token=t`)).status).toBe(401);
    expect(realtimeService.createConnection).not.toHaveBeenCalled();
  });

  it('abre el stream con los datos vigentes del usuario', async () => {
    const payload = {
      sub: 'user-1',
      email: 'test@test.com',
      rol: UserRole.ADMIN,
      tenantId: 't-1',
    };
    realtimeService.validateToken.mockResolvedValue(payload);
    realtimeService.createConnection.mockReturnValue(
      of({ event: 'x', data: { ok: true } }),
    );

    const response = await fetch(`${url}?token=t`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(await response.text()).toContain('{"ok":true}');
    expect(realtimeService.validateToken).toHaveBeenCalledWith('t');
    expect(realtimeService.createConnection).toHaveBeenCalledWith(
      expect.any(String),
      payload,
    );
  });
});
