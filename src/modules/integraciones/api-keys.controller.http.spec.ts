import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';

const ID = '3f0c8e52-5b0a-4b7e-9d53-0c6f0f1f7a11';

describe('ApiKeysController (HTTP)', () => {
  const service = {
    create: jest.fn().mockResolvedValue({ id: ID, apiKey: 'sk_test_x' }),
    findAll: jest.fn().mockResolvedValue([{ id: ID }]),
    revoke: jest.fn().mockResolvedValue({ id: ID }),
  };
  const user: JwtPayload = {
    sub: 'user-1',
    email: 'admin@test.com',
    rol: UserRole.ADMIN,
    tenantId: 'tenant-1',
  };
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ApiKeysController],
      providers: [
        { provide: ApiKeysService, useValue: service },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req: { user: JwtPayload }, _res: unknown, next: () => void) => {
      req.user = user;
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    http = request(app.getHttpServer() as App);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user.rol = UserRole.ADMIN;
  });

  afterAll(() => app.close());

  it('un ADMIN crea, lista y revoca', async () => {
    await http
      .post('/integraciones/api-keys')
      .send({ nombre: '  ERP ', ambiente: '1' })
      .expect(201, { id: ID, apiKey: 'sk_test_x' });
    expect(service.create).toHaveBeenCalledWith(
      { nombre: 'ERP', ambiente: '1' },
      user,
    );
    await http.get('/integraciones/api-keys').expect(200, [{ id: ID }]);
    expect(service.findAll).toHaveBeenCalledWith(user);
    await http.delete(`/integraciones/api-keys/${ID}`).expect(200, { id: ID });
    expect(service.revoke).toHaveBeenCalledWith(ID, user);
  });

  it.each([UserRole.USER, UserRole.SUPERADMIN])(
    'el rol %s recibe 403 en las tres rutas',
    async (rol) => {
      user.rol = rol;
      await http
        .post('/integraciones/api-keys')
        .send({ nombre: 'ERP', ambiente: '1' })
        .expect(403);
      await http.get('/integraciones/api-keys').expect(403);
      await http.delete(`/integraciones/api-keys/${ID}`).expect(403);
      expect(service.create).not.toHaveBeenCalled();
      expect(service.findAll).not.toHaveBeenCalled();
      expect(service.revoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ ambiente: '1' }],
    [{ nombre: '   ', ambiente: '1' }],
    [{ nombre: 'x'.repeat(101), ambiente: '1' }],
    [{ nombre: 'ERP' }],
    [{ nombre: 'ERP', ambiente: '3' }],
    [{ nombre: 'ERP', ambiente: '1', expiraAt: 'mañana' }],
    [{ nombre: 'ERP', ambiente: '1', tenantId: 'otro' }],
  ])('rechaza el cuerpo %j con 400', async (body) => {
    await http.post('/integraciones/api-keys').send(body).expect(400);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('rechaza un id que no es UUID con 400', async () => {
    await http.delete('/integraciones/api-keys/1').expect(400);
    expect(service.revoke).not.toHaveBeenCalled();
  });
});
