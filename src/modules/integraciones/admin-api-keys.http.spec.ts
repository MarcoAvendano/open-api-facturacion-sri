import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminApiKeysController } from './admin-api-keys.controller';
import { AdminApiKeysService } from './admin-api-keys.service';

const ID = '3f0c8e52-5b0a-4b7e-9d53-0c6f0f1f7a11';

describe('AdminApiKeysController (HTTP)', () => {
  const service = { findAll: jest.fn(), revoke: jest.fn() };
  const user = { sub: 'super-1' } as JwtPayload;
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AdminApiKeysController],
      providers: [
        { provide: AdminApiKeysService, useValue: service },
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
    user.rol = UserRole.SUPERADMIN;
  });
  afterAll(() => app.close());

  it('un SUPERADMIN lista con filtros y revoca, pero no crea', async () => {
    await http
      .get('/admin/api-keys?q=%20erp%20&ambiente=1&estado=VIGENTE&limit=5')
      .expect(200);
    expect(service.findAll).toHaveBeenCalledWith({
      q: 'erp',
      ambiente: '1',
      estado: 'VIGENTE',
      limit: 5,
    });
    await http.delete(`/admin/api-keys/${ID}`).expect(200);
    expect(service.revoke).toHaveBeenCalledWith(ID, 'super-1');
    await http.post('/admin/api-keys').send({ nombre: 'x' }).expect(404);
  });

  it.each(['estado=OTRO', 'ambiente=3', 'limit=0', 'limit=101', 'otro=1'])(
    'rechaza el filtro %s',
    async (query) => {
      await http.get(`/admin/api-keys?${query}`).expect(400);
      expect(service.findAll).not.toHaveBeenCalled();
    },
  );

  it.each([UserRole.ADMIN, UserRole.USER])('un %s no accede', async (rol) => {
    user.rol = rol;
    await http.get('/admin/api-keys').expect(403);
    await http.delete(`/admin/api-keys/${ID}`).expect(403);
    expect(service.findAll).not.toHaveBeenCalled();
    expect(service.revoke).not.toHaveBeenCalled();
  });
});
